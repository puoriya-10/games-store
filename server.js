import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Transform, PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 1024 * 1024 * 1024);
const MAX_STORAGE_BYTES = Number(process.env.MAX_STORAGE_BYTES || 1024 * 1024 * 1024);
const BUCKET = process.env.R2_BUCKET || "";
const readyR2 = Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && BUCKET);

if (!readyR2) {
  console.error("Missing R2 configuration. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET.");
  process.exit(1);
}

const s3 = new S3Client({
  region: "auto",
  endpoint: "https://" + process.env.R2_ACCOUNT_ID + ".r2.cloudflarestorage.com",
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});
const CATALOG_KEY = "games-store/catalog.json";

async function readCatalog() {
  try {
    const result = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: CATALOG_KEY }));
    return JSON.parse(await result.Body.transformToString());
  } catch (error) {
    if (error.name === "NoSuchKey" || error.$metadata?.httpStatusCode === 404) return [];
    throw error;
  }
}
async function writeCatalog(items) {
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET, Key: CATALOG_KEY,
    Body: JSON.stringify(items, null, 2),
    ContentType: "application/json; charset=utf-8"
  }));
}
function send(res, status, data, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type.startsWith("application/json") ? JSON.stringify(data) : data);
}
function safeId(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").slice(0, 64);
}
function authorized(req) {
  return Boolean(ADMIN_KEY) && req.headers.authorization === "Bearer " + ADMIN_KEY;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/api/health")
      return send(res, 200, { ok: true, service: "Games Store", storage: "R2" });

    if (req.method === "GET" && url.pathname === "/api/apps") {
      const items = await readCatalog();
      return send(res, 200, items.map(({ id, appId, name, filename, size, updatedAt, downloadUrl }) =>
        ({ id, appId, name, filename, size, updatedAt, downloadUrl })));
    }

    if (req.method === "POST" && url.pathname === "/api/upload") {
      if (!authorized(req)) return send(res, 401, { error: "Unauthorized" });
      const appId = safeId(req.headers["x-app-id"]);
      const originalName = String(req.headers["x-file-name"] || "download").split(/[\\/]/).pop();
      const ext = path.extname(originalName).toLowerCase();
      if (!appId) return send(res, 400, { error: "x-app-id is required" });
      if (![".apk", ".html", ".htm"].includes(ext))
        return send(res, 400, { error: "Only APK and HTML files are allowed" });

      const items = await readCatalog();
      const previous = items.filter(item => item.appId === appId);
      const currentTotal = items.reduce((sum, item) => sum + Number(item.size || 0), 0);
      const previousTotal = previous.reduce((sum, item) => sum + Number(item.size || 0), 0);
      let size = 0;
      const body = new PassThrough();
      const limiter = new Transform({
        transform(chunk, enc, callback) {
          size += chunk.length;
          if (size > MAX_BYTES || currentTotal - previousTotal + size > MAX_STORAGE_BYTES)
            return callback(new Error("STORAGE_LIMIT"));
          callback(null, chunk);
        }
      });
      const id = randomUUID();
      const objectKey = "games-store/files/" + id + ext;
      const upload = new Upload({
        client: s3,
        params: {
          Bucket: BUCKET, Key: objectKey, Body: body,
          ContentType: ext === ".apk" ? "application/vnd.android.package-archive" : "text/html; charset=utf-8"
        },
        leavePartsOnError: false
      });
      const uploadPromise = upload.done();
      try {
        await pipeline(req, limiter, body);
        await uploadPromise;
      } catch (error) {
        body.destroy();
        if (error.message === "STORAGE_LIMIT") return send(res, 413, { error: "Upload exceeds the configured 1 GiB storage limit" });
        throw error;
      }
      if (!size) {
        await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: objectKey }));
        return send(res, 400, { error: "Empty file" });
      }

      const entry = {
        id, appId,
        name: String(req.headers["x-app-name"] || path.basename(originalName, ext)).slice(0, 100),
        filename: originalName.slice(0, 180),
        objectKey, size, updatedAt: new Date().toISOString(),
        downloadUrl: "/download/" + id
      };
      try {
        await writeCatalog(items.filter(item => item.appId !== appId).concat(entry));
      } catch (error) {
        await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: objectKey }));
        throw error;
      }
      // Only after the new object and catalog are safely stored do we delete older versions.
      for (const old of previous) {
        if (old.objectKey) await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: old.objectKey }));
      }
      return send(res, 201, { ok: true, replaced: previous.length > 0, app: entry });
    }

    if (req.method === "GET" && url.pathname.startsWith("/download/")) {
      const id = url.pathname.slice("/download/".length);
      const item = (await readCatalog()).find(app => app.id === id);
      if (!item) return send(res, 404, { error: "Not found" });
      const result = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: item.objectKey }));
      res.writeHead(200, {
        "content-type": item.objectKey.endsWith(".apk") ? "application/vnd.android.package-archive" : "text/html; charset=utf-8",
        "content-length": item.size,
        "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(item.filename),
        "x-content-type-options": "nosniff"
      });
      return result.Body.pipe(res);
    }

    if (req.method === "GET") {
      const requested = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\\/+/, "");
      const filePath = path.resolve(PUBLIC_DIR, requested);
      if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: "Forbidden" });
      try {
        const body = await fs.readFile(filePath);
        return send(res, 200, body.toString(), filePath.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream");
      } catch { return send(res, 404, "Not found", "text/plain; charset=utf-8"); }
    }
    return send(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) send(res, 500, { error: "Server error" });
    else res.destroy();
  }
});
server.listen(PORT, "0.0.0.0", () => console.log("Games Store listening on " + PORT));

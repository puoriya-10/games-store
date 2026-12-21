import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const FILE_DIR = path.join(DATA_DIR, "files");
const CATALOG = path.join(DATA_DIR, "catalog.json");
const PORT = Number(process.env.PORT || 3000);
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 1024 * 1024 * 1024);

await fs.mkdir(FILE_DIR, { recursive: true });

async function readCatalog() {
  try { return JSON.parse(await fs.readFile(CATALOG, "utf8")); }
  catch { return []; }
}
async function writeCatalog(items) {
  const temp = CATALOG + ".tmp";
  await fs.writeFile(temp, JSON.stringify(items, null, 2));
  await fs.rename(temp, CATALOG);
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
      return send(res, 200, { ok: true, service: "Games Store" });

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

      const tempPath = path.join(FILE_DIR, randomUUID() + ".upload");
      let size = 0;
      const limiter = new Transform({
        transform(chunk, enc, callback) {
          size += chunk.length;
          if (size > MAX_BYTES) return callback(new Error("FILE_TOO_LARGE"));
          callback(null, chunk);
        }
      });
      try {
        await pipeline(req, limiter, createWriteStream(tempPath, { flags: "wx" }));
      } catch (error) {
        await fs.rm(tempPath, { force: true });
        if (error.message === "FILE_TOO_LARGE") return send(res, 413, { error: "File exceeds upload limit" });
        throw error;
      }
      if (!size) {
        await fs.rm(tempPath, { force: true });
        return send(res, 400, { error: "Empty file" });
      }

      const items = await readCatalog();
      const id = randomUUID();
      const storedAs = id + ext;
      await fs.rename(tempPath, path.join(FILE_DIR, storedAs));
      const entry = {
        id, appId,
        name: String(req.headers["x-app-name"] || path.basename(originalName, ext)).slice(0, 100),
        filename: originalName.slice(0, 180),
        storedAs, size, updatedAt: new Date().toISOString(),
        downloadUrl: "/download/" + id
      };
      const previous = items.filter(item => item.appId === appId);
      await writeCatalog(items.filter(item => item.appId !== appId).concat(entry));
      // The new version is published before old files are removed.
      for (const old of previous) {
        if (old.storedAs) await fs.rm(path.join(FILE_DIR, path.basename(old.storedAs)), { force: true });
      }
      return send(res, 201, { ok: true, replaced: previous.length > 0, app: entry });
    }

    if (req.method === "GET" && url.pathname.startsWith("/download/")) {
      const id = url.pathname.slice("/download/".length);
      const item = (await readCatalog()).find(app => app.id === id);
      if (!item) return send(res, 404, { error: "Not found" });
      const filePath = path.join(FILE_DIR, path.basename(item.storedAs || ""));
      try {
        const stat = await fs.stat(filePath);
        res.writeHead(200, {
          "content-type": item.storedAs.endsWith(".apk") ? "application/vnd.android.package-archive" : "text/html; charset=utf-8",
          "content-length": stat.size,
          "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(item.filename),
          "x-content-type-options": "nosniff"
        });
        return createWriteStream(filePath).pipe(res);
      } catch { return send(res, 404, { error: "File missing from storage" }); }
    }

    if (req.method === "GET") {
      const requested = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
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

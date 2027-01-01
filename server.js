import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.RUBIKA_BOT_TOKEN || "";
const ADMIN_USER_ID = process.env.RUBIKA_ADMIN_USER_ID || "";
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";
const GITHUB_REPOSITORY = process.env.GITHUB_REPOSITORY || "puoriya-10/games-store";
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || "main";
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "";
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES || 50 * 1024 * 1024);

if (!BOT_TOKEN || !ADMIN_USER_ID || !GITHUB_TOKEN || !WEBHOOK_SECRET) {
  console.warn("Configure RUBIKA_BOT_TOKEN, RUBIKA_ADMIN_USER_ID, GITHUB_TOKEN and WEBHOOK_SECRET in the host's secret environment variables.");
}

const API = "https://botapi.rubika.ir/v3/" + BOT_TOKEN;
const CATALOG_PATH = "catalog.json";
const CHAT_PATH = "chat.json";
let chatCache = null;
let chatCacheAt = 0;
let chatSha = null;
let chatLock = Promise.resolve();
const chatRate = new Map();
let catalogCache = null;
let catalogSha = null;
let catalogLock = Promise.resolve();

function addApiCors(res) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader("access-control-allow-headers", "Content-Type");
  res.setHeader("access-control-max-age", "600");
}
function json(res, status, data) {
  addApiCors(res);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
function safeName(value) {
  return String(value || "").replace(/[\\/]/g, "_").replace(/[^\p{L}\p{N}._ -]/gu, "").slice(0, 160);
}
function appIdFrom(filename) {
  return path.basename(filename, path.extname(filename)).toLowerCase()
    .normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "game";
}
async function rubika(method, body = {}) {
  const response = await fetch(API + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok || data.status !== "OK") throw new Error("Rubika API " + method + " failed: " + (data.status_det || response.status));
  return data.data || {};
}
async function githubRequest(method, apiPath, body) {
  const response = await fetch("https://api.github.com" + apiPath, {
    method,
    headers: {
      "accept": "application/vnd.github+json",
      "authorization": "Bearer " + GITHUB_TOKEN,
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("GitHub API failed: " + (data.message || response.status));
  return data;
}
async function readCatalog() {
  if (catalogCache) return catalogCache;
  const encodedRepo = GITHUB_REPOSITORY.split("/").map(encodeURIComponent).join("/");
  try {
    const data = await githubRequest("GET", "/repos/" + encodedRepo + "/contents/" + CATALOG_PATH + "?ref=" + encodeURIComponent(GITHUB_BRANCH));
    catalogSha = data.sha;
    catalogCache = JSON.parse(Buffer.from(data.content.replace(/\n/g, ""), "base64").toString("utf8"));
  } catch (error) {
    if (!String(error.message).includes("404")) throw error;
    catalogCache = [];
    catalogSha = null;
  }
  return catalogCache;
}
async function saveCatalog(items) {
  const encodedRepo = GITHUB_REPOSITORY.split("/").map(encodeURIComponent).join("/");
  const payload = {
    message: "Update Games Store catalog",
    content: Buffer.from(JSON.stringify(items, null, 2)).toString("base64"),
    branch: GITHUB_BRANCH,
    ...(catalogSha ? { sha: catalogSha } : {})
  };
  const saved = await githubRequest("PUT", "/repos/" + encodedRepo + "/contents/" + CATALOG_PATH, payload);
  catalogSha = saved.content.sha;
  catalogCache = items;
}
async function updateCatalog(entry) {
  catalogLock = catalogLock.then(async () => {
    const items = await readCatalog();
    await saveCatalog(items.filter(item => item.appId !== entry.appId).concat(entry));
  });
  return catalogLock;
}
async function reply(chatId, text) {
  return rubika("sendMessage", { chat_id: chatId, text });
}

function chatContentsPath() {
  const encodedRepo = GITHUB_REPOSITORY.split("/").map(encodeURIComponent).join("/");
  return "/repos/" + encodedRepo + "/contents/" + CHAT_PATH;
}
async function readChatMessages(force = false) {
  if (!force && chatCache && Date.now() - chatCacheAt < 1500) return chatCache;
  try {
    const data = await githubRequest("GET", chatContentsPath() + "?ref=" + encodeURIComponent(GITHUB_BRANCH));
    chatSha = data.sha;
    const parsed = JSON.parse(Buffer.from(String(data.content || "").replace(/\n/g, ""), "base64").toString("utf8"));
    chatCache = Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (!String(error.message).includes("404")) throw error;
    chatSha = null;
    chatCache = [];
  }
  chatCacheAt = Date.now();
  return chatCache;
}
async function writeChatMessages(items) {
  const payload = {
    message: "Update PUORIYA shared game chat",
    content: Buffer.from(JSON.stringify(items, null, 2)).toString("base64"),
    branch: GITHUB_BRANCH,
    ...(chatSha ? { sha: chatSha } : {})
  };
  const saved = await githubRequest("PUT", chatContentsPath(), payload);
  chatSha = saved.content.sha;
  chatCache = items;
  chatCacheAt = Date.now();
}
async function appendChatMessage(message) {
  const operation = chatLock.then(async () => {
    const current = await readChatMessages(true);
    current.push(message);
    if (current.length > 500) current.splice(0, current.length - 500);
    await writeChatMessages(current);
  });
  chatLock = operation.catch(() => {});
  return operation;
}
function chatRateAllowed(ip) {
  const now = Date.now();
  const current = chatRate.get(ip);
  if (!current || now - current.startedAt >= 60000) {
    chatRate.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= 12;
}
async function readJsonBody(req, maxBytes = 8192) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function handleUpdate(update) {
  if (!update || update.type !== "NewMessage" || !update.new_message) return;
  const message = update.new_message;
  const chatId = update.chat_id;
  if (message.sender_id !== ADMIN_USER_ID) {
    if (chatId) await reply(chatId, "این ربات فقط فایل‌های مدیر فروشگاه را می‌پذیرد.");
    return;
  }
  if (message.text === "/start") {
    await reply(chatId, "سلام! فایل APK یا HTML را همین‌جا بفرست تا در Games Store منتشر شود.");
    return;
  }
  const file = message.file;
  if (!file?.file_id || !file.file_name) {
    if (message.text) await reply(chatId, "فقط فایل APK یا HTML بفرست.");
    return;
  }
  const filename = safeName(file.file_name);
  const ext = path.extname(filename).toLowerCase();
  if (![".apk", ".html", ".htm"].includes(ext)) {
    await reply(chatId, "فرمت مجاز نیست؛ فقط APK و HTML.");
    return;
  }
  const size = Number(file.size || 0);
  if (size > MAX_FILE_BYTES) {
    await reply(chatId, "حجم فایل از سقف تنظیم‌شده بیشتر است.");
    return;
  }
  const appId = appIdFrom(filename);
  const entry = {
    id: randomUUID(),
    appId,
    name: path.basename(filename, ext),
    filename,
    fileId: file.file_id,
    size,
    updatedAt: new Date().toISOString(),
    downloadUrl: "/download/" + appId
  };
  await updateCatalog(entry);
  await reply(chatId, "✅ " + filename + " در Games Store ثبت شد. نسخه قبلی همین بازی جایگزین شد.");
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "OPTIONS" && url.pathname === "/api/chat") {
      addApiCors(res);
      res.writeHead(204);
      return res.end();
    }
    if (req.method === "GET" && url.pathname === "/api/chat") {
      const limit = Math.max(1, Math.min(150, Number(url.searchParams.get("limit") || 100)));
      const messages = await readChatMessages();
      return json(res, 200, { ok: true, room: "public", messages: messages.slice(-limit) });
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
      if (!chatRateAllowed(ip)) return json(res, 429, { error: "برای ارسال پیام کمی صبر کن." });
      let body;
      try { body = await readJsonBody(req, 8192); }
      catch (error) { return json(res, error.statusCode || 400, { error: error.statusCode === 413 ? "پیام بیش از حد بزرگ است." : "درخواست نامعتبر است." }); }
      const name = String(body.name || "بازیکن").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 24) || "بازیکن";
      const text = String(body.text || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, 300);
      const clientId = String(body.clientId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      if (!text) return json(res, 400, { error: "متن پیام خالی است." });
      try {
        const message = { id: randomUUID(), name, text, clientId, t: Date.now() };
        await appendChatMessage(message);
        return json(res, 201, { ok: true, message });
      } catch (error) {
        console.error("Shared chat write failed:", error);
        return json(res, 503, { error: "ذخیره پیام در مخزن GitHub انجام نشد؛ اتصال سرور را بررسی کن." });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/health")
      return json(res, 200, { ok: true, service: "Games Store", storage: "Rubika", catalog: "GitHub" });

    if (req.method === "POST" && url.pathname === "/rubika/webhook/" + WEBHOOK_SECRET) {
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 1024 * 1024) return json(res, 413, { error: "Payload too large" });
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      await handleUpdate(payload.update);
      return json(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/apps") {
      const items = await readCatalog();
      return json(res, 200, items.map(({ id, appId, name, filename, size, updatedAt, downloadUrl }) =>
        ({ id, appId, name, filename, size, updatedAt, downloadUrl })));
    }

    if (req.method === "GET" && url.pathname.startsWith("/download/")) {
      const appId = decodeURIComponent(url.pathname.slice("/download/".length));
      const item = (await readCatalog()).find(app => app.appId === appId);
      if (!item) return json(res, 404, { error: "Not found" });
      const fileInfo = await rubika("getFile", { file_id: item.fileId });
      if (!fileInfo.download_url) return json(res, 502, { error: "Rubika did not return a download URL" });
      const fileResponse = await fetch(fileInfo.download_url);
      if (!fileResponse.ok || !fileResponse.body) return json(res, 502, { error: "Could not retrieve the file from Rubika" });
      res.writeHead(200, {
        "content-type": item.filename.toLowerCase().endsWith(".apk") ? "application/vnd.android.package-archive" : "text/html; charset=utf-8",
        "content-disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(item.filename),
        "x-content-type-options": "nosniff",
        "cache-control": "no-store"
      });
      return fileResponse.body.pipeTo(new WritableStream({
        write(chunk) { res.write(Buffer.from(chunk)); },
        close() { res.end(); },
        abort() { res.destroy(); }
      }));
    }

    if (req.method === "GET") {
      const requested = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      const filePath = path.resolve(PUBLIC_DIR, requested);
      if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return json(res, 403, { error: "Forbidden" });
      try {
        const body = await fs.readFile(filePath);
        res.writeHead(200, { "content-type": filePath.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream" });
        return res.end(body);
      } catch { res.writeHead(404); return res.end("Not found"); }
    }
    return json(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: "Server error" });
    else res.destroy();
  }
});

server.listen(PORT, "0.0.0.0", () => console.log("Games Store listening on " + PORT));

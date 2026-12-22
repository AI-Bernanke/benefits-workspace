// Local server for the app. It stands in for the parts claude.ai provides: the shared database, file uploads and calls to Claude.
// Data stays on this computer, in dev/data. Only requests to Claude leave it. Nothing to install.
import http from "node:http";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url)), APP = path.join(HERE, "..", "app");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2" };
// The page may load and contact this server only, so client data can't be sent anywhere else from the browser.
const POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const BLOB_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"];

export async function createServer(opts = {}) {
  const env = opts.env || process.env, dataDir = opts.dataDir || path.join(HERE, "data"), blobs = path.join(dataDir, "blobs"), dbFile = path.join(dataDir, "db.json"), envFile = opts.envFile || path.join(HERE, "..", ".env");
  const models = { quick: env.MODEL_QUICK || "claude-haiku-5-5", default: env.MODEL_DEFAULT || "claude-sonnet-5-6", complex: env.MODEL_COMPLEX || "claude-opus-5-6" };
  await mkdir(blobs, { recursive: true });
  let docs = {};
  try { docs = JSON.parse(await readFile(dbFile, "utf8")); }
  catch (e) { if (e.code !== "ENOENT") throw new Error(`${dbFile} could not be read, so nothing was loaded or overwritten. Fix or move it, then start again. (${e.message})`); }
  // Writes go one after another, each to a temporary file first, so a crash never leaves half a database.
  let saving = Promise.resolve();
  const persist = () => (saving = saving.catch(() => {}).then(async () => { await writeFile(dbFile + ".tmp", JSON.stringify(docs, null, 1)); await rename(dbFile + ".tmp", dbFile); }));

  const body = (req, max) => new Promise((ok, no) => {
    const parts = []; let n = 0;
    req.on("data", c => { n += c.length; if (n > max) { no(Object.assign(new Error("Too large."), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on("end", () => ok(Buffer.concat(parts))); req.on("error", no);
  });
  const json = (res, status, value) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(value)); };

  async function askClaude(req, res) {
    if (!env.ANTHROPIC_API_KEY) return json(res, 401, { message: "Claude is off. Choose “Turn on Claude” at the top of the page and add your API key." });
    const q = JSON.parse(await body(req, 60e6)), stop = new AbortController();
    res.on("close", () => stop.abort());
    const up = await fetch((env.ANTHROPIC_BASE_URL || "https://api.anthropic.com") + "/v1/messages", {
      method: "POST", signal: stop.signal,
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: models[q.tier] || models.default, max_tokens: 32000, stream: true, messages: q.messages, system: q.system || undefined, tools: q.tools && q.tools.length ? q.tools : undefined, tool_choice: q.lastRound ? { type: "none" } : undefined })
    });
    if (!up.ok) { let m = ""; try { m = (await up.json()).error.message; } catch {} return json(res, up.status, { message: m || "Claude could not be reached." }); }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    for await (const chunk of up.body) res.write(chunk);
    res.end();
  }

  // Keeps the key in .env on this computer. An empty key turns Claude off. The key is never sent back to the page.
  async function saveKey(req, res) {
    const key = String(JSON.parse(await body(req, 10e3)).key || "").trim();
    if (key && !/^sk-ant-[\w-]{20,}$/.test(key)) return json(res, 400, { message: "That doesn't look like an Anthropic API key. Keys start with sk-ant-." });
    let text = ""; try { text = await readFile(envFile, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
    const line = "ANTHROPIC_API_KEY=" + key, had = /^ANTHROPIC_API_KEY=.*$/m;
    await writeFile(envFile, had.test(text) ? text.replace(had, line) : text + (text && !text.endsWith("\n") ? "\n" : "") + line + "\n", { mode: 0o600 });
    env.ANTHROPIC_API_KEY = key; return json(res, 200, { ai: !!key });
  }

  return http.createServer(async (req, res) => {
    try {
      // This server holds client data and can spend your API key, so it answers this computer's own pages only.
      const host = (req.headers.host || "").replace(/:\d+$/, "");
      if (!["localhost", "127.0.0.1"].includes(host)) return json(res, 403, { message: "Local use only." });
      const url = new URL(req.url, "http://localhost"), p = decodeURIComponent(url.pathname);
      if (p.startsWith("/api/") && req.headers["x-benefits-local"] !== "1") return json(res, 403, { message: "Local use only." });

      if (p === "/api/status") return json(res, 200, { app: "benefits-workspace", ai: !!env.ANTHROPIC_API_KEY, data: dataDir });
      if (p === "/api/key" && req.method === "POST") return await saveKey(req, res);
      if (p === "/api/db" && req.method === "GET") return json(res, 200, docs);
      if (p === "/api/db" && req.method === "PUT") {
        const { path: at, value } = JSON.parse(await body(req, 2e6));
        if (typeof at !== "string" || !at || at.split("/").length % 2 || ["__proto__", "constructor"].includes(at)) return json(res, 400, { message: "Not a document path." });
        if (value == null) delete docs[at];
        else { if (JSON.stringify(value).length > 256 * 1024) return json(res, 413, { message: "This record is over the 256 KB limit." }); docs[at] = value; }
        await persist(); return json(res, 200, { ok: true });
      }
      if (p === "/api/assets" && req.method === "POST") {
        const type = (req.headers["content-type"] || "").split(";")[0]; if (!BLOB_TYPES.includes(type)) return json(res, 415, { message: "Only PDFs and pictures can be uploaded." });
        const id = randomUUID().replaceAll("-", ""), buf = await body(req, 40e6);
        await writeFile(path.join(blobs, id), buf); await writeFile(path.join(blobs, id + ".type"), type); return json(res, 200, { id });
      }
      if (p === "/api/sample" && req.method === "POST") return await askClaude(req, res);
      if (p.startsWith("/_blob/")) {
        const id = p.slice(7); if (!/^[0-9a-f]{32}$/.test(id)) return json(res, 404, { message: "Not found." });
        const type = await readFile(path.join(blobs, id + ".type"), "utf8"); res.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" }); return res.end(await readFile(path.join(blobs, id)));
      }
      const file = p === "/dev/runtime.js" ? path.join(HERE, "runtime.js") : path.join(APP, /^\/vendor\/(fonts\/)?[\w-][\w.-]*$/.test(p) ? p.slice(1) : p === "/" ? "index.html" : path.basename(p)), type = TYPES[path.extname(file)];
      if (!type) return json(res, 404, { message: "Not found." });
      let out = await readFile(file);
      if (path.basename(file) === "index.html") out = out.toString().replace("<script", () => '<script src="/dev/runtime.js"></script>\n<script');
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": POLICY }); res.end(out);
    } catch (e) {
      if (e.name === "AbortError") return res.end();
      if (res.headersSent) return res.end();
      json(res, e.code === "ENOENT" ? 404 : e.status || 500, { message: e.code === "ENOENT" ? "Not found." : e.message });
    }
  });
}

function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.loadEnvFile) { console.error(`This needs Node.js 20.12 or later, and this computer has ${process.versions.node}. Install the LTS version from https://nodejs.org and start again.`); process.exit(1); }
  try { process.loadEnvFile(path.join(HERE, "..", ".env")); } catch {}
  const port = +process.env.PORT || 5173, address = `http://localhost:${port}`, open = process.argv.includes("--open"), server = await createServer();
  server.on("error", async e => {
    if (e.code !== "EADDRINUSE") { console.error(e.message); process.exit(1); }
    const running = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { "x-benefits-local": "1" } }).then(r => r.json()).catch(() => null);
    if (running?.app === "benefits-workspace") { console.log(`Benefits workspace is already running: ${address}`); if (open) openBrowser(address); process.exit(0); }
    console.error(`Another program is using port ${port}. Put PORT=5174 (or any free number) in the .env file and start again.`); process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Benefits workspace is running: ${address}\nYour data is in ${path.join(HERE, "data")}\nClaude is ${process.env.ANTHROPIC_API_KEY ? "on" : "off. Turn it on from the top of the page"}.\nKeep this window open while you work. Close it to stop.`);
    if (open) openBrowser(address);
  });
}

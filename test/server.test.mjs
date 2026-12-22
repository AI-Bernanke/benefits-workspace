import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "../dev/server.mjs";

const L = { "x-benefits-local": "1" };
async function run(fn, env = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "benefits-")), start = async () => { const s = await createServer({ dataDir, env, envFile: path.join(dataDir, ".env") }); await new Promise(r => s.listen(0, "127.0.0.1", r)); return s; };
  let s = await start(); const at = p => `http://127.0.0.1:${s.address().port}${p}`;
  try { await fn({ at, dataDir, restart: async () => { await new Promise(r => { s.close(r); s.closeAllConnections(); }); s = await start(); } }); }
  finally { s.closeAllConnections(); await new Promise(r => s.close(r)); await rm(dataDir, { recursive: true }); }
}
const put = (at, body) => fetch(at("/api/db"), { method: "PUT", headers: L, body: JSON.stringify(body) });

test("records survive a restart and can be deleted", () => run(async ({ at, restart }) => {
  assert.equal((await put(at, { path: "clients/a", value: { name: "Acme" } })).status, 200);
  await restart();
  assert.deepEqual(await (await fetch(at("/api/db"), { headers: L })).json(), { "clients/a": { name: "Acme" } });
  await put(at, { path: "clients/a", value: null });
  assert.deepEqual(await (await fetch(at("/api/db"), { headers: L })).json(), {});
}));
test("refuses other sites, collection paths and oversized records", () => run(async ({ at }) => {
  assert.equal((await fetch(at("/api/db"))).status, 403);
  assert.equal((await put(at, { path: "clients", value: {} })).status, 400);
  assert.equal((await put(at, { path: "clients/a", value: { x: "y".repeat(300000) } })).status, 413);
}));
test("stores uploads and serves only known files", () => run(async ({ at }) => {
  const r = await (await fetch(at("/api/assets"), { method: "POST", headers: { ...L, "content-type": "image/png" }, body: "abc" })).json(), b = await fetch(at("/_blob/" + r.id));
  assert.equal(b.headers.get("content-type"), "image/png"); assert.equal(await b.text(), "abc");
  for (const p of ["/_blob/..%2Fdb.json", "/..%2F.env", "/.env", "/package.json"]) assert.equal((await fetch(at(p))).status, 404, p);
  assert.match(await (await fetch(at("/"))).text(), /dev\/runtime\.js/);
}));
test("says so when there is no API key", () => run(async ({ at }) => { assert.equal((await fetch(at("/api/sample"), { method: "POST", headers: L, body: "{}" })).status, 401); }));
test("won't start over a damaged database", async () => { const d = await mkdtemp(path.join(tmpdir(), "benefits-")); await writeFile(path.join(d, "db.json"), "{oops"); await assert.rejects(createServer({ dataDir: d, env: {} }), /could not be read/); await rm(d, { recursive: true }); });
test("saves the API key in .env, keeps other settings and never sends it back", () => run(async ({ at, dataDir }) => {
  const file = path.join(dataDir, ".env"), key = "sk-ant-test-" + "a".repeat(24), save = (k, h = L) => fetch(at("/api/key"), { method: "POST", headers: h, body: JSON.stringify({ key: k }) });
  await writeFile(file, "PORT=5999\nANTHROPIC_API_KEY=\n");
  assert.equal((await save(key, {})).status, 403);
  for (const k of ["hello", key + "\nPORT=1"]) assert.equal((await save(k)).status, 400);
  const r = await save(key); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ai: true });
  assert.equal(await readFile(file, "utf8"), `PORT=5999\nANTHROPIC_API_KEY=${key}\n`);
  const status = await (await fetch(at("/api/status"), { headers: L })).text(); assert.match(status, /"ai":true/); assert.ok(!status.includes(key));
  await save(""); assert.equal(await readFile(file, "utf8"), "PORT=5999\nANTHROPIC_API_KEY=\n");
}));
test("serves the libraries and fonts itself and blocks other sites", () => run(async ({ at }) => {
  for (const p of ["/vendor/xlsx.full.min.js", "/vendor/fonts.css", "/vendor/fonts/figtree-latin.woff2"]) assert.equal((await fetch(at(p))).status, 200, p);
  for (const p of ["/vendor/..%2F..%2Fpackage.json", "/vendor/..%2F..%2Fdev%2Fserver.mjs", "/vendor/fonts/..%2F..%2F..%2F.env"]) assert.equal((await fetch(at(p))).status, 404, p);
  const page = await fetch(at("/")); assert.match(page.headers.get("content-security-policy"), /connect-src 'self' data: blob:;/);
}));

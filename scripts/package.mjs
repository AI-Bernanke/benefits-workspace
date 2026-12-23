// Writes the two downloads to dist/: the local version (all the code) and the Claude version (one file and its instructions).
import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { deflateRawSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "./bundle.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const LOCAL = ["app", "dev", "test", "e2e", "scripts", "claude-version", "Start on Windows.bat", "Start on Mac.command", "README.md", "CONTRIBUTING.md", "CLAUDE.md", "LICENSE", "package.json", "package-lock.json", "playwright.config.mjs", ".env.example", ".gitignore", ".gitattributes"];
const PRIVATE = /(^|\/)(\.env|CLAUDE\.local\.md|\.DS_Store)$|^dev\/data(\/|$)/;   // never packed, whatever else changes

async function files(entry) {
  if (PRIVATE.test(entry)) return [];
  if (!(await stat(path.join(root, entry))).isDirectory()) return [entry];
  return (await Promise.all((await readdir(path.join(root, entry))).sort().map(f => files(entry + "/" + f)))).flat();
}
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = b => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };

// A plain zip writer, so packaging needs nothing installed and the Mac starter keeps its permission to run.
function zip(entries) {
  const parts = [], index = []; let at = 0; const d = new Date(), time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate();
  for (const [name, data] of entries) {
    const n = Buffer.from(name), z = deflateRawSync(data, { level: 9 }), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc32(data), 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(3 << 8 | 20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE((name.endsWith(".command") ? 0o100755 : 0o100644) * 65536, 38); c.writeUInt32LE(at, 42);
    parts.push(h, n, z); index.push(c, n); at += 30 + n.length + z.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
async function write(name, list) {
  const out = zip(await Promise.all(list.map(async ([to, from]) => [name + "/" + to, await readFile(path.join(root, from))])));
  await writeFile(path.join(root, "dist", name + ".zip"), out); console.log(`dist/${name}.zip, ${list.length} files, ${(out.length / 1048576).toFixed(1)} MB`);
}
await write("benefits-workspace-local", (await Promise.all(LOCAL.map(files))).flat().map(f => [f, f]));
await write("benefits-workspace-claude", [["README.md", "claude-version/README.md"], ["CLAUDE.md", "claude-version/CLAUDE.md"], ["LICENSE", "LICENSE"], ["benefits-workspace.html", "dist/benefits-workspace.html"], ...(await files("app/vendor/licenses")).map(f => ["licenses/" + path.basename(f), f])]);

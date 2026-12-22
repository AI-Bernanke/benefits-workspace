// Quick check before running or publishing: every script parses, every file index.html loads is there, and nothing loads from another site.
import { readFile, readdir, access } from "node:fs/promises";
import vm from "node:vm";
const dir = new URL("../app/", import.meta.url), files = (await readdir(dir)).filter(f => f !== "vendor"), html = await readFile(new URL("index.html", dir), "utf8"), bad = [];
const parse = (src, name) => { try { new vm.Script(src, { filename: name }); } catch (e) { bad.push(`${name}: ${e.message}`); } };
for (const f of files.filter(f => f.endsWith(".js"))) parse(await readFile(new URL(f, dir), "utf8"), f);
[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].forEach((m, i) => parse(m[1], `index.html script ${i + 1}`));
for (const f of files.filter(f => /\.(js|html)$/.test(f))) for (const m of (await readFile(new URL(f, dir), "utf8")).matchAll(/getDocument\([^)]*\)?[^;]*/g)) if (!m[0].includes("isEvalSupported:false")) bad.push(`${f} opens a PDF without isEvalSupported:false, which lets a malicious PDF run code`);
const used = [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)].map(m => m[1]);
for (const f of used) { if (/^(https?:)?\/\//.test(f)) bad.push(`index.html loads ${f} from another site. Put it in app/vendor`); else await access(new URL(f, dir)).catch(() => bad.push(`index.html loads ${f}, which is missing`)); }
for (const f of files) if (/\.(js|css)$/.test(f) && !used.includes(f)) bad.push(`${f} is not loaded by index.html`);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
console.log(`${files.length} app files checked, no problems.`);

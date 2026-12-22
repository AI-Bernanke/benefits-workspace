// Writes dist/benefits-workspace.html: the whole app in one file, libraries and fonts included, for publishing as a Claude artifact.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import vm from "node:vm";
const at = f => new URL("../app/" + f, import.meta.url),
  // Kept as escapes: "</script" and "<!--" would end or break the script tag, and claude.ai refuses a page that holds the U+FFFD character itself.
  esc = s => s.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--").replace(/\uFFFD/g, "\\uFFFD");
const swap = async (text, pattern, make) => { for (const m of [...text.matchAll(pattern)]) { const out = await make(m); text = text.replace(m[0], () => out); } return text; };
let html = await readFile(at("index.html"), "utf8");
html = await swap(html, /<link rel="stylesheet" href="((?:vendor\/)?[\w.-]+\.css)">/g, async ([, f]) => {
  const css = await swap(await readFile(at(f), "utf8"), /url\((fonts\/[\w.-]+)\)/g, async ([, u]) => `url(data:font/woff2;base64,${(await readFile(at("vendor/" + u))).toString("base64")})`);
  return `<style>/* ${f} */\n${css}\n</style>`;
});
html = await swap(html, /<script src="((?:vendor\/)?[\w.-]+\.js)"><\/script>/g, async ([, f]) => { const js = esc(await readFile(at(f), "utf8")); new vm.Script(js, { filename: f }); return `<script>/* ${f} */\n${js}\n</script>`; });
if (/<(?:script|link)\b[^>]*(?:src|href)=/.test(html.replace(/<script>[\s\S]*?<\/script>/g, ""))) throw new Error("Something index.html loads was not put into the bundle.");
if (html.includes("\uFFFD")) throw new Error("The bundle holds the U+FFFD character, which claude.ai refuses.");
await mkdir(new URL("../dist/", import.meta.url), { recursive: true });
await writeFile(new URL("../dist/benefits-workspace.html", import.meta.url), html);
console.log(`dist/benefits-workspace.html, ${(Buffer.byteLength(html) / 1048576).toFixed(1)} MB`);

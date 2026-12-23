// What several browser tests use: made-up PDFs, an Excel reader, and Claude's answers played by the test.
import { readFile } from "node:fs/promises";

// Presses an Excel button and reads the file into rows, one list for each sheet.
export const sheets = async (page, button) => {
  const wait = page.waitForEvent("download"); await button.click(); const bytes = [...await readFile(await (await wait).path())];
  return page.evaluate(b => { const wb = XLSX.read(new Uint8Array(b), { type: "array" }); return Object.fromEntries(wb.SheetNames.map(n => [n, XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true })])); }, bytes);
};
// Answers for Claude. `answer(prompt)` returns the JSON it should reply with, or {tool, input} to use one of the chat's tools. Every question asked is kept.
export async function claude(page, answer) {
  const asked = [];
  await page.route("**/api/sample", async r => {
    const body = r.request().postDataJSON(), prompt = body.messages.flatMap(m => typeof m.content === "string" ? [m.content] : m.content.map(c => c.text || (c.type === "tool_result" ? "TOOL RESULT " + c.content : ""))).join("\n"); asked.push(JSON.stringify(body));
    const out = answer(prompt), tool = out && out.tool, text = typeof out === "string" ? out : JSON.stringify(out), ev = o => `data: ${JSON.stringify(o)}\n\n`;
    if (tool) return r.fulfill({ status: 200, contentType: "text/event-stream", body: ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t" + asked.length, name: tool, input: {} } }) + ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(out.input) } }) + ev({ type: "content_block_stop", index: 0 }) + ev({ type: "message_delta", delta: { stop_reason: "tool_use" } }) });
    await r.fulfill({ status: 200, contentType: "text/event-stream", body: ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) + ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }) + ev({ type: "content_block_stop", index: 0 }) + ev({ type: "message_delta", delta: { stop_reason: "end_turn" } }) });
  });
  return asked;
}
// A small real PDF, with enough words that the app reads it as text.
export function pdf(title) {
  const lines = [title, ...Array.from({ length: 12 }, (_, i) => `Line ${i + 1}. Made-up benefit summary text for a test, with nothing real in it.`)];
  const body = `BT /F1 11 Tf 40 760 Td 16 TL ${lines.map(l => `(${l}) Tj T*`).join(" ")} ET`;
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${body.length}>>stream\n${body}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n"; const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return p; }), x = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, "0") + " 00000 n \n").join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`;
  return { name: title + ".pdf", mimeType: "application/pdf", buffer: Buffer.from(out, "latin1") };
}
// Reads as a renewal with these plans: [{coverage, planName, planType, benefits}].
export const renewal = plans => prompt => prompt.includes('{"plans":[{"coverage":"","planName"') ? { plans: plans.map(({ benefits, ...p }) => ({ carrier: "New Health", ...p })) }
  : { plans: plans.filter(p => prompt.includes(p.planName)).map((p, i) => ({ n: i + 1, benefits: p.benefits })) };
// Holds back the first write `when` says yes to. `reached` settles once it is waiting, `release()` lets it through.
export async function holding(page, when) {
  let release, at, used = false; const gate = new Promise(r => { release = r; }), reached = new Promise(r => { at = r; });
  await page.route("**/api/db", async r => { if (!used && r.request().method() === "PUT" && when(r.request().postDataJSON())) { used = true; at(); await gate; } await r.fallback(); });
  return { reached, release };
}
// Claude, with its answers played by the test: `use(tool, input)` makes the chat call one of its tools and gives back what the tool said.
export async function chat(page) {
  await page.evaluate(() => { const use = window.claude.use; window.steps = []; window.said = [];
    const sample = async (input, o = {}) => { const s = o.tools && window.steps.shift(); if (s) { try { window.said.push(JSON.stringify(await o.tools.find(t => t.name === s[0]).execute(s[1], {}))); } catch (e) { window.said.push("Error: " + e.message); } } return { text: "Done." }; };
    sample.json = async () => ({}); sample.limits = async () => ({}); window.claude.use = async n => n === "sample" ? sample : use(n); });
  return async (tool, input) => {
    const n = await page.evaluate(s => { window.steps.push(s); return window.said.length; }, [tool, input]);
    await page.getByLabel("Message to Claude").fill("Please"); await page.keyboard.press("Enter");
    await page.waitForFunction(n => window.said.length > n, n);
    await page.waitForTimeout(200);   // the grid is drawn again just after a chat change, and only a test types faster than that
    return page.evaluate(() => window.said.at(-1));
  };
}

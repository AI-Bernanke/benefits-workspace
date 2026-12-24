// Saves that cross with something else: a year deleted before a replacement or an edit is written, a rate still on its way, and records that wrongly read as missing.
import { test, expect, SEED, COPIED_YEAR, STOPPED_YEAR } from "./fixtures.mjs";
import { holding } from "./helpers.mjs";

const go = (yearId, section, more = {}) => `go(${JSON.stringify({ view: section ? "year" : "yearhome", ...(section ? { section } : {}), clientId: "c1", yearId, cov: "medical", planTab: "PPO", draft: null, ...more })})`;
const tab = async (page, url) => { const p = await page.context().newPage(); await p.goto(url); await p.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); return p; };
const layout = yearId => ({ id: yearId, yearId, clientId: "c1", updatedAt: 90, sections: [{ id: "s_ded", name: "Deductible", rows: [{ key: "ded_ind", label: "One person" }, { key: "ded_fam", label: "Family" }, { key: "pcp", label: "Doctor" }] }] });
const TYPED = { ...SEED, ...COPIED_YEAR, "plans/n1": { ...COPIED_YEAR["plans/n1"], rates: { EE: 650 }, enroll: { EE: 9 }, updatedAt: 100 } };
const inYear = db => Object.keys(db).filter(k => /^(years|plans|layouts|contribs)\//.test(k) && (k === "years/y2" || db[k].yearId === "y2"));
const edit = async (page, id, value) => { await page.locator(`[data-act="edit-plan"][data-id="${id}"]`).click(); await page.locator("#p0-pcp-inn").fill(value); };

/* ---------- a year really deleted ---------- */
for (const [what, prepare, first] of [
  ["a review with a new plan and a replacement", async page => {
    await page.evaluate(() => { go({ view: "upload", section: "summaries", clientId: "c1", yearId: "y2" }); openDraft({ sourceFile: "renewal.pdf", plans: ["Bronze PPO", "Gold PPO 1750"].map((planName, i) => Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { id: "draft_" + i, planName, fromPdf: true })) }); });
    await page.locator("#p0-match").selectOption("new"); await page.locator("#p1-match").selectOption("n1");
  }, "plans/"],
  ["an edit that adds a row", async page => { await page.evaluate(go("y2", "summaries")); await edit(page, "n1", "$20"); await page.locator('[data-act="lay-add-row"]').first().click(); await page.locator('[id^="p0-row-"][value=""]').first().fill("By hand"); }, "layouts/"],
]) test(`${what} leaves nothing new behind when the year is deleted before the plan's turn comes`, async ({ open }) => {
  const { page, saved, url } = await open(TYPED), other = await tab(page, url); await prepare(page);
  const hold = await holding(page, b => b.path.startsWith(first)); await page.locator("#saveBtn").click(); await hold.reached;
  await other.evaluate(() => deleteYear("y2")); hold.release(); await expect(page.locator("#notice")).toBeVisible();
  await expect.poll(async () => inYear(await saved())).toEqual([]);
});

/* ---------- a rate still on its way ---------- */
for (const [id, view, box] of [["p1", go("y1", "summaries"), "#pm-p1-rates-EE"], ["o1", go("y1", "marketing", { mkGroup: "g1", mkTab: "PPO" }), 'input[data-plan="o1"][data-tier="EE"]']]) test(`a rate typed just before an edit of ${id === "p1" ? "a plan" : "a proposed plan"} is kept when the database is slow`, async ({ open }) => {
  const { page, saved } = await open({ ...SEED, "layouts/y1": layout("y1") }); await page.evaluate(view); let waiting = 0;
  await page.route("**/api/db", async r => { if (r.request().method() === "PUT") { waiting++; await new Promise(ok => setTimeout(ok, 1500)); waiting--; } await r.fallback(); });   // every write takes a second and a half, in order
  await page.locator(box).fill("777"); await edit(page, id, "$20"); await page.locator("#saveBtn").click();
  await expect.poll(async () => (await saved())["plans/" + id].benefits.pcp.inn.value).toBe("$20"); await expect.poll(() => waiting).toBe(0);
  expect((await saved())["plans/" + id].rates.EE).toBe(777);
});

/* ---------- a record that wrongly reads as missing ---------- */
// Read number `at` of `path` finds nothing. With `all`, so does every other read in the next second or so.
const missing = (page, path, at, all) => page.evaluate(([path, at, all]) => {
  const doc = db.doc; let n = 0, until = 0;
  db.doc = p => { const d = doc(p); return { ...d, get: async () => { const hit = p === path && ++n === at; if (hit && all) until = Date.now() + 1300; return hit || Date.now() < until ? { id: d.id, exists: false, data: () => undefined } : d.get(); } }; };
}, [path, at, all]);
test("a plan that was there before an edit is never removed, even when everything reads as missing for a second", async ({ open }) => {
  test.slow();
  for (let at = 1; at <= 4; at++) await test.step("from read " + at, async () => {
    const { page, saved, close } = await open({ ...TYPED, "layouts/y2": layout("y2") }); await page.evaluate(go("y2", "summaries")); await edit(page, "n1", "$20"); await missing(page, "plans/n1", at, true);
    await page.locator("#saveBtn").click(); await page.waitForTimeout(2200); expect((await saved())["plans/n1"], "the plan being edited").toMatchObject({ id: "n1", rates: { EE: 650 } }); await close();
  });
});
test("finishing a copy doesn't copy over an edited plan that wrongly reads as missing once", async ({ open }) => {
  const mine = { ...STOPPED_YEAR["plans/n1"], planName: "Gold renamed", rates: { EE: 655 }, enroll: { EE: 4 }, updatedAt: 99 };
  const { page, saved } = await open({ ...SEED, ...STOPPED_YEAR, "plans/n1": mine }); await page.evaluate(go("y2")); await missing(page, "plans/n1", 1, false);
  await page.locator("#syFinish").click(); await expect(page.locator("#syNote")).toContainText("left to check"); expect((await saved())["plans/n1"]).toMatchObject({ planName: "Gold renamed", rates: { EE: 655 }, enroll: { EE: 4 } });
});

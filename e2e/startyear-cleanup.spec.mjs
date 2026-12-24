// What a save may remove when its plan year seems to be gone: only the records it made itself, and only once a second look agrees.
import { test, expect, SEED, EMPTY_YEAR, COPIED_YEAR, STOPPED_YEAR } from "./fixtures.mjs";
import { claude, pdf, renewal, holding, chat } from "./helpers.mjs";

const go = (yearId, section, more = {}) => `go(${JSON.stringify({ view: section ? "year" : "yearhome", ...(section ? { section } : {}), clientId: "c1", yearId, draft: null, ...more })})`;
const tab = async (page, url) => { const p = await page.context().newPage(); await p.goto(url); await p.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); return p; };
// Everything below belongs to 2028 and was there before any save in these tests.
const rows = (id, coverage) => ({ id, yearId: "y2", clientId: "c1", coverage, sections: [{ id: "s_own", name: "Our rows", rows: [{ key: "r_own", label: "Our own row" }] }], updatedAt: 90 });
const MORE = {
  "layouts/y2_dental": rows("y2_dental", "dental"),
  "contribs/own": { ...SEED["contribs/s1"], id: "own", yearId: "y2", name: "Our own scenario" },
  "plans/own": { ...SEED["plans/p2"], id: "own", yearId: "y2", planName: "Our own plan", updatedAt: 90 },
};
const FULL = { ...SEED, ...COPIED_YEAR, ...MORE, "plans/n1": { ...COPIED_YEAR["plans/n1"], rates: { EE: 650 }, enroll: { EE: 9 }, updatedAt: 100 } };
const HALF = { ...SEED, ...STOPPED_YEAR, ...MORE, "years/y2": { ...STOPPED_YEAR["years/y2"], coverages: ["dental"], contrib: { pay: 12 } } };
const inYear = db => Object.fromEntries(Object.entries(db).filter(([k, v]) => /^(years|plans|layouts|contribs)\//.test(k) && (k === "years/y2" || v.yearId === "y2")));
const newIn = (db, before) => Object.keys(inYear(db)).filter(k => !(k in before)).sort();
const same = (db, before, ...except) => { for (const k of Object.keys(inYear(before))) if (!except.includes(k)) expect(db[k], k).toEqual(before[k]); };

// Makes the page's reads of the 2028 record come back empty: read number `at` alone, or every one while `window.blank` is on. `window.reads` counts them.
const blankReads = (page, at = 0, thenFails = false) => page.evaluate(([at, thenFails]) => {
  const doc = db.doc; window.reads = 0; window.blank = false;
  db.doc = path => { const d = doc(path); return path !== "years/y2" ? d : { ...d, get: async () => { const n = ++window.reads; if (thenFails && n === at + 1) throw new Error("The connection was lost."); return window.blank || n === at ? { id: "y2", exists: false, data: () => undefined } : d.get(); } }; };
}, [at, thenFails]);
const review = async (page, names, matches = names.map(() => "new")) => {
  await page.evaluate(names => { go({ view: "upload", section: "summaries", clientId: "c1", yearId: "y2" }); openDraft({ sourceFile: "renewal.pdf", plans: names.map((planName, i) => Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { id: "draft_" + i, planName, fromPdf: true })) }); }, names);
  for (const [i, m] of matches.entries()) await page.locator(`#p${i}-match`).selectOption(m);
};
const chatRead = async (page, names) => {
  const read = renewal(names.map(planName => ({ coverage: "medical", planName, planType: "PPO", benefits: { ded_ind: { inn: { value: "$1,750", page: 1, quote: "$1,750" } } } })));
  const asked = await claude(page, p => p.includes("Return only JSON in this shape") ? read(p) : p.includes("TOOL RESULT") ? "Done with the renewal." : /"file_id":"([^"]+)"/.test(p) ? { tool: "extract_benefit_summary", input: { file_id: p.match(/"file_id":"([^"]+)"/)[1] } } : "A short name");
  await page.evaluate(`go({view:"tools", tool:"contracts", clientId:"c1", yearId:"y2", draft:null})`);
  return { asked, send: async () => { await page.locator('#chatPanel input[type="file"]').setInputFiles(pdf("renewal")); await page.getByLabel("Message to Claude").fill("Read this renewal"); await page.keyboard.press("Enter"); }, done: () => expect(page.locator("#chatPanel")).toContainText("Done with the renewal.") };
};
// The write `when` picks is stored, but the page is told it failed. `before()` runs first.
const landsButFails = async (page, when, before) => { let used = false; await page.route("**/api/db", async r => { if (used || r.request().method() !== "PUT" || !when(r.request().postDataJSON())) return r.fallback(); used = true; await before(); await r.fetch(); await r.fulfill({ status: 500, json: { message: "The connection was lost." } }); }); };
const expected = (problems, words) => { const hit = problems.filter(p => words.test(p)); problems.splice(0, problems.length, ...problems.filter(p => !words.test(p))); return hit; };

/* ---------- one wrong answer ---------- */
// Each path is run once for every time it looks at the year, with just that one look coming back empty.
const PATHS = {
  "a review": { seed: FULL, start: page => review(page, ["Bronze PPO", "Copper PPO"]), run: async page => { await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveCount(0); await expect(page.locator("#yearBody")).toBeVisible(); }, made: 3 },
  "finishing a copy": { seed: HALF, start: page => page.evaluate(go("y2")), run: async page => { await page.locator("#syFinish").click(); await expect(page.locator("#syNote")).toContainText("left to check"); await expect(page.locator("#syFinish")).toHaveCount(0); }, made: 2, year: { coverages: ["dental"], contrib: { pay: 12 } } },
  "starting a copy": { seed: { ...SEED, ...EMPTY_YEAR, "layouts/y2_dental": MORE["layouts/y2_dental"] }, start: async page => { await page.evaluate(go("y2")); await page.locator("#syOffer").click(); }, run: async page => { await page.locator("#syGo").click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check"); }, made: 4, replaced: ["layouts/y2_dental"] },   // the window says rows already set up are replaced
};
for (const [name, { seed, start, run, made, year, replaced = [] }] of Object.entries(PATHS)) test(`${name} carries on when one look at the year wrongly finds nothing, and nothing is lost`, async ({ open }) => {
  test.slow(); let at = 1, reads = 1;
  for (; at <= reads; at++) await test.step("look " + at, async () => {
    const { page, saved, close } = await open(seed), before = await saved(); await start(page); await blankReads(page, at); await run(page);
    const db = await saved(); same(db, before, "years/y2", ...replaced); for (const k of replaced) expect(db[k], k).toBeTruthy(); expect(newIn(db, before)).toHaveLength(made); expect(db["years/y2"]).toMatchObject({ id: "y2", year: "2028", ...year }); if (name !== "a review") expect(db["years/y2"].copy.done).toBe(true);
    await expect(page.locator("#notice")).toBeHidden(); reads = Math.min(12, await page.evaluate(() => window.reads)); await close();
  });
  expect(at).toBeGreaterThan(4);
});
test("plans the chat saves carry on when one look at the year wrongly finds nothing, and nothing is lost", async ({ open }) => {
  test.slow(); let at = 1, reads = 1;
  for (; at <= reads; at++) await test.step("look " + at, async () => {
    const { page, saved, close } = await open(FULL), before = await saved(), { asked, send, done } = await chatRead(page, ["Bronze PPO", "Copper PPO"]); await blankReads(page, at); await send(); await done();
    const db = await saved(); same(db, before); expect(newIn(db, before)).toHaveLength(3); expect(asked.join("")).not.toContain("was deleted"); reads = Math.min(12, await page.evaluate(() => window.reads)); await close();
  });
  expect(at).toBeGreaterThan(3);
});
test("a look at the year that fails is a failed save, not a deleted year", async ({ open }) => {
  const { page, saved, problems } = await open(FULL), before = await saved(); await review(page, ["Bronze PPO", "Copper PPO"]); await blankReads(page, 3, true); await page.locator("#saveBtn").click();
  await expect(page.locator("#notice")).toContainText("could not all be saved. The connection was lost."); same(await saved(), before); expect(expected(problems, /Saving the reviewed plans failed/)).toHaveLength(1);
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); const db = await saved(); same(db, before); expect(newIn(db, before)).toHaveLength(3);
});

/* ---------- the year keeps coming back empty, though its records are there ---------- */
test("a review whose year stays unreadable takes back its own new records and no others", async ({ open }) => {
  const { page, saved } = await open(FULL), before = await saved(); await review(page, ["Bronze PPO", "Copper PPO"]); await blankReads(page);
  const hold = await holding(page, b => b.value && b.value.planName === "Copper PPO"); await page.locator("#saveBtn").click(); await hold.reached; expect(newIn(await saved(), before)).toHaveLength(2);
  await page.evaluate(() => { window.blank = true; }); hold.release(); await expect(page.locator("#notice")).toContainText("because the plan year was deleted.");
  const db = await saved(); same(db, before); expect(newIn(db, before)).toEqual([]);
});
test("a copy whose year stays unreadable takes back its own new records, not those of an earlier try", async ({ open }) => {
  const { page, saved } = await open(HALF), before = await saved(); await page.evaluate(go("y2")); await blankReads(page);
  const hold = await holding(page, b => b.path === "contribs/n3"); await page.locator("#syFinish").click(); await hold.reached; expect(newIn(await saved(), before)).toEqual(["plans/n2"]);
  await page.evaluate(() => { window.blank = true; }); hold.release(); await expect(page.locator("#notice")).toHaveText("This plan year was deleted.");
  const db = await saved(); same(db, before); expect(newIn(db, before)).toEqual([]);
});
test("plans the chat saves into a year that stays unreadable are taken back, and no others", async ({ open }) => {
  const { page, saved } = await open(FULL), before = await saved(), { asked, send, done } = await chatRead(page, ["Bronze PPO", "Copper PPO"]); await blankReads(page);
  const hold = await holding(page, b => b.value && b.value.planName === "Copper PPO"); await send(); await hold.reached; expect(newIn(await saved(), before)).toHaveLength(2);
  await page.evaluate(() => { window.blank = true; }); hold.release(); await done(); expect(asked.join("")).toContain("Nothing was saved, because the plan year was deleted.");
  const db = await saved(); same(db, before); expect(newIn(db, before)).toEqual([]);
});
test("a plan and rows that were there before stay when an edit, or a replacement from a PDF, can't read the year any more", async ({ open }) => {
  for (const what of ["edit", "replacement"]) await test.step(what, async () => {
    const { page, saved, close } = await open({ ...FULL, "layouts/y2": { ...rows("y2"), coverage: undefined, sections: [{ id: "s_ded", name: "Deductible", rows: [{ key: "ded_ind", label: "One person" }, { key: "pcp", label: "Doctor" }] }] } }), before = await saved();
    if (what === "edit") { await page.evaluate(go("y2", "summaries")); await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator("#p0-pcp-inn").fill("$20"); await page.locator('[data-act="lay-add-row"]').first().click(); await page.locator('[id^="p0-row-"][value=""]').first().fill("By hand"); }
    else await review(page, ["Gold PPO 1750"], ["n1"]);
    await blankReads(page); const hold = await holding(page, b => b.path === "plans/n1"); await page.locator("#saveBtn").click(); await hold.reached; await page.evaluate(() => { window.blank = true; }); hold.release();
    await expect(page.locator("#notice")).toContainText("because the plan year was deleted."); const db = await saved(); same(db, before, "plans/n1", "layouts/y2"); expect(newIn(db, before)).toEqual([]);
    expect(db["plans/n1"]).toMatchObject({ id: "n1", yearId: "y2", rates: { EE: 650 }, enroll: { EE: 9 } }); expect(db["layouts/y2"].sections[0].rows.length).toBeGreaterThan(1); await close();
  });
});

/* ---------- a year really deleted ---------- */
test("a new plan that was stored though its save reported a failure goes too when the year was deleted", async ({ open }) => {
  await test.step("a review", async () => {
    const { page, url, saved, problems, close } = await open(FULL), other = await tab(page, url); await review(page, ["Bronze PPO"]);
    await landsButFails(page, b => b.path.startsWith("plans/"), () => other.evaluate(() => deleteYear("y2"))); await page.locator("#saveBtn").click();
    await expect(page.locator("#notice")).toContainText("because the plan year was deleted."); expect(inYear(await saved())).toEqual({}); expected(problems, /Failed to load resource/); await close();
  });
  await test.step("the chat", async () => {
    const { page, url, saved, problems, close } = await open(FULL), other = await tab(page, url), { asked, send, done } = await chatRead(page, ["Bronze PPO"]);
    await landsButFails(page, b => b.path.startsWith("plans/"), () => other.evaluate(() => deleteYear("y2"))); await send(); await done();
    expect(asked.join("")).toContain("because the plan year was deleted."); expect(inYear(await saved())).toEqual({}); expected(problems, /Failed to load resource/); await close();
  });
});
test("a deleted year stays deleted, without an error, when the last sweep behind it fails", async ({ open }) => {
  const { page, saved, problems } = await open(FULL); await page.evaluate(go("y2"));
  await page.route("**/api/db", r => r.request().method() === "PUT" && r.request().postDataJSON().path === "plans/late" && r.request().postDataJSON().value === null ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback());
  const last = await holding(page, b => b.path === "years/y2"); const trash = page.locator('#nav [data-act="del-year"][data-id="y2"]'); await trash.hover(); await trash.click(); await page.locator("#delYes").click(); await last.reached;
  await page.evaluate(p => db.doc("plans/late").set(p), { ...FULL["plans/own"], id: "late" }); last.release();
  await expect(page.locator("#delDlg")).toHaveCount(0); await expect(page.locator("#notice")).toHaveText("Plan year 2028 was deleted."); expect((await saved())["years/y2"]).toBe(undefined);
  expected(problems, /Failed to load resource/); expect(expected(problems, /after the plan year was deleted/)).toHaveLength(1);
});

/* ---------- the same plan edited twice ---------- */
// The page with a switch, `window.late`: while it is on, news about plans doesn't arrive.
const slowNews = async page => {
  await page.addInitScript(() => { let c; Object.defineProperty(window, "claude", { configurable: true, get: () => c, set: v => { const use = v.use; c = { ...v, use: async n => { const d = await use(n); if (n !== "db" || !d || d.slow) return d;
    const coll = d.collection; d.slow = true; d.collection = name => { const q = coll(name); return name !== "plans" ? q : { ...q, onSnapshot: (cb, no) => q.onSnapshot(s => { if (!window.late) cb(s); }, no) }; }; return d; } }; } }); });
  await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
};
test("the same plan can be edited twice in a row before the first edit's news arrives", async ({ open }) => {
  for (const [id, view] of [["n1", go("y2", "summaries")], ["o1", go("y1", "marketing", { mkGroup: "g1", mkTab: "PPO", cov: "medical" })]]) await test.step(id, async () => {
    const { page, saved, close } = await open(FULL), before = (await saved())["plans/" + id]; await slowNews(page); await page.evaluate(view); await page.evaluate(() => { window.late = true; });
    for (const [was, now] of [["$25 copay", "$20"], ["$20", "$22"]]) {
      await page.locator(`[data-act="edit-plan"][data-id="${id}"]`).click(); await expect(page.locator("#p0-pcp-inn")).toHaveValue(was); await page.locator("#p0-pcp-inn").fill(now);
      await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); await expect(page.locator("#notice")).toBeHidden(); expect((await saved())["plans/" + id].benefits.pcp.inn.value).toBe(now);
    }
    const after = (await saved())["plans/" + id], kept = p => [p.role, p.groupId, p.rates, p.enroll, p.createdAt]; expect(kept(after)).toEqual(kept(before));
    // What the page holds is what the news would have brought.
    const held = await page.evaluate(id => data.plans.find(p => p.id === id), id); await page.evaluate(() => { window.late = false; }); await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
    expect(held).toEqual(await page.evaluate(id => data.plans.find(p => p.id === id), id)); await close();
  });
});
test("a rate typed while a chat change is finishing stays on the page, and what is typed next goes with it", async ({ open }) => {
  const { page, saved } = await open(FULL); await slowNews(page); const use = await chat(page); await page.evaluate(go("y1", "summaries", { cov: "medical", planTab: "All" })); await page.evaluate(() => { window.late = true; });
  const change = await holding(page, b => b.path === "plans/p1"), said = use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] }); await change.reached;
  await page.locator("#pm-p1-rates-EE").fill("777"); await page.locator("#pm-p1-rates-EE").press("Tab"); const rate = await holding(page, b => b.path === "plans/p1"); change.release(); await said; await rate.reached;
  expect(await page.evaluate(() => { const p = data.plans.find(x => x.id === "p1"); return [p.rates.EE, p.benefits.pcp.inn.value]; })).toEqual([777, "$30"]); rate.release();
  await expect.poll(async () => { const p = (await saved())["plans/p1"]; return [p.rates.EE, p.benefits.pcp.inn.value]; }).toEqual([777, "$30"]);
});
test("a first edit that failed isn't taken for saved, and a plan removed elsewhere is reported as removed", async ({ open }) => {
  const { page, url, saved, problems } = await open(FULL), other = await tab(page, url); await page.evaluate(go("y2", "summaries")); let fail = true;
  await page.route("**/api/db", r => fail && r.request().method() === "PUT" && r.request().postDataJSON().path === "plans/n1" ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback());
  await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator("#p0-pcp-inn").fill("$20"); await page.locator("#saveBtn").click(); await expect(page.locator("#notice")).toContainText("The connection was lost.");
  expect(await page.evaluate(() => data.plans.find(p => p.id === "n1").benefits.pcp.inn.value)).toBe("$25 copay"); fail = false; expected(problems, /Failed to load resource/);
  await other.evaluate(() => db.doc("plans/n1").delete()); await page.waitForFunction(() => !data.plans.some(p => p.id === "n1")); await page.locator("#saveBtn").click();
  await expect(page.locator("#notice")).toHaveText("Gold PPO 1500 was removed after you opened it, so your changes can't be saved. They are still on this screen. Copy anything you need, then press Cancel."); await expect(page.locator("#p0-pcp-inn")).toHaveValue("$20"); expect((await saved())["plans/n1"]).toBe(undefined);
});

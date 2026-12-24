// Writes that cross: grid values still on their way when their plan is edited, and records that read as missing although they are there.
import { test, expect, SEED, EMPTY_YEAR, COPIED_YEAR, STOPPED_YEAR } from "./fixtures.mjs";
import { claude, pdf, renewal, holding, chat } from "./helpers.mjs";

const go = (yearId, section, more = {}) => `go(${JSON.stringify({ view: section ? "year" : "yearhome", ...(section ? { section } : {}), clientId: "c1", yearId, cov: "medical", planTab: "All", draft: null, ...more })})`;
const MARKETING = go("y1", "marketing", { mkGroup: "g1", mkTab: "PPO" });
const tab = async (page, url) => { const p = await page.context().newPage(); await p.goto(url); await p.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); return p; };
const rows = (id, yearId, label, updatedAt = 90) => ({ id, yearId, clientId: "c1", updatedAt, sections: [{ id: "s_ded", name: "Deductible", rows: [{ key: "ded_ind", label }, { key: "ded_fam", label: "Family" }, { key: "pcp", label: "Doctor" }] }] });
const single = (id, planName, more) => ({ ...SEED["plans/p1"], id, planName, planType: "", columns: [{ id: "val", name: "Benefit" }], benefits: {}, enroll: {}, ...more });
const YEAR = {
  ...SEED, "layouts/y1": rows("y1", "y1", "One person"), "layouts/y1_std": { ...rows("y1_std", "y1", "Benefit"), coverage: "std" }, "plans/p1": { ...SEED["plans/p1"], censusPlan: "Gold" },
  "plans/std": single("std", "Short-term disability", { coverage: "std", rates: { flat: 0.3 }, vols: { flat: 1000 }, rateUnit: 10 }),
  "censuses/cen": { id: "cen", yearId: "y1", clientId: "c1", name: "Census", createdAt: 9, counts: { medical: { plans: [{ name: "Gold", tiers: { EE: 12 } }, { name: "Copper", tiers: { EE: 3 } }] } } },
};
const FULL = { ...SEED, ...COPIED_YEAR, "plans/n1": { ...COPIED_YEAR["plans/n1"], rates: { EE: 650 }, enroll: { EE: 9 }, updatedAt: 100 } };
// Every write takes `ms`. `failWhen` picks writes that then fail.
const slow = async (page, ms, failWhen = () => false) => { const s = { waiting: 0 }; await page.route("**/api/db", async r => { if (r.request().method() !== "PUT") return r.fallback(); s.waiting++; await new Promise(ok => setTimeout(ok, ms)); s.waiting--; if (failWhen(r.request().postDataJSON())) return r.fulfill({ status: 500, json: { message: "The connection was lost." } }); await r.fallback(); }); return s; };
const pencil = (page, id) => page.locator(`[data-act="edit-plan"][data-id="${id}"]`).click();
const rename = async (page, id, carrier) => { await pencil(page, id); await page.locator("#p0-carrier").fill(carrier); await page.locator("#saveBtn").click(); };
const settled = async (page, saved, s, id, carrier) => { await expect.poll(async () => (await saved())["plans/" + id].carrier, { timeout: 15000 }).toBe(carrier); await expect.poll(() => s.waiting).toBe(0); await page.waitForTimeout(100); await expect.poll(() => s.waiting).toBe(0); return (await saved())["plans/" + id]; };
const quiet = (problems, words) => problems.splice(0, problems.length, ...problems.filter(p => !words.test(p)));

/* ---------- grid values still on their way ---------- */
const FIELDS = [
  ["a rate", "p1", "medical", p => p.locator("#pm-p1-rates-FAM").fill("1999"), p => p.rates.FAM, 1999],
  ["a cleared rate", "p1", "medical", p => p.locator("#pm-p1-rates-FAM").fill(""), p => p.rates.FAM ?? null, null],
  ["enrollment", "p1", "medical", p => p.locator("#pm-p1-enroll-EE").fill("33"), p => p.enroll.EE, 33],
  ["the rate structure", "p1", "medical", p => p.locator("#pm-p1-tierCount").selectOption("3"), p => p.tierCount, 3],
  ["the census match", "p1", "medical", p => p.locator("#pm-p1-censusPlan").selectOption("Copper"), p => p.censusPlan, "Copper"],
  ["a rate for volume", "std", "std", p => p.locator("#pm-std-rates-flat").fill("0.45"), p => p.rates.flat, 0.45],
  ["covered volume", "std", "std", p => p.locator("#pm-std-vols-flat").fill("5000"), p => p.vols.flat, 5000],
  ["the rate unit", "std", "std", p => p.locator("#pm-std-rateUnit").selectOption("100"), p => p.rateUnit, 100],
  ["a Marketing rate", "o1", null, p => p.locator('input[data-plan="o1"][data-tier="FAM"]').fill("1888"), p => p.rates.FAM, 1888],
  ["a cleared Marketing rate", "o1", null, p => p.locator('input[data-plan="o1"][data-tier="FAM"]').fill(""), p => p.rates.FAM ?? null, null],
];
for (const [what, id, cov, type, read, value] of FIELDS) test(`${what} entered just before an edit is kept when the database is slow`, async ({ open }) => {
  const { page, saved } = await open(YEAR); await page.evaluate(cov ? go("y1", "summaries", { cov }) : MARKETING); const s = await slow(page, 700);
  await type(page); await rename(page, id, "New Health"); expect(read(await settled(page, saved, s, id, "New Health"))).toBe(value);
  await expect.poll(() => page.evaluate(id => data.plans.find(p => p.id === id), id).then(read)).toBe(value);   // and the page shows the same
});
test("a cleared census match stays cleared through an edit", async ({ open }) => {
  const { page, saved } = await open({ ...YEAR, "plans/p1": { ...YEAR["plans/p1"], censusPlan: "Copper" } }); await page.evaluate(go("y1", "summaries")); const s = await slow(page, 700);
  await page.locator("#pm-p1-censusPlan").selectOption(""); await rename(page, "p1", "New Health"); expect((await settled(page, saved, s, "p1", "New Health")).censusPlan || "").toBe("");
});
test("several values typed one after another are all kept, with an edit right behind them", async ({ open }) => {
  const { page, saved } = await open(YEAR); await page.evaluate(go("y1", "summaries")); const s = await slow(page, 600);
  for (const [box, v] of [["rates-EE", "701"], ["enroll-EE", "31"], ["rates-ES", "1301"], ["enroll-FAM", "11"]]) { await page.locator("#pm-p1-" + box).fill(v); await page.locator("#pm-p1-" + box).press("Tab"); await page.waitForTimeout(250); }
  await rename(page, "p1", "New Health"); const p = await settled(page, saved, s, "p1", "New Health"); expect([p.rates.EE, p.enroll.EE, p.rates.ES, p.enroll.FAM, p.rates.FAM]).toEqual([701, 31, 1301, 11, 1800]);
});
test("a colleague's newer rate is kept by an edit that waited for its own", async ({ open }) => {
  const { page, saved, url } = await open(YEAR), other = await tab(page, url); await page.evaluate(go("y1", "summaries")); await other.evaluate(go("y1", "summaries")); const s = await slow(page, 700);
  await page.locator("#pm-p1-rates-EE").fill("777"); await pencil(page, "p1"); await page.locator("#p0-carrier").fill("New Health"); await expect.poll(async () => (await saved())["plans/p1"].rates.EE).toBe(777);
  await expect(other.locator("#pm-p1-rates-EE")).toHaveValue("777.00"); await other.locator("#pm-p1-rates-FAM").fill("1999"); await other.locator("#pm-p1-rates-FAM").press("Tab"); await expect.poll(async () => (await saved())["plans/p1"].rates.FAM).toBe(1999);
  await page.locator("#saveBtn").click(); const p = await settled(page, saved, s, "p1", "New Health"); expect([p.rates.EE, p.rates.FAM]).toEqual([777, 1999]);
});
test("a rate that couldn't be saved is reported after the edit, which still goes through", async ({ open }) => {
  for (const id of ["p1", "o1"]) await test.step(id, async () => {
    const { page, saved, problems, close } = await open(YEAR); await page.evaluate(id === "p1" ? go("y1", "summaries") : MARKETING); const s = await slow(page, 700, b => b.path === "plans/" + id && b.value.rates.EE === 777), was = YEAR["plans/" + id].rates.EE;
    await page.locator(id === "p1" ? "#pm-p1-rates-EE" : 'input[data-plan="o1"][data-tier="EE"]').fill("777"); await rename(page, id, "New Health"); expect((await settled(page, saved, s, id, "New Health")).rates.EE).toBe(was);
    await expect(page.locator("#yearBody")).toBeVisible(); await expect(page.locator("#notice")).toHaveText("Saved, but some rates or counts you typed just before were not. Check them on this plan."); expect(await page.evaluate(id => data.plans.find(p => p.id === id).rates.EE, id)).toBe(was);
    await rename(page, id, "Newer Health"); await settled(page, saved, s, id, "Newer Health"); await expect(page.locator("#yearBody")).toBeVisible(); await expect(page.locator("#notice")).toBeHidden(); quiet(problems, /Failed to load resource/); await close();   // said once
  });
});
test("a rate that failed and was then typed again isn't reported as lost", async ({ open }) => {
  const { page, saved, problems } = await open(YEAR); await page.evaluate(go("y1", "summaries")); let fail = true; await page.route("**/api/db", r => fail && r.request().method() === "PUT" ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback());
  const type = async v => { await page.locator("#pm-p1-rates-EE").fill(v); await page.locator("#pm-p1-rates-EE").press("Tab"); }; await type("777"); await expect(page.locator("#notice")).toContainText("could not be saved"); fail = false; await type("778"); await expect.poll(async () => (await saved())["plans/p1"].rates.EE).toBe(778);
  await rename(page, "p1", "New Health"); await expect(page.locator("#yearBody")).toBeVisible(); await expect(page.locator("#notice")).toBeHidden(); expect((await saved())["plans/p1"]).toMatchObject({ carrier: "New Health", rates: { EE: 778 } }); quiet(problems, /Failed to load resource/);
});
test("a rate typed while the plan's edit is still being saved doesn't undo the edit, and is kept", async ({ open }) => {
  for (const id of ["p1", "o1"]) await test.step(id, async () => {
    const { page, saved, close } = await open(YEAR), view = id === "p1" ? go("y1", "summaries") : MARKETING; await page.evaluate(view); const hold = await holding(page, b => b.path === "plans/" + id);
    await rename(page, id, "New Health"); await hold.reached; await page.evaluate(view); const box = page.locator(id === "p1" ? "#pm-p1-rates-EE" : 'input[data-plan="o1"][data-tier="EE"]'); await box.fill("777"); await box.press("Tab"); await page.waitForTimeout(300); hold.release();
    await expect.poll(async () => { const p = (await saved())["plans/" + id]; return [p.carrier, p.rates.EE]; }).toEqual(["New Health", 777]); await close();
  });
});
test("marking a plan as checked right after typing a rate keeps the rate", async ({ open }) => {
  const { page, saved } = await open(FULL); await page.evaluate(go("y2", "summaries")); const s = await slow(page, 600);
  await page.locator("#pm-n1-rates-EE").fill("777"); await page.locator("#syOk-n1").click(); await expect.poll(async () => (await saved())["plans/n1"].from.checked).toBe(true); await expect.poll(() => s.waiting).toBe(0); expect((await saved())["plans/n1"].rates.EE).toBe(777);
});
test("a rate the chat is still saving isn't lost to an edit started meanwhile", async ({ open }) => {
  const { page, saved } = await open(YEAR), use = await chat(page); await page.evaluate(go("y1", "summaries")); const hold = await holding(page, b => b.path === "plans/p1");
  const said = use("set_premium_inputs", { plan: "Gold PPO 1500", rates: { EE: 777 } }); await hold.reached; await rename(page, "p1", "New Health"); await page.waitForTimeout(400); hold.release(); await said;
  await expect(page.locator("#notice")).toContainText("was changed after you opened it"); const p = (await saved())["plans/p1"]; expect([p.rates.EE, p.carrier]).toEqual([777, "Sample Health"]);
});
test("a cleared rate and the one typed right after it are both sent, whether the database merges rates or replaces them", async ({ open }) => {
  for (const merges of [true, false]) await test.step(merges ? "merges" : "replaces", async () => {
    const { page, saved, problems, close } = await open(YEAR); await page.evaluate(go("y1", "summaries"));
    // Each update takes a while, and the first one fails.
    await page.evaluate(merges => {
      const doc = db.doc; let n = 0; window.sent = [];
      db.doc = path => { const d = doc(path); return path !== "plans/p1" ? d : { ...d, update: async v => {
        const first = !n++; window.sent.push(JSON.parse(JSON.stringify(v))); await new Promise(ok => setTimeout(ok, 500)); if (first) throw new Error("The connection was lost.");
        const was = (await d.get()).data(); return d.update(merges ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x && typeof x === "object" ? { ...was[k], ...x } : x])) : v);
      } }; };
    }, merges);
    for (const [k, v] of [["EE", ""], ["ES", "1301"]]) { await page.locator("#pm-p1-rates-" + k).fill(v); await page.locator("#pm-p1-rates-" + k).press("Tab"); }
    await expect.poll(async () => (await saved())["plans/p1"].rates.ES).toBe(1301); const p = (await saved())["plans/p1"]; expect([p.rates.EE ?? null, p.rates.FAM]).toEqual([null, 1800]);
    expect((await page.evaluate(() => window.sent)).at(-1).rates).toMatchObject({ EE: null, ES: 1301 }); quiet(problems, /Failed to load resource/); await close();
  });
});
test("an edit stops waiting for a change that gets no answer, keeps what was typed, and doesn't go through later on its own", async ({ open }) => {
  for (const id of ["p1", "o1"]) await test.step(id, async () => {
    const { page, saved, close } = await open(YEAR); await page.evaluate(id === "p1" ? go("y1", "summaries") : MARKETING); const box = page.locator(id === "p1" ? "#pm-p1-rates-EE" : 'input[data-plan="o1"][data-tier="EE"]'), before = await saved();
    await page.evaluate(() => { const later = window.setTimeout; window.setTimeout = (f, ms, ...a) => later(f, ms === 20000 ? 700 : ms, ...a); });   // the app waits 20 seconds, the test doesn't
    const hold = await holding(page, b => b.path === "plans/" + id); await box.fill("777"); await pencil(page, id); await page.locator("#p0-carrier").fill("New Health"); await page.locator("#p0-pcp-inn").fill("$20"); await page.locator('[data-act="lay-add-row"]').first().click(); await page.locator('[id^="p0-row-"][value=""]').first().fill("By hand");
    await page.locator("#saveBtn").click(); await hold.reached; await expect(page.locator("#saveBtn")).toHaveText("Saving…");
    for (let i = 0; i < 2; i++) {
      await expect(page.locator("#notice")).toHaveText("An earlier change to this plan is still being saved, so these edits aren't saved yet. They are still on this screen. Try again in a moment.");
      await expect(page.locator("#saveBtn")).toBeEnabled(); await expect(page.locator("#saveBtn")).toHaveText("Save changes"); await expect(page.getByRole("button", { name: "Cancel" })).toBeEnabled();
      await expect(page.locator("#p0-carrier")).toHaveValue("New Health"); await expect(page.locator("#p0-pcp-inn")).toHaveValue("$20"); await expect(page.locator('[id^="p0-row-"][value="By hand"]')).toHaveCount(1);
      if (!i) { await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveText("Saving…"); }   // still no answer: the same again
    }
    hold.release(); await expect.poll(async () => (await saved())["plans/" + id].rates.EE).toBe(777); await page.waitForTimeout(900);
    let db = await saved(); expect([db["plans/" + id].carrier, db["plans/" + id].benefits.pcp.inn.value]).toEqual([before["plans/" + id].carrier, "$25 copay"]); expect(db["layouts/y1"]).toEqual(before["layouts/y1"]);
    await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); db = await saved(); expect(db["plans/" + id]).toMatchObject({ carrier: "New Health", rates: { EE: 777 } }); expect(JSON.stringify(db["layouts/y1"])).toContain("By hand"); await close();
  });
});
test("on a phone, the message of a save that failed is on the screen, however far down the person was", async ({ open }) => {
  for (const [why, fail, said] of [
    ["the plan changed elsewhere", other => other.evaluate(() => db.doc("plans/p1").update({ carrier: "Theirs", updatedAt: Date.now() })), "Gold PPO 1500 was changed after you opened it"],
    ["the plan was removed elsewhere", other => other.evaluate(() => db.doc("plans/p1").delete()), "Gold PPO 1500 was removed after you opened it"],
    ["the connection was lost", (_, page) => page.route("**/api/db", r => r.request().method() === "PUT" ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback()), "The connection was lost."],
    ["an earlier change gets no answer", (_, page) => page.evaluate(() => { const later = window.setTimeout; window.setTimeout = (f, ms, ...a) => later(f, ms === 20000 ? 300 : ms, ...a); planWrite("p1", {}, () => new Promise(() => {})); }), "An earlier change to this plan is still being saved"],
  ]) await test.step(why, async () => {
    const { page, url, problems, close } = await open(YEAR); await page.setViewportSize({ width: 390, height: 780 }); await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); const other = await tab(page, url);
    await page.evaluate(go("y1", "summaries")); await pencil(page, "p1"); await page.locator("#p0-carrier").fill("New Health"); await fail(other, page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300); await expect(page.locator("#notice")).not.toBeInViewport();
    await page.locator("#saveBtn").click(); await expect(page.locator("#notice")).toContainText(said); await expect(page.locator("#notice")).toBeInViewport({ ratio: 1 }); await expect(page.locator("#saveBtn")).toBeFocused(); await expect(page.locator("#p0-carrier")).toHaveValue("New Health"); quiet(problems, /Failed to load resource/); await close();
  });
});

/* ---------- records that read as missing ---------- */
// Makes reads of the picked records come back empty: the first `times` of each, or all of them once `window.blank` is on.
const blank = (page, picks) => page.evaluate(picks => {
  const doc = db.doc, seen = {}; window.blank = false; window.reads = seen;
  db.doc = path => { const d = doc(path); return { ...d, get: async () => { const n = seen[path] = (seen[path] || 0) + 1; return (path in picks && n <= picks[path]) || (window.blank && path === "years/y2") ? { id: d.id, exists: false, data: () => undefined } : d.get(); } }; };
}, picks);
const forget = (page, coll, id) => page.evaluate(([coll, id]) => { data[coll] = data[coll].filter(x => x.id !== id); }, [coll, id]);   // as if the news of it hadn't arrived
const byHand = async page => { await page.locator('[data-act="lay-add-row"]').first().click(); await page.locator('[id^="p0-row-"][value=""]').first().fill("By hand"); };
const goneYear = (page, hold) => page.evaluate(() => { window.blank = true; }).then(() => hold.release());

test("rows that were there before a save are never removed, however they read", async ({ open }) => {
  for (const [what, times, unheard] of [["shown on the page, never found", 9, false], ["not shown yet, missed once", 1, true]]) await test.step(what, async () => {
    const { page, saved, close } = await open({ ...FULL, "layouts/y2": rows("y2", "y2", "One person") }); await page.evaluate(go("y2", "summaries")); await pencil(page, "n1"); await byHand(page);
    if (unheard) await forget(page, "layouts", "y2"); await blank(page, { "layouts/y2": times }); const hold = await holding(page, b => b.path === "plans/n1"); await page.locator("#saveBtn").click(); await hold.reached; await goneYear(page, hold);
    await expect(page.locator("#notice")).toContainText("because the plan year was deleted."); const db = await saved(); expect([!!db["layouts/y2"], !!db["plans/n1"]]).toEqual([true, true]); await close();
  });
});
test("rows that were there before the chat saved plans are never removed", async ({ open }) => {
  const { page, saved } = await open({ ...FULL, "layouts/y2": rows("y2", "y2", "One person") }), read = renewal([{ coverage: "medical", planName: "Bronze PPO", planType: "PPO", benefits: { ded_ind: { inn: { value: "$1,750", page: 1, quote: "$1,750" } } } }]);
  await claude(page, p => p.includes("Return only JSON in this shape") ? read(p) : p.includes("TOOL RESULT") ? "Done with the renewal." : /"file_id":"([^"]+)"/.test(p) ? { tool: "extract_benefit_summary", input: { file_id: p.match(/"file_id":"([^"]+)"/)[1] } } : "A short name");
  await page.evaluate(`go({view:"tools", tool:"contracts", clientId:"c1", yearId:"y2", draft:null})`); await forget(page, "layouts", "y2"); await blank(page, { "layouts/y2": 1 }); const hold = await holding(page, b => b.path.startsWith("plans/"));
  await page.locator('#chatPanel input[type="file"]').setInputFiles(pdf("renewal")); await page.getByLabel("Message to Claude").fill("Read this renewal"); await page.keyboard.press("Enter"); await hold.reached; await goneYear(page, hold);
  await expect(page.locator("#chatPanel")).toContainText("Done with the renewal."); const db = await saved(); expect([!!db["layouts/y2"], Object.values(db).filter(p => p.planName === "Bronze PPO").length]).toEqual([true, 0]);
});
const EDITED = { ...SEED, ...STOPPED_YEAR, "years/y2": { ...STOPPED_YEAR["years/y2"], copy: { ...STOPPED_YEAR["years/y2"].copy, rows: false, at: 1000 } }, "layouts/y2": rows("y2", "y2", "Our own wording", 2000),
  "plans/n1": { ...STOPPED_YEAR["plans/n1"], planName: "Gold renamed", rates: { EE: 655 }, enroll: { EE: 4 }, updatedAt: 99 }, "contribs/n3": { ...COPIED_YEAR["contribs/n3"], name: "Our own split" } };
for (const [what, times, unheard] of [["the page still shows but the database never finds", 99, false], ["the page hasn't heard of and the database misses once", 1, true]]) test(`finishing a copy leaves alone an edited plan, scenario and rows that ${what}`, async ({ open }) => {
  const { page, saved } = await open(EDITED); await page.evaluate(go("y2")); if (unheard) for (const [c, id] of [["plans", "n1"], ["contribs", "n3"], ["layouts", "y2"]]) await forget(page, c, id);
  await blank(page, { "plans/n1": times, "contribs/n3": times, "layouts/y2": times }); await page.locator("#syFinish").click(); await expect.poll(async () => (await saved())["years/y2"].copy.done).toBe(true);
  const db = await saved(); expect(db["plans/n1"]).toEqual(EDITED["plans/n1"]); expect(db["contribs/n3"]).toEqual(EDITED["contribs/n3"]); expect(db["layouts/y2"].sections[0].rows[0].label).toBe("Our own wording"); expect(db["plans/n2"].planName).toBe("Silver PPO 3000");
});
test("a copy that stops takes back nothing that was there before, when that read as missing once", async ({ open }) => {
  const { page, saved } = await open(EDITED); await page.evaluate(go("y2")); for (const [c, id] of [["plans", "n1"], ["contribs", "n3"], ["layouts", "y2"]]) await forget(page, c, id);
  await blank(page, { "plans/n1": 1, "contribs/n3": 1, "layouts/y2": 1 }); const hold = await holding(page, b => b.path === "plans/n2"); await page.locator("#syFinish").click(); await hold.reached; await goneYear(page, hold);
  await expect(page.locator("#notice")).toHaveText("This plan year was deleted."); const db = await saved(); expect(["plans/n1", "contribs/n3", "layouts/y2", "plans/n2"].map(k => !!db[k])).toEqual([true, true, true, false]);
});
test("a first copy looks for each plan and the scenario only once", async ({ open }) => {
  const { page } = await open({ ...SEED, ...EMPTY_YEAR }); await page.evaluate(go("y2")); await blank(page, {}); await page.locator("#syOffer").click(); await page.locator("#syGo").click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  const reads = await page.evaluate(() => window.reads), made = await page.evaluate(() => [...data.plans, ...data.contribs].filter(x => x.yearId === "y2").map(x => (x.columns ? "plans/" : "contribs/") + x.id)); expect(made).toHaveLength(3); expect(made.map(k => reads[k])).toEqual([1, 1, 1]);
});

test("trying a save again keeps the rates typed on a plan that was already saved, when it reads as missing once", async ({ open }) => {
  const { page, saved, problems } = await open(FULL); let fail = true;
  await page.evaluate(() => { go({ view: "upload", section: "summaries", clientId: "c1", yearId: "y2" }); openDraft({ sourceFile: "renewal.pdf", plans: ["Bronze PPO", "Copper PPO"].map((planName, i) => Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { id: "draft_" + i, planName, fromPdf: true })) }); });
  for (const i of [0, 1]) await page.locator(`#p${i}-match`).selectOption("new");
  await page.route("**/api/db", r => fail && r.request().method() === "PUT" && r.request().postDataJSON().value?.planName === "Copper PPO" ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback());
  await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveText("Try saving again"); fail = false; quiet(problems, /Failed to load resource/);
  const id = await page.evaluate(() => state.draft.plans[0].savedAs); await page.evaluate(id => db.doc("plans/" + id).update({ rates: { EE: 612 }, enroll: { EE: 7 } }), id);   // typed by a colleague meanwhile
  await blank(page, { ["plans/" + id]: 1 }); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); expect((await saved())["plans/" + id]).toMatchObject({ planName: "Bronze PPO", rates: { EE: 612 }, enroll: { EE: 7 } });
});
const ROWLESS = { ...SEED, ...STOPPED_YEAR, "layouts/y1": rows("y1", "y1", "Last year's own wording"), "years/y2": { ...STOPPED_YEAR["years/y2"], copy: { ...STOPPED_YEAR["years/y2"].copy, rows: false, at: 1000 } } };
test("finishing a copy again brings the rows back after a clean-up that turned out to be wrong", async ({ open }) => {
  const { page, saved } = await open(ROWLESS); await page.evaluate(go("y2")); await blank(page, {}); const hold = await holding(page, b => b.path === "plans/n2");
  await page.locator("#syFinish").click(); await hold.reached; expect((await saved())["layouts/y2"]).toBeTruthy(); await page.evaluate(() => { window.blank = true; });
  hold.release(); await expect(page.locator("#notice")).toHaveText("This plan year was deleted."); let db = await saved(); expect([db["layouts/y2"], db["plans/n2"], db["years/y2"].copy.rows]).toEqual([undefined, undefined, false]);
  await page.evaluate(() => { window.blank = false; }); await page.evaluate(go("y2")); await page.locator("#syFinish").click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  db = await saved(); expect(db["layouts/y2"].sections[0].rows[0].label).toBe("Last year's own wording"); expect(db["years/y2"].copy).toMatchObject({ rows: true, done: true });
});
test("a year deleted after its rows were copied stays deleted", async ({ open }) => {
  const { page, saved, url } = await open(ROWLESS), other = await tab(page, url); await page.evaluate(go("y2")); const hold = await holding(page, b => b.path === "plans/n2"); await page.locator("#syFinish").click(); await hold.reached;
  await other.evaluate(() => deleteYear("y2")); hold.release(); await expect(page.locator("#notice")).toHaveText("This plan year was deleted."); await page.waitForTimeout(300); const db = await saved(); expect(Object.keys(db).filter(k => k === "years/y2" || db[k].yearId === "y2")).toEqual([]);
});

/* ---------- a year really deleted ---------- */
test("a year deleted before a later plan's turn is reported as deleted, with nothing new left", async ({ open }) => {
  for (const [what, prepare] of [
    ["a new plan and a replacement", async page => { await page.evaluate(() => { go({ view: "upload", section: "summaries", clientId: "c1", yearId: "y2" }); openDraft({ sourceFile: "renewal.pdf", plans: ["Bronze PPO", "Gold PPO 1750"].map((planName, i) => Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { id: "draft_" + i, planName, fromPdf: true })) }); }); await page.locator("#p0-match").selectOption("new"); await page.locator("#p1-match").selectOption("n1"); }],
    ["a replacement that adds rows", async page => { await page.evaluate(() => { go({ view: "upload", section: "summaries", clientId: "c1", yearId: "y2" }); openDraft({ sourceFile: "renewal.pdf", plans: [Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { id: "draft_0", planName: "Gold PPO 1750", fromPdf: true })] }); }); await page.locator("#p0-match").selectOption("n1"); await byHand(page); }],
    ["an edit that adds rows", async page => { await page.evaluate(go("y2", "summaries")); await pencil(page, "n1"); await byHand(page); }],
  ]) await test.step(what, async () => {
    const { page, saved, url, close } = await open(FULL), other = await tab(page, url); await prepare(page); const hold = await holding(page, b => /^(layouts|plans)\//.test(b.path)); await page.locator("#saveBtn").click(); await hold.reached;
    await other.evaluate(() => deleteYear("y2")); hold.release(); await expect(page.locator("#notice")).toHaveText("Nothing was saved to Sample Bakery, plan year 2028, because the plan year was deleted.");
    const db = await saved(); expect(Object.keys(db).filter(k => k === "years/y2" || db[k].yearId === "y2")).toEqual([]); await close();
  });
});

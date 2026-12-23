// Starting from last year, the harder cases: real labels, every way of contributing, exports, a renewal PDF, interrupted copies, old records and deleting.
// Claude is off in tests, so `claude()` answers for it with made-up JSON. The app's own code reads the PDF and the answer.
import { test, expect, SEED, EMPTY_YEAR, COPIED_YEAR, STOPPED_YEAR } from "./fixtures.mjs";
import { sheets, claude, pdf, renewal, holding, chat } from "./helpers.mjs";

const go = (yearId, section, more = {}) => `go(${JSON.stringify({ view: section ? "year" : "yearhome", ...(section ? { section } : {}), clientId: "c1", yearId, ...more })})`;
const of = (db, coll, yid) => Object.entries(db).filter(([k, v]) => k.startsWith(coll + "/") && v.yearId === yid).map(([, v]) => v);
const by = (list, name) => list.find(p => p.planName === name);
const cell = (value, page = 1) => ({ value, page, quote: value });
const plan = (id, coverage, planName, planType, benefits, more) => ({ id, clientId: "c1", yearId: "y1", ...(coverage === "medical" ? {} : { coverage }), planName, carrier: "Sample Carrier", planType, sourceFile: "last.pdf", createdAt: 30, columns: [{ id: "inn", name: "In-network" }], benefits, tierCount: 4, rates: {}, enroll: {}, vols: {}, ...more });
const tiers = (EE, ES, EC, FAM) => ({ EE, ES, EC, FAM });
// Last year's figures are odd on purpose, so finding one anywhere but under a box means it leaked.
const OLD = ["611.11", "1222.22", "1099.99", "1833.33", "481.19", "962.38", "866.14", "1443.57", "563.17", "33.37", "66.74", "77.83", "109.19", "13.39", "9.17", "0.1337", "0.4271", "0.0913", "2.3371"];
const leaked = text => OLD.filter(n => String(text).replaceAll(",", "").includes(n));
const FULL = {
  "clients/c1": SEED["clients/c1"], "years/y1": { ...SEED["years/y1"], contrib: { pay: 24, baseline: "s2", acaPct: 9.02, fpl: 15060, wage: 11 } }, ...EMPTY_YEAR,
  "plans/p1": { ...SEED["plans/p1"], rates: tiers(611.11, 1222.22, 1099.99, 1833.33) },
  "plans/p2": { ...SEED["plans/p2"], rates: tiers(481.19, 962.38, 866.14, 1443.57) },
  "mkgroups/g1": SEED["mkgroups/g1"], "plans/o1": { ...SEED["plans/o1"], rates: tiers(563.17, 1126.34, 1013.7, 1689.51) },
  "plans/d1": plan("d1", "dental", "Dental High", "DPPO", { dn_max: { inn: cell("$2,000") } }, { rates: tiers(33.37, 66.74, 77.83, 109.19), enroll: tiers(9, 9, 9, 9) }),
  "plans/d2": plan("d2", "dental", "Dental Low", "DHMO", { dn_max: { inn: cell("$1,000") } }, { rates: tiers(13.39, 26.78, 28.11, 41.53) }),
  "plans/v1": plan("v1", "vision", "Vision", "", { vs_exam: { inn: cell("$10") } }, { rates: tiers(9.17, 17.23, 18.31, 27.41) }),
  "plans/l1": plan("l1", "life", "Basic Life", "", { lf_ben: { inn: cell("1x salary") } }, { rates: { flat: .1337 }, rateUnit: 1000, vols: { flat: 3000000 } }),
  "plans/w1": plan("w1", "std", "Short Disability", "", { st_pct: { inn: cell("60%") } }, { rates: { flat: .4271 }, rateUnit: 10, vols: { flat: 51000 } }),
  "plans/x1": plan("x1", "vlife", "Extra Life", "", { vl_em: { inn: cell("$300,000") } }, { rates: { b30: .0913, b45: .2219 }, vols: { b30: 700000 } }),
  "plans/e1": plan("e1", "eap", "Helpline", "", {}, { rates: { flat: 2.3371 }, vols: { flat: 60 } }),
  "contribs/s1": { id: "s1", yearId: "y1", clientId: "c1", name: "Older idea", slots: {}, createdAt: 5 },
  "contribs/s2": { id: "s2", yearId: "y1", clientId: "c1", name: "In force", createdAt: 6, slots: {
    p1: { method: "split", vals: { split: { self: 80, dep: 50 } }, enroll: { EE: 77 } }, p2: { method: "base", base: "p1", vals: {} },
    d1: { method: "tier", vals: { tier: tiers(100, 75, 60, 50) } }, d2: { method: "flat", vals: { flat: tiers(10, 15, 15, 20) } }, v1: { method: "ee", vals: { ee: tiers(3, 5, 6, 9) } }, w1: { vals: { pct: { all: 50 } } } } },
};

const start = async (page, from = "2027", to = "y2") => {
  await page.evaluate(go(to));
  await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Start from " + from, exact: true }).click();
  await expect(dlg).toHaveCount(0);
};
// Types in a box and leaves it, then waits for that save, so the next one builds on it.
const type = async (page, id, v) => { const saved = page.waitForResponse(r => r.url().endsWith("/api/db") && r.request().method() === "PUT"); await page.locator("#" + id).fill(String(v)); await page.locator("#" + id).press("Tab"); await saved; };
async function enter(page, p, coverage, rates, counts, field = "enroll", planTab = p.planType || "All") {
  await page.evaluate(go("y2", "summaries", { cov: coverage, planTab }));
  for (const [k, v] of Object.entries(rates)) await type(page, `pm-${p.id}-rates-${k}`, v);
  for (const [k, v] of Object.entries(counts)) await type(page, `pm-${p.id}-${field}-${k}`, v);
}
const upload = async (page, file) => { await page.evaluate(go("y2", "summaries")); await page.getByRole("button", { name: "Upload benefit summary" }).click(); await page.locator("#pdfFile").setInputFiles(file); await expect(page.locator("#saveBtn")).toBeVisible(); };
// Phone width. The chat starts closed on a phone only when the page opens at that width.
const phone = async page => { await page.setViewportSize({ width: 390, height: 800 }); await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); };
async function failing(page, problems, when) {
  let on = true;
  await page.route("**/api/db", r => r.request().method() === "PUT" && on && when(r.request().postDataJSON()) ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.continue());
  return () => { on = false; const own = p => /Console error: (Failed to load resource|Copying the plan year failed|Finishing the copy failed)/.test(p); problems.splice(0, problems.length, ...problems.filter(p => !own(p))); };
}
// Stops after `n` plans were copied, closes the window, brings the connection back and leaves the page on the plan year.
async function interrupted(page, problems, n = 1) {
  let plans = 0; const restore = await failing(page, problems, b => b.path.startsWith("plans/") && ++plans > n);
  await page.evaluate(go("y2")); await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog"); await dlg.getByRole("button", { name: "Start from 2027" }).click();
  await expect(dlg.getByRole("alert")).toContainText("Try again to finish"); await dlg.getByRole("button", { name: "Close" }).click(); restore();
}

/* ---------- getting there ---------- */
test("add 2028 in the sidebar with the mouse, then start it from 2027", async ({ open }) => {
  const { page, saved } = await open(SEED), nav = page.locator("#nav");
  await nav.getByRole("button", { name: "Sample Bakery", exact: true }).click();
  await nav.getByRole("button", { name: "Add plan year" }).click();
  await expect(page.getByRole("textbox", { name: "Plan year" })).toHaveValue("2028");
  await nav.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator("#app h1")).toContainText("2028");
  await page.getByRole("button", { name: "Start from 2027" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start from 2027" }).click();
  await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  const db = await saved(), y = Object.values(db).find(d => d.year === "2028");
  expect(of(db, "plans", y.id)).toHaveLength(2);
});

test("a year the chat added offers the same start", async ({ open }) => {
  const { page, saved } = await open(SEED); await claude(page, p => p.includes("TOOL RESULT") ? "2028 is ready." : p.includes("Add 2028 for the bakery") && !p.startsWith("Name this chat") ? { tool: "open_plan_year", input: { client: "Sample Bakery", plan_year: "2028", create: true } } : "A short name");
  if (!await page.getByLabel("Message to Claude").isVisible()) await page.getByRole("button", { name: "Ask Claude" }).click();
  await page.getByLabel("Message to Claude").fill("Add 2028 for the bakery"); await page.keyboard.press("Enter");
  await expect(page.locator("#chatPanel")).toContainText("2028 is ready."); await page.getByRole("button", { name: "Start from 2027" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start from 2027" }).click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  expect(Object.values(await saved()).filter(p => p.from && p.from.year === "2027")).toHaveLength(2);
});

test("add 2028 and start it from 2027 with the keyboard alone", async ({ open }) => {
  const { page, saved } = await open(SEED), focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.dataset.act || "");
  const tabTo = async want => { for (let i = 0; i < 80; i++) { if (await focused() === want) return; await page.keyboard.press("Tab"); } throw new Error("Tab never reached " + want); };
  await page.locator("#nav").getByRole("button", { name: "Sample Bakery", exact: true }).press("Enter");
  await expect(page.locator("#app h1")).toHaveText("Sample Bakery");
  await tabTo("nav-add-year"); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  await expect(page.locator("#app h1")).toContainText("2028");
  await tabTo("syOffer"); await page.keyboard.press("Enter");
  await expect(page.locator("#syTitle")).toBeFocused();
  await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await page.keyboard.press("Space");   // unticks the second plan
  await tabTo("syGo"); await page.keyboard.press("Enter");
  await expect(page.locator("#syNote")).toBeFocused();
  const db = await saved(), y = Object.values(db).find(d => d.year === "2028");
  expect(of(db, "plans", y.id).map(p => p.planName)).toEqual(["Gold PPO 1500"]);
});

/* ---------- which year ---------- */
const years = list => Object.fromEntries(list.flatMap(([label, plans], i) => [[`years/k${i}`, { id: "k" + i, clientId: "c1", year: label, createdAt: 100 - i }], ...(plans ? [[`plans/k${i}p`, { ...SEED["plans/p1"], id: `k${i}p`, yearId: "k" + i }]] : [])]));
const long = "2027".padEnd(40, "W"), tag = `<i>2027</i>"'&`;
// [name, the years (label, has plans), the empty year, the years offered with the first one chosen]
for (const [name, list, into, offered] of [
  ["2026-2027 into 2027-2028", [["2026-2027", 1], ["2027-2028"]], 1, ["2026-2027"]],
  ["7/1/26 - 6/30/27 into 7/1/27 - 6/30/28", [["7/1/26 - 6/30/27", 1], ["7/1/27 - 6/30/28"]], 1, ["7/1/26 - 6/30/27"]],
  ["a label of 40 letters", [[long, 1], ["2028"]], 1, [long]],
  ["a label of 40 characters in words", [["Plan year July 2027 to June 2028 renewal", 1], ["2028"]], 1, ["Plan year July 2027 to June 2028 renewal"]],
  ["a label with HTML", [[tag, 1], ["2028"]], 1, [tag]],
  ["two earlier years, latest first", [["2026", 1], ["2027", 1], ["2028"]], 2, ["2027", "2026"]],
  ["a middle year with no plans is skipped", [["2026", 1], ["2027"], ["2028"]], 2, ["2026"]],
  ["a later year is never offered", [["2027", 1], ["2028"], ["2029", 1]], 1, ["2027"]],
  ["only a later year", [["2027"], ["2028", 1]], 0, []],
]) test(`the year offered: ${name}`, async ({ open }) => {
  const { page, saved } = await open({ "clients/c1": SEED["clients/c1"], ...years(list) });
  await phone(page);
  await page.evaluate(go("k" + into));
  await expect(page.locator("#app h1")).toContainText(list[into][0]);
  if (!offered.length) { await expect(page.locator(".toolcard").first()).toBeVisible(); await expect(page.locator("#syOffer")).toHaveCount(0); return; }
  await expect(page.locator("#syOffer")).toHaveText("Start from " + offered[0]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog");
  if (offered.length > 1) { expect(await dlg.getByLabel("Copy from").locator("option").allTextContents()).toEqual(offered); await expect(dlg.getByLabel("Copy from").locator("option:checked")).toHaveText(offered[0]); }
  else await expect(dlg).toContainText(`Copying from ${offered[0]} into ${list[into][0]}.`);
  expect(await dlg.evaluate(d => d.scrollWidth - d.clientWidth), "The window should not scroll sideways").toBeLessThanOrEqual(1);
  await dlg.getByRole("button", { name: "Start from " + offered[0], exact: true }).click();
  await expect(page.locator("#syNote")).toContainText("Copied from " + offered[0]);
  const [p] = of(await saved(), "plans", "k" + into);
  expect(p.from.year).toBe(offered[0]);
  await page.evaluate(go("k" + into, "summaries"));
  await expect(page.locator(`#pm-${p.id}-was-EE`)).toHaveText(offered[0] + ": $600.00");
  await expect(page.locator("[data-planhead]")).toContainText(`Copied from ${offered[0]}, not checked yet`);
  if (offered[0] !== long) expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("labels with no year in them go by the order they were added", async ({ open }) => {
  const { page } = await open({ "clients/c1": SEED["clients/c1"], ...years([["Current", 1], ["Renewal"]]), "years/k0": { id: "k0", clientId: "c1", year: "Current", createdAt: 1 }, "years/k1": { id: "k1", clientId: "c1", year: "Renewal", createdAt: 2 } });
  await page.evaluate(go("k1"));
  await expect(page.locator("#syOffer")).toHaveText("Start from Current");
});

test("changing the year in the window brings up that year's plans and contributions", async ({ open }) => {
  const { page, saved } = await open({ ...FULL, "years/y0": { id: "y0", clientId: "c1", year: "2026", createdAt: 0 }, "plans/z1": { ...SEED["plans/p1"], id: "z1", yearId: "y0", planName: "Ancient PPO" }, "contribs/z2": { ...SEED["contribs/s1"], id: "z2", yearId: "y0", name: "Ancient split", slots: { z1: SEED["contribs/s1"].slots.p1 } } });
  await page.evaluate(go("y2")); await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByLabel("Contributions from").locator("option:checked")).toHaveText("In force");   // the one others are compared against
  await dlg.getByLabel("Basic Life").uncheck();
  await dlg.getByLabel("Copy from").selectOption({ label: "2026" });
  await expect(dlg.getByRole("checkbox")).toHaveCount(1);
  await expect(dlg.getByLabel("Contributions from").locator("option")).toHaveText(["Ancient split", "Don't copy contributions"]);
  await dlg.getByLabel("Copy from").selectOption({ label: "2027" });
  await expect(dlg.getByLabel("Basic Life")).toBeChecked();
  await dlg.getByLabel("Copy from").selectOption({ label: "2026" });
  await dlg.getByLabel("Contributions from").selectOption({ label: "Don't copy contributions" });
  await dlg.getByRole("button", { name: "Start from 2026" }).click();
  await expect(page.locator("#syNote")).toContainText("Copied from 2026");
  const db = await saved();
  expect(of(db, "plans", "y2").map(p => p.planName)).toEqual(["Ancient PPO"]);
  expect(of(db, "contribs", "y2")).toEqual([]);
});

test("the offer stays away when there is nothing to copy or no right to", async ({ open }) => {
  for (const [why, seed, before] of [
    ["the year has a proposed plan", { ...SEED, ...EMPTY_YEAR, "plans/q": { ...SEED["plans/o1"], id: "q", yearId: "y2" } }],
    ["the year has a scenario", { ...SEED, ...EMPTY_YEAR, "contribs/q": { ...SEED["contribs/s1"], id: "q", yearId: "y2" } }],
    ["another client has the plans", { ...SEED, "clients/c9": { id: "c9", name: "Other", createdAt: 9 }, "years/y2": { id: "y2", clientId: "c9", year: "2028", createdAt: 20 } }],
    ["the person can only read", { ...SEED, ...EMPTY_YEAR }, "read only"],
    ["there is no database", { ...SEED, ...EMPTY_YEAR }, `db = null`],
  ]) await test.step(why, async () => {
    const { page, close } = await open(seed);
    if (before === "read only") { await page.route("**/dev/runtime.js", async r => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()).replace("canEdit:async () => true", "canEdit:async () => false") }); }); await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); expect(await page.evaluate(async () => (await window.claude.use("user")).canEdit())).toBe(false); }
    else if (before) { await expect(page.locator("#nav")).not.toContainText("Loading your chats"); await page.evaluate(before); }   // the chat list connects to the database a moment after the rest
    await page.evaluate(go("y2")); await expect(page.locator(".toolcard").first()).toBeVisible(); await page.waitForTimeout(150);
    await expect(page.locator("#syOffer")).toHaveCount(0); await close();
  });
});

/* ---------- the money ---------- */
test("every way of contributing comes across and works on this year's rates", async ({ open }) => {
  const { page, saved } = await open(FULL), before = await saved();
  await start(page);
  let db = await saved(); const plans = of(db, "plans", "y2"), P = n => by(plans, n);
  expect(plans).toHaveLength(9);
  for (const p of plans) expect([p.rates, p.enroll, p.vols], p.planName).toEqual([{}, {}, {}]);
  // Nothing is typed yet, so every total is zero.
  await page.evaluate(go("y2", "contributions"));
  await expect(page.locator('[data-out^="cmp-p-"]')).toHaveText("$0");
  await expect(page.locator("#ct-pay")).toHaveValue("24");
  await expect(page.locator("#ct-acaPct")).not.toHaveValue("9.02");
  await expect(page.locator("#ct-wage")).toHaveValue("");
  expect(leaked(await page.locator("#app").innerHTML())).toEqual([]);

  await enter(page, P("Gold PPO 1500"), "medical", tiers(650, 1300, 1170, 1950), tiers(10, 3, 2, 4));
  await enter(page, P("Silver PPO 3000"), "medical", tiers(500, 1000, 900, 1500), tiers(5, 1, 1, 2));
  await enter(page, P("Dental High"), "dental", tiers(30, 60, 70, 100), tiers(8, 2, 1, 3));
  await enter(page, P("Dental Low"), "dental", tiers(12, 24, 26, 40), tiers(4, 1, 0, 2));
  await enter(page, P("Vision"), "vision", tiers(8, 15, 16, 24), tiers(10, 2, 2, 5));
  await enter(page, P("Basic Life"), "life", { flat: .15 }, { flat: 2000000 }, "vols");
  await enter(page, P("Short Disability"), "std", { flat: .42 }, { flat: 40000 }, "vols");
  await enter(page, P("Extra Life"), "vlife", { b30: .08 }, { b30: 500000 }, "vols");
  await enter(page, P("Helpline"), "eap", { flat: 2.15 }, { flat: 37 }, "vols");

  await page.evaluate(go("y2", "contributions", { cov: "medical" }));
  const row = async (name, k) => (await Promise.all(["er", "ee"].map(x => page.locator(`[data-out="${P(name).id}-${k}${x}"]`).textContent())));
  const foot = async name => (await Promise.all([0, 1, 2].map(i => page.locator(`[data-out="${P(name).id}-f${i}"]`).textContent()))).map(t => t.split(" ")[0]);
  // Percent of employee and dependent cost: 80% of 650, then half of what dependents add.
  expect([await row("Gold PPO 1500", "EE"), await row("Gold PPO 1500", "ES"), await row("Gold PPO 1500", "EC"), await row("Gold PPO 1500", "FAM")]).toEqual([["$520.00", "$130.00"], ["$845.00", "$455.00"], ["$780.00", "$390.00"], ["$1,170.00", "$780.00"]]);
  await expect(page.locator(`[data-out="${P("Gold PPO 1500").id}-EEpp"]`)).toHaveText("$65.00");   // 24 paychecks
  expect(await foot("Gold PPO 1500")).toEqual(["$20,540.00", "$13,975.00", "$6,565.00"]);
  // The same dollars as Gold, but never more than the plan costs.
  expect([await row("Silver PPO 3000", "EE"), await row("Silver PPO 3000", "FAM")]).toEqual([["$500.00", "$0.00"], ["$1,170.00", "$330.00"]]);
  expect(await foot("Silver PPO 3000")).toEqual(["$7,400.00", "$6,465.00", "$935.00"]);
  await page.locator("#covtab-dental").click();
  expect(await foot("Dental High")).toEqual(["$730.00", "$522.00", "$208.00"]);   // percent of each tier
  expect(await foot("Dental Low")).toEqual(["$152.00", "$95.00", "$57.00"]);      // flat dollars
  await page.locator("#covtab-vision").click();
  expect(await foot("Vision")).toEqual(["$262.00", "$165.00", "$97.00"]);         // employee pays a set amount
  await page.locator("#covtab-std").click();
  expect(await foot("Short Disability")).toEqual(["$1,680.00", "$840.00", "$840.00"]);
  const sum = k => page.locator(`[data-out^="cmp-${k}-"]`).first();
  await expect(sum("p")).toHaveText("$374,203"); await expect(sum("er")).toHaveText("$269,299"); await expect(sum("ee")).toHaveText("$104,904");

  // Both exports hold this year's figures and none of last year's.
  const ct = await sheets(page, page.getByRole("button", { name: "Export to Excel" }));
  expect(ct.Comparison.slice(1, 4).map(r => Math.round(r[1] * 100) / 100)).toEqual([374202.6, 269298.6, 104904]);
  expect(leaked(JSON.stringify(ct))).toEqual([]);
  await page.evaluate(go("y2", "summaries"));
  const pm = await sheets(page, page.getByRole("button", { name: "Export to Excel" }));
  expect(pm["Medical PPO"].find(r => r[0] === "Annual premium").filter(Number.isFinite)).toEqual([246480, 88800, 335280]);
  expect(leaked(JSON.stringify(pm))).toEqual([]);
  db = await saved(); for (const k in before) if (k !== "years/y2") expect(db[k], k).toEqual(before[k]);
});

test("a scenario priced on a proposed plan follows that plan when it comes forward", async ({ open }) => {
  const seed = { ...FULL, "contribs/s2": { ...FULL["contribs/s2"], slots: { p1: { method: "tier", vals: { tier: tiers(90, 70, 70, 60) }, as: "o1" }, p2: { method: "base", base: "p1", vals: {} } } } };
  const { page, saved } = await open(seed);
  await page.evaluate(go("y2")); await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog");
  for (const box of await dlg.getByRole("checkbox").all()) await box.uncheck();
  await dlg.getByLabel(/Gold PPO 2000/).check(); await dlg.getByLabel(/Silver PPO 3000/).check();
  await dlg.getByRole("button", { name: "Start from 2027" }).click(); await expect(dlg).toHaveCount(0);
  const plans = of(await saved(), "plans", "y2"), gold = by(plans, "Gold PPO 2000"), silver = by(plans, "Silver PPO 3000");
  await enter(page, gold, "medical", tiers(700, 1400, 1300, 2000), tiers(6, 2, 1, 3)); await enter(page, silver, "medical", tiers(400, 1100, 1000, 1500), tiers(1, 1, 1, 1));
  await page.evaluate(go("y2", "contributions", { cov: "medical" }));
  const er = async p => Promise.all(["EE", "ES", "EC", "FAM"].map(k => page.locator(`[data-out="${p.id}-${k}er"]`).textContent()));
  expect(await er(gold)).toEqual(["$630.00", "$980.00", "$910.00", "$1,200.00"]);
  expect(await er(silver)).toEqual(["$400.00", "$980.00", "$910.00", "$1,200.00"]);
  await expect(page.locator('[data-out^="cmp-er-"]')).toHaveText("$164,880");   // (3,780 + 1,960 + 910 + 3,600 + 3,490) x 12
  await expect(page.locator(".pm-warn")).toHaveCount(0);
});

test("a plan whose base plan stayed behind says its share isn't set", async ({ open }) => {
  const { page, saved } = await open(FULL);
  await page.evaluate(go("y2")); await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog"); await dlg.getByLabel(/Gold PPO 1500/).uncheck();
  await dlg.getByRole("button", { name: "Start from 2027" }).click(); await expect(dlg).toHaveCount(0);
  const silver = by(of(await saved(), "plans", "y2"), "Silver PPO 3000");
  await enter(page, silver, "medical", { EE: 500 }, { EE: 5 });
  await page.evaluate(go("y2", "contributions", { cov: "medical" }));
  await expect(page.locator('[data-out="gaps"]')).toContainText("Employer share not set: Silver PPO 3000.");
});

test("last year's rates show only under the boxes, for every kind of pricing", async ({ open }) => {
  const { page, saved } = await open(FULL);
  await start(page);
  const plans = of(await saved(), "plans", "y2"), was = {};
  for (const [name, cov] of [["Gold PPO 1500", "medical"], ["Dental High", "dental"], ["Dental Low", "dental"], ["Vision", "vision"], ["Basic Life", "life"], ["Short Disability", "std"], ["Extra Life", "vlife"], ["Helpline", "eap"]]) {
    const p = by(plans, name); await page.evaluate(go("y2", "summaries", { cov, planTab: p.planType || "All" }));
    await expect(page.locator(`#pm-${p.id}-monthly`)).toHaveText("$0.00");
    was[name] = await page.locator(`[id^="pm-${p.id}-was-"]`).allTextContents();
    expect(leaked(await page.evaluate(() => { const c = document.querySelector("#app").cloneNode(true); c.querySelectorAll('small[id*="-was-"]').forEach(x => x.remove()); return c.innerHTML; })), name).toEqual([]);
  }
  expect(was["Gold PPO 1500"]).toEqual(["2027: $611.11", "2027: $1,222.22", "2027: $1,099.99", "2027: $1,833.33"]);
  expect([was["Dental Low"][0], was["Vision"][0], was["Basic Life"], was["Short Disability"], was["Extra Life"]]).toEqual(["2027: $13.39", "2027: $9.17", ["2027: $0.1337"], ["2027: $0.4271"], ["2027: $0.0913", "2027: $0.2219"]]);
  expect(was["Helpline"]).toHaveLength(1);
  const std = by(plans, "Short Disability"); await page.evaluate(go("y2", "summaries", { cov: "std" }));
  await page.locator(`#pm-${std.id}-rateUnit`).selectOption("100");
  await expect(page.locator(`#pm-${std.id}-was-flat`)).toHaveText("2027: $0.4271 per $10 of weekly benefit");
  const x = await sheets(page, page.getByRole("button", { name: "Export to Excel" }));
  expect(leaked(JSON.stringify(x))).toEqual([]);
});

test("benchmarking, guides and what Claude is told leave last year's rates out", async ({ open }) => {
  const { page, saved } = await open({ ...FULL, "years/y2": { ...EMPTY_YEAR["years/y2"], year: "2028" } });
  await start(page);
  await page.evaluate(go("y2", "benchmark"));
  await expect(page.locator("#app")).toContainText("Gold PPO 1500");
  expect(leaked(await page.locator("#app").innerHTML())).toEqual([]);
  const asked = await claude(page, p => p.includes('Return only JSON: {"pages"') ? { pages: [...p.matchAll(/- id "([^"]+)"/g)].map(m => ({ id: m[1], title: "Page " + m[1], blocks: [{ type: "text", title: "", text: "Made-up words." }] })) } : "Those plans are copied and not checked.");
  await page.evaluate(go("y2", "guides"));
  await page.getByRole("button", { name: "New guide" }).first().click();
  await expect(page.locator("#syGuide")).toContainText("aren't checked yet. They were copied from 2027");
  await page.locator('[data-oecov="medical"]').uncheck();
  await expect(page.locator("#syGuide")).toContainText("7 of these plans");
  await page.locator('[data-oecov="medical"]').check();
  await page.getByRole("button", { name: /^(Make|Create|Write)/ }).click();
  await expect.poll(async () => of(await saved(), "oedocs", "y2").length).toBe(1);
  expect(leaked(JSON.stringify(of(await saved(), "oedocs", "y2")))).toEqual([]);
  await page.evaluate(go("y2"));
  if (!await page.getByLabel("Message to Claude").isVisible()) await page.getByRole("button", { name: "Ask Claude" }).click();
  await page.getByLabel("Message to Claude").fill("What is the Gold deductible?"); await page.keyboard.press("Enter");
  await expect(page.locator("#chatPanel")).toContainText("copied and not checked");
  expect(asked.some(a => a.includes("not_checked_yet") && a.includes("Copied from 2027, not checked yet"))).toBe(true);
  expect(leaked(asked.join("\n"))).toEqual([]);
});

/* ---------- a renewal PDF ---------- */
const TWO = [{ coverage: "medical", planName: "Gold PPO 1750", planType: "PPO", benefits: { ded_ind: { inn: { value: "$1,750", page: 1, quote: "$1,750" } } } }, { coverage: "medical", planName: "Platinum PPO", planType: "PPO", benefits: { ded_ind: { inn: { value: "$250", page: 1, quote: "$250" } } } }];
const TYPED = { ...SEED, ...COPIED_YEAR, "plans/n1": { ...COPIED_YEAR["plans/n1"], rates: { EE: 650 }, enroll: { EE: 9 } }, "contribs/n3": { ...COPIED_YEAR["contribs/n3"], slots: { n1: { method: "split", vals: { split: { self: 80, dep: 50 } } }, n2: { method: "base", base: "n1", vals: {} } } } };

test("a renewal PDF is read, matched, saved after a failure, and leaves the money alone", async ({ open }) => {
  const { page, saved, problems, url } = await open(TYPED);
  await claude(page, renewal(TWO)); await upload(page, pdf("renewal"));
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p1-match").selectOption("new");
  await expect(page.locator("#p0-match-note")).toHaveText("Keeps the contributions, rates and enrollment already in 2028. Name, carrier and benefits come from this PDF. Anything not found in it is left blank.");
  const restore = await failing(page, problems, b => b.path.startsWith("plans/") && b.path !== "plans/n1");
  await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveText("Try saving again");
  restore(); await page.locator("#saveBtn").dblclick();
  await expect(page.locator("table.cmp.net")).toContainText("Platinum PPO");
  const db = await saved(), plans = of(db, "plans", "y2"), gold = db["plans/n1"];
  expect(plans.map(p => p.planName).sort()).toEqual(["Gold PPO 1750", "Platinum PPO", "Silver PPO 3000"]);
  expect([gold.rates, gold.enroll, gold.from.checked, gold.from.replaced, gold.sourceFile]).toEqual([{ EE: 650 }, { EE: 9 }, true, true, "renewal.pdf"]);
  expect(JSON.stringify(gold.benefits)).not.toContain('"year"');
  expect(by(plans, "Platinum PPO").from).toBeUndefined();
  expect(db["plans/n2"].from.checked).toBe(false);
  expect(db["contribs/n3"]).toEqual(TYPED["contribs/n3"]);
  expect((await fetch(`${url}/_blob/${gold.pdfAssetId}`)).headers.get("content-type")).toBe("application/pdf");
  await expect(page.locator("#syLeft")).toHaveText("1 plan left to check: Medical PPO (1).");
  await expect(page.locator("#pm-n1-was-EE")).toHaveText("2027: $600.00");
  await expect(page.locator("#pm-n1-monthly")).toHaveText("$5,850.00");   // 9 x 650
});

test("changing the coverage after a save stopped halfway doesn't lose the rates already typed", async ({ open }) => {
  const { page, saved, problems } = await open(TYPED); await claude(page, renewal(TWO)); await upload(page, pdf("renewal"));
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p1-match").selectOption("new");
  const restore = await failing(page, problems, b => b.path.startsWith("plans/") && b.path !== "plans/n1");
  await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveText("Try saving again"); restore();
  // n1 is replaced by now. Its coverage may be locked, or changing it may leave n1 alone, but the typed figures must survive.
  if (await page.locator("#p0-coverage").isEnabled()) await page.locator("#p0-coverage").selectOption("dental");
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  const n1 = (await saved())["plans/n1"]; expect([n1.coverage, n1.rates, n1.enroll]).toEqual([undefined, { EE: 650 }, { EE: 9 }]);
});

test("rates a colleague types on the grid for the very plan being replaced are kept, and don't ask again", async ({ open }) => {
  const { page, saved, url } = await open(TYPED), other = await page.context().newPage(); await other.goto(url); await other.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
  await claude(page, renewal([TWO[0]])); await upload(page, pdf("ppo")); await page.locator("#p0-match").selectOption("n1");
  await other.evaluate(go("y2", "summaries", { planTab: "PPO" })); await type(other, "pm-n1-rates-ES", 1310); await type(other, "pm-n1-enroll-FAM", 6); await other.locator("#pm-n1-tierCount").selectOption("3"); await expect.poll(async () => (await saved())["plans/n1"].tierCount).toBe(3);
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  const n1 = (await saved())["plans/n1"]; expect([n1.planName, n1.rates, n1.enroll, n1.tierCount]).toEqual(["Gold PPO 1750", { EE: 650, ES: 1310 }, { EE: 9, FAM: 6 }, 3]);
});

test("a second renewal PDF can take the other plan, and says which was already checked", async ({ open }) => {
  const { page, saved } = await open(TYPED); let now = [TWO[0]];
  await claude(page, p => renewal(now)(p)); await upload(page, pdf("ppo"));
  await page.getByRole("button", { name: /^Use Gold PPO 1500/ }).click(); await page.locator("#saveBtn").click();
  await expect(page.locator("table.cmp.net")).toContainText("Gold PPO 1750");
  now = [{ ...TWO[1], planName: "Silver PPO 3500" }]; await upload(page, pdf("second"));
  await expect(page.locator("#p0-match option")).toHaveText(["Choose one", "Replacement for Gold PPO 1750, already checked", "Replacement for Silver PPO 3000", "A new plan"]);
  await expect(page.locator("#p0-match-hint")).toHaveText("Likely match: Silver PPO 3000");
  await page.locator("#p0-match").selectOption("n2"); await page.locator("#saveBtn").click();
  await expect(page.locator("table.cmp.net")).toContainText("Silver PPO 3500");
  await expect(page.locator("#syLeft")).toHaveCount(0);
  expect(of(await saved(), "plans", "y2").map(p => [p.id, p.planName, p.sourceFile]).sort()).toEqual([["n1", "Gold PPO 1750", "ppo.pdf"], ["n2", "Silver PPO 3500", "second.pdf"]]);
});

test("changing the coverage on the review screen drops the match and asks again only when it has to", async ({ open }) => {
  const seed = { ...TYPED, "plans/n4": { ...plan("n4", "dental", "Dental High", "DPPO", {}), yearId: "y2", from: { yearId: "y1", year: "2027", planId: "d1", coverage: "dental", rates: { EE: 33 }, tierCount: 4, checked: false } } };
  const { page, saved } = await open(seed); await claude(page, renewal([{ ...TWO[0], planName: "High Plan" }, TWO[1]])); await upload(page, pdf("mixed"));
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p0-coverage").selectOption("dental");
  await expect(page.locator("#p0-match")).toHaveValue("");
  await expect(page.locator("#p0-match option")).toHaveText(["Choose one", "Replacement for Dental High", "A new plan"]);
  await expect(page.locator('#p1-match option[value="n1"]')).toBeEnabled();
  await page.locator("#p0-coverage").selectOption("vision"); await expect(page.locator("#p0-match")).toHaveCount(0);
  await page.locator("#p0-coverage").selectOption("dental"); await page.locator("#p0-match").selectOption("n4"); await page.locator("#p1-match").selectOption("n1");
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  const db = await saved();
  expect([db["plans/n4"].planName, db["plans/n4"].coverage, db["plans/n1"].planName, db["plans/n1"].rates.EE]).toEqual(["High Plan", "dental", "Platinum PPO", 650]);
  expect(of(db, "plans", "y2")).toHaveLength(3);
});

test("leaving the review warns, and nothing is replaced when the person leaves", async ({ open }) => {
  const { page, saved } = await open(TYPED), before = await saved(); await claude(page, renewal(TWO)); await upload(page, pdf("renewal"));
  await page.locator("#p0-match").selectOption("n1");
  const leave = page.locator("#nav").locator('[data-act="open-year"][data-id="y2"]');
  await leave.click(); await expect(page.locator("#notice")).toContainText("isn't saved yet"); await expect(page.locator("#p0-match")).toHaveValue("n1");
  await leave.click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  expect(of(await saved(), "plans", "y2")).toEqual(of(before, "plans", "y2"));
  await upload(page, pdf("renewal")); await expect(page.locator("#p0-match")).toHaveValue("");
});

test("a proposed plan's PDF and a plan typed by hand are never asked what they replace", async ({ open }) => {
  const { page } = await open({ ...TYPED, "mkgroups/g2": { ...SEED["mkgroups/g1"], id: "g2", yearId: "y2" } }); await claude(page, renewal([TWO[0]]));
  await page.evaluate(`go({view:"upload", section:"marketing", clientId:"c1", yearId:"y2", mkGroup:"g2"})`);
  await page.locator("#pdfFile").setInputFiles(pdf("quote")); await expect(page.locator("#saveBtn")).toBeVisible(); await expect(page.locator("#p0-match")).toHaveCount(0);
  await page.evaluate(go("y2", "summaries", { draft: null })); await page.evaluate(`document.querySelector("#app").insertAdjacentHTML("beforeend", '<button data-act="manual" id="byHand">x</button>')`);
  await page.locator("#byHand").click(); await expect(page.locator("#saveBtn")).toBeVisible(); await expect(page.locator("#p0-match")).toHaveCount(0);
});

test("a renewal read in the chat is matched on the review screen, or says the copied plans are still there", async ({ open }) => {
  for (const [where, view] of [["review", go("y2")], ["saved", `go({view:"tools", tool:"contracts", clientId:"c1", yearId:"y2", draft:null})`]]) await test.step(where, async () => {
    const { page, saved, close } = await open(TYPED), read = renewal([TWO[0]]), asked = await claude(page, p => p.includes("Return only JSON in this shape") ? read(p) : p.includes("TOOL RESULT") ? "Done with the renewal." : /"file_id":"([^"]+)"/.test(p) ? { tool: "extract_benefit_summary", input: { file_id: p.match(/"file_id":"([^"]+)"/)[1] } } : "A short name");
    await page.evaluate(view);
    if (!await page.getByLabel("Message to Claude").isVisible()) await page.getByRole("button", { name: "Ask Claude" }).click();
    await page.locator('#chatPanel input[type="file"]').setInputFiles(pdf("renewal")); await page.getByLabel("Message to Claude").fill("Read this renewal"); await page.keyboard.press("Enter");
    await expect(page.locator("#chatPanel")).toContainText("Done with the renewal.");
    if (where === "review") { await expect(page.locator("#p0-match")).toHaveValue(""); expect(of(await saved(), "plans", "y2")).toHaveLength(2); }
    else { await expect(page.locator("#chatPanel")).toContainText("2 plans copied from 2027 are still here and may be the same as the ones just added: Gold PPO 1500, Silver PPO 3000."); expect(asked.join("")).toContain("copied_plans_still_here"); expect(of(await saved(), "plans", "y2")).toHaveLength(3); }
    await close();
  });
});

test("undoing a chat change keeps the benefits someone corrected since, and asks for the copied plan to be checked again", async ({ open }) => {
  const { page, saved } = await open(TYPED), use = await chat(page); await page.evaluate(go("y2", "summaries", { planTab: "PPO" }));
  expect(await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] })).toContain('"changed":1');
  await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator("#p0-ded_ind-inn").fill("$1,750"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  await page.locator("#chatPanel").getByRole("button", { name: "Undo" }).click(); await expect.poll(async () => (await saved())["plans/n1"].benefits.pcp.inn.value).toBe("$25 copay");
  const n1 = (await saved())["plans/n1"]; expect([n1.from.checked, n1.benefits.ded_ind.inn.value]).toEqual([false, "$1,750"]);   // nobody has checked the doctor visit now showing
});

/* ---------- interrupted copies ---------- */
test("finishing a copy keeps a plan someone has edited since", async ({ open }) => {
  const { page, saved, problems } = await open(FULL); await interrupted(page, problems, 2);
  const [first] = of(await saved(), "plans", "y2").filter(p => p.planName === "Gold PPO 1500");
  await page.evaluate(go("y2", "summaries", { cov: "medical" })); await type(page, `pm-${first.id}-rates-EE`, 655);
  await page.locator(`[data-act="edit-plan"][data-id="${first.id}"]`).click(); await page.locator("#p0-planName").fill("Gold renamed"); await page.locator("#saveBtn").click();
  await expect(page.locator("table.cmp.net")).toContainText("Gold renamed");
  await page.evaluate(go("y2")); await expect(page.locator("#syNote")).toContainText("2 of 9 plans were copied."); await page.locator("#syFinish").click();
  await expect(page.locator("#syNote")).toContainText("8 plans left to check");
  const db = await saved(), plans = of(db, "plans", "y2"), gold = plans.find(p => p.id === first.id);
  expect(plans).toHaveLength(9); expect([gold.planName, gold.rates.EE, gold.from.checked]).toEqual(["Gold renamed", 655, true]);
  expect(Object.keys(of(db, "contribs", "y2")[0].slots)).toHaveLength(6);
});

test("finishing after last year was deleted keeps what is there and says what is missing", async ({ open }) => {
  const { page, saved, problems } = await open(FULL); await interrupted(page, problems, 2);
  await page.evaluate(() => deleteYear("y1")); await page.evaluate(go("y2"));
  await page.locator("#syFinish").click();
  await expect(page.locator("#notice")).toContainText("7 plans are no longer in 2027, so they were left out.");
  await expect(page.locator("#notice")).toContainText("The contributions are no longer in 2027, so they were left out.");
  await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  const db = await saved(); expect(of(db, "plans", "y2")).toHaveLength(2); expect(db["years/y2"].copy.done).toBe(true); expect(of(db, "layouts", "y2").length).toBeGreaterThan(0);
  await page.evaluate(go("y2", "summaries", { cov: "medical" })); await expect(page.locator('small[id$="-was-EE"]').first()).toHaveText("2027: $611.11");
});

test("a plan copied before the copy stopped and then removed by someone isn't doubled or lost track of", async ({ open }) => {
  const { page, saved, problems } = await open(FULL); await interrupted(page, problems, 2);
  const gone = by(of(await saved(), "plans", "y2"), "Gold PPO 1500").id;
  await page.evaluate(id => db.doc("plans/" + id).delete(), gone); await page.evaluate(go("y2"));
  await expect(page.locator("#syNote")).toContainText("1 of 9 plans were copied."); await page.locator("#syFinish").click();
  await expect(page.locator("#syFinish")).toHaveCount(0); await expect(page.locator("#syNote")).toContainText("left to check");
  const plans = of(await saved(), "plans", "y2"), names = plans.map(p => p.planName); expect(new Set(names).size).toBe(names.length); expect(names).toHaveLength(9);
});

test("a copy that stops at the rows, the contributions or the very end is finished later", async ({ open }) => {
  for (const [stop, at, said = "All 9 plans were copied, but not everything else."] of [["the rows", b => b.path.startsWith("layouts/y2_"), "0 of 9 plans were copied."], ["contribs/", b => b.path.startsWith("contribs/")], ["the end", b => b.path === "years/y2" && b.value.copy && b.value.copy.done]]) await test.step(stop, async () => {
    const { page, saved, problems, close } = await open(FULL), restore = await failing(page, problems, at);
    await page.evaluate(go("y2")); await page.locator("#syOffer").click();
    const dlg = page.getByRole("dialog"); await dlg.getByRole("button", { name: "Start from 2027" }).click();
    await expect(dlg.getByRole("alert")).toContainText(said);
    restore(); await dlg.getByRole("button", { name: "Try again" }).dblclick(); await expect(dlg).toHaveCount(0);
    const db = await saved(); expect([of(db, "plans", "y2").length, of(db, "contribs", "y2").length, db["years/y2"].copy.done, db["years/y2"].contrib.pay]).toEqual([9, 1, true, 24]); await close();
  });
});

test("nothing closes the window while it is copying, and a refusal says so in plain words", async ({ open }) => {
  const { page, saved, problems } = await open(FULL); let release; const held = new Promise(r => { release = r; }), hold = async r => { if (r.request().method() === "PUT") await held; await r.continue(); };
  await page.route("**/api/db", hold); await page.evaluate(go("y2")); await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog"); await dlg.getByRole("button", { name: "Start from 2027" }).click();
  await expect(dlg.getByRole("button", { name: "Copying…" })).toBeDisabled(); await expect(dlg.getByRole("button", { name: "Cancel" })).toBeDisabled(); await expect(dlg.getByRole("checkbox").first()).toBeDisabled();
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await page.mouse.click(5, 5); await expect(dlg).toBeVisible();
  release(); await expect(dlg).toHaveCount(0); expect(of(await saved(), "plans", "y2")).toHaveLength(9);
  await page.unroute("**/api/db", hold);
  const second = await open(FULL); await second.page.route("**/api/db", r => r.request().method() === "PUT" ? r.fulfill({ status: 403, json: { message: "Permission denied" } }) : r.continue());
  await second.page.evaluate(go("y2")); await second.page.locator("#syOffer").click(); await second.page.getByRole("dialog").getByRole("button", { name: "Start from 2027" }).click();
  await expect(second.page.getByRole("alert").first()).toHaveText("Nothing was copied. You need edit access to this workspace.");
  second.problems.splice(0); problems.splice(0);
});

test("two people starting the same year at once make one set of records", async ({ open }) => {
  const { page, saved, url } = await open(FULL), other = await page.context().newPage(); await other.goto(url); await other.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
  for (const p of [page, other]) { await p.evaluate(go("y2")); await p.locator("#syOffer").click(); }
  await Promise.all([page, other].map(p => p.getByRole("dialog").getByRole("button", { name: "Start from 2027" }).click()));
  await expect.poll(async () => { const db = await saved(); return [of(db, "plans", "y2").length, of(db, "contribs", "y2").length, !!db["years/y2"].copy.done]; }).toEqual([9, 1, true]);
  await page.waitForTimeout(500); const db = await saved(); expect([of(db, "plans", "y2").length, of(db, "contribs", "y2").length]).toEqual([9, 1]);
});

test("two tabs pressing Finish copying at once on an old copy make one set of records", async ({ open }) => {
  const { page, saved, url, problems } = await open({ ...FULL, ...STOPPED_YEAR }), other = await page.context().newPage();
  other.on("pageerror", e => problems.push(e.message)); await other.goto(url); await other.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
  for (const p of [page, other]) { await p.evaluate(go("y2")); await expect(p.locator("#syNote")).toContainText("1 of 2 plans were copied."); }
  // Both are held just before writing the missing plan, so neither can finish before the other has started.
  const held = await Promise.all([page, other].map(p => holding(p, b => b.path.startsWith("plans/"))));
  for (const p of [page, other]) await p.locator("#syFinish").click();
  await Promise.all(held.map(h => h.reached)); for (const h of held) h.release();
  for (const p of [page, other]) await expect(p.locator("#syNote")).toContainText("2 plans left to check");
  await page.waitForTimeout(500); const db = await saved();
  expect([of(db, "plans", "y2").map(p => p.id).sort(), of(db, "contribs", "y2").map(p => p.id), db["years/y2"].copy.done]).toEqual([["n1", "n2"], ["n3"], true]);
  for (const k in FULL) if (k !== "years/y2") expect(db[k], k).toEqual(FULL[k]);
});

/* ---------- a whole renewal ---------- */
test("a whole renewal: new year, copy, renewal PDF, rates, census, contributions and both exports", async ({ open }) => {
  const seed = { "clients/c1": SEED["clients/c1"], "years/y1": SEED["years/y1"], "plans/p1": FULL["plans/p1"], "plans/p2": FULL["plans/p2"], "contribs/s1": { id: "s1", yearId: "y1", clientId: "c1", name: "Current", createdAt: 5, slots: { p1: { method: "split", vals: { split: { self: 80, dep: 50 } } }, p2: { method: "base", base: "p1", vals: {} } } } };
  const { page, saved } = await open(seed), before = await saved(), nav = page.locator("#nav");
  const read = renewal([{ coverage: "medical", planName: "Gold PPO 1750", planType: "PPO", benefits: { ded_ind: { inn: cell("$1,750"), oon: cell("$5,250") } } }, { coverage: "medical", planName: "Silver PPO 3250", planType: "PPO", benefits: { ded_ind: { inn: cell("$3,250") } } }]);
  const cols = { employeeId: 0, subscriberSsn: null, memberSsn: null, firstName: 1, lastName: 2, fullName: null, dob: 3, gender: null, relationship: 4, zip: null, state: null };
  await claude(page, p => p.includes("You write a cleaning plan as JSON") ? { summary: "One medical list.", questions: [], notes: [], tables: [{ table: 0, use: true, headerRow: 0, firstDataRow: 1, layout: "one_row_per_member", cols, nameOrder: "first_last", relationshipMap: { employee: "employee", spouse: "spouse", child: "child" }, allEmployees: false, link: "employeeId", lineCol: null, lineMap: {}, fixedLine: "medical", coverages: [{ line: "medical", planCol: 5, tierCol: null, fixedPlan: null }], tierMap: {}, waived: [], dependents: [], skipIf: [] }] } : read(p));
  // A new year, started from last year.
  await nav.getByRole("button", { name: "Sample Bakery", exact: true }).click(); await nav.getByRole("button", { name: "Add plan year" }).click(); await nav.getByRole("button", { name: "Add", exact: true }).click();
  await page.locator("#syOffer").click(); await page.getByRole("dialog").getByRole("button", { name: "Start from 2027" }).click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
  let db = await saved(); const yid = Object.values(db).find(d => d.year === "2028").id, ids = Object.fromEntries(of(db, "plans", yid).map(p => [p.planName.split(" ")[0], p.id]));
  // The renewal takes over both copied plans.
  await page.evaluate(go(yid, "summaries")); await page.getByRole("button", { name: "Upload benefit summary" }).click(); await page.locator("#pdfFile").setInputFiles(pdf("renewal 2028"));
  await page.locator("#p0-match").selectOption(ids.Gold); await page.locator("#p1-match").selectOption(ids.Silver); await page.locator("#saveBtn").click(); await expect(page.locator("table.cmp.net")).toContainText("$1,750"); await expect(page.locator("#syLeft")).toHaveCount(0);
  for (const [id, rates] of [[ids.Gold, tiers(650, 1300, 1170, 1950)], [ids.Silver, tiers(500, 1000, 900, 1500)]]) for (const [k, v] of Object.entries(rates)) await type(page, `pm-${id}-rates-${k}`, v);
  // Gold: 4 alone, 1 with a spouse, 1 family. Silver: 3 alone, 1 with a child.
  const rows = [["ID", "First", "Last", "Born", "Relationship", "Plan"]]; let n = 0;
  for (const [plan, families] of [["Gold PPO 1750", [[], [], [], [], ["Spouse"], ["Spouse", "Child"]]], ["Silver PPO 3250", [[], [], [], ["Child"]]]]) for (const f of families) { n++; ["Employee", ...f].forEach((r, i) => rows.push(["E" + n, "First" + n + "x" + i, "Made" + n, `${r === "Child" ? 2015 : 1980}-01-${10 + i}`, r, plan])); }
  await page.evaluate(go(yid, "census")); await page.getByRole("button", { name: "Upload census" }).first().click(); await page.locator("#cxFile").setInputFiles({ name: "census.csv", mimeType: "text/csv", buffer: Buffer.from(rows.map(r => r.join(",")).join("\n")) });
  await page.getByRole("button", { name: "Clean with Claude" }).click(); await page.locator("#cxSave").click(); await expect(page.locator("#yearBody")).toBeVisible();
  // By hand, a month: Gold 4x650 + 1,300 + 1,950 = 5,850. Silver 3x500 + 900 = 2,400. That is 8,250, or 99,000 a year.
  await page.evaluate(go(yid, "summaries", { planTab: "PPO" }));
  const pm = await sheets(page, page.getByRole("button", { name: "Export to Excel" })), line = l => pm["Medical PPO"].find(r => r[0] === l);
  expect(line("Annual premium").filter(Number.isFinite)).toEqual([70200, 28800, 99000]); expect(line("Checked")).toBe(undefined); expect(leaked(JSON.stringify(pm))).toEqual([]);
  // The employer: Gold 4x520 + 845 + 1,170 = 4,095. Silver gets the same dollars, capped at its cost: 3x500 + 780 = 2,280. That is 6,375, or 76,500 a year.
  await page.evaluate(go(yid, "contributions", { cov: "medical" })); const sum = k => page.locator(`[data-out^="cmp-${k}-"]`).first();
  await expect(sum("p")).toHaveText("$99,000"); await expect(sum("er")).toHaveText("$76,500"); await expect(sum("ee")).toHaveText("$22,500");
  const ct = await sheets(page, page.getByRole("button", { name: "Export to Excel" })); expect(ct.Comparison.slice(1, 4).map(r => Math.round(r[1] * 100) / 100)).toEqual([99000, 76500, 22500]); expect(leaked(JSON.stringify(ct))).toEqual([]);
  db = await saved(); for (const k in before) expect(db[k], k).toEqual(before[k]);
  expect(of(db, "plans", yid).map(p => [p.id, p.planName, p.from.checked, p.enroll]).sort()).toEqual([[ids.Gold, "Gold PPO 1750", true, {}], [ids.Silver, "Silver PPO 3250", true, {}]].sort());
});

/* ---------- old records and deleting ---------- */
test("records from before layouts and columns existed come across with their own rows", async ({ open }) => {
  const old = { id: "old1", clientId: "c1", yearId: "y1", planName: "Old HMO", carrier: "Sample Health", planType: "HMO", createdAt: 1, sourceFile: "old.pdf", benefits: { ded_ind: { inn: cell("$900") }, c_urgent: { inn: cell("$75 copay") } }, legacyRows: [{ key: "c_urgent", label: "Urgent care" }], tierCount: 2, rates: { EE: 611.11, FAM: 1833.33 }, enroll: { EE: 4 } };
  const older = { ...old, id: "old2", planName: "Older HMO", createdAt: 2, benefits: { ded_ind: { inn: cell("$800") }, c_other: { inn: cell("$60 copay") } }, legacyRows: undefined, rows: [{ key: "c_other", label: "Urgent care", custom: true }] };
  const { page, saved } = await open({ "clients/c1": SEED["clients/c1"], "years/y1": SEED["years/y1"], ...EMPTY_YEAR, "plans/old1": old, "plans/old2": older });
  const grid = async yid => { await page.evaluate(go(yid, "summaries", { cov: "medical" })); await expect(page.locator("table.cmp.net")).toBeVisible(); return page.locator("table.cmp.net tbody tr").allTextContents(); };
  const last = await grid("y1"); await start(page); const next = await grid("y2");
  expect(next).toEqual(last); expect(last.join("|")).toContain("Urgent care$75 copay$60 copay");
  const db = await saved(), plans = of(db, "plans", "y2"), p = by(plans, "Old HMO");
  expect([p.tierCount, p.rates, p.enroll, p.columns.map(c => c.id)]).toEqual([2, {}, {}, ["inn"]]);
  await page.locator(`[data-act="edit-plan"][data-id="${p.id}"]`).click(); await page.locator("#saveBtn").click(); await expect(page.locator("table.cmp.net")).toBeVisible();
  expect(await grid("y2")).toEqual(last);
});

test("a layout saved for dental, and rows already set up in the new year, are replaced by last year's", async ({ open }) => {
  const rows = (id, yearId, name, coverage) => ({ id, yearId, clientId: "c1", ...(coverage ? { coverage } : {}), sections: [{ id: "s1", name, rows: [{ key: "dn_max", label: name + " row" }] }] });
  const { page, saved } = await open({ ...FULL, "layouts/y1_dental": rows("y1_dental", "y1", "Last", "dental"), "layouts/y2_dental": rows("y2_dental", "y2", "Mine", "dental"), "layouts/y2_vision": rows("y2_vision", "y2", "Mine", "vision") });
  await page.evaluate(go("y2")); await page.locator("#syOffer").click(); await expect(page.getByRole("dialog")).toContainText("Rows already set up in 2028 are replaced.");
  await page.getByRole("dialog").getByRole("button", { name: "Start from 2027" }).click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  const db = await saved(); expect(db["layouts/y2_dental"]).toMatchObject({ yearId: "y2", coverage: "dental", sections: [{ name: "Last" }] });
  expect(JSON.stringify(db["layouts/y2_vision"])).not.toContain("Mine");
});

test("deleting either year leaves the other whole, and the shared PDF still opens", async ({ open }) => {
  for (const [gone, kept] of [["y1", "y2"], ["y2", "y1"]]) await test.step(`delete ${gone}`, async () => {
    const { page, saved, url, close } = await open(FULL), file = pdf("shared");
    const { id } = await (await fetch(url + "/api/assets", { method: "POST", headers: { "x-benefits-local": "1", "content-type": "application/pdf" }, body: file.buffer })).json();
    await page.evaluate(id => db.doc("plans/p1").update({ pdfAssetId: id }), id); await start(page);
    const before = await saved(), trash = page.locator(`#nav [data-act="del-year"][data-id="${gone}"]`); await trash.hover(); await trash.click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete plan year" }).click(); await expect(page.getByRole("dialog")).toHaveCount(0);
    const db = await saved(), left = Object.entries(before).filter(([k, v]) => v.yearId === kept || k === "years/" + kept || k === "clients/c1");
    expect(Object.keys(db).filter(k => !k.startsWith("data/")).sort()).toEqual(left.map(([k]) => k).sort()); for (const [k, v] of left) expect(db[k], k).toEqual(v);
    const asked = await claude(page, () => ({ cells: [{ row: "oopm_ind", col: "inn", value: "$4,000", page: 1, quote: "$4,000" }] }));
    await page.evaluate(go(kept, "summaries", { cov: "medical", planTab: "PPO" })); await page.locator('[data-act="edit-plan"]').first().click();
    await page.getByRole("button", { name: "Re-extract empty cells" }).click(); await expect(page.locator("#p0-oopm_ind-inn")).toHaveValue("$4,000"); expect(asked.join()).toContain("Made-up benefit summary text");
    await page.locator('[data-act="cite"][data-id="c0-oopm_ind"]').click(); await expect(page.locator("#c0-oopm_ind-inn .pg")).toHaveText(kept === "y2" ? "Page 1, 2027 PDF" : "Page 1"); await close();
  });
});

test("a year copied from a copied year keeps the plans' own history straight", async ({ open }) => {
  const { page, saved } = await open({ ...TYPED, "years/y3": { id: "y3", clientId: "c1", year: "2029", createdAt: 40 } });
  await start(page, "2028", "y3"); const [gold] = of(await saved(), "plans", "y3").filter(p => p.planName === "Gold PPO 1500");
  expect([gold.from.year, gold.from.planId, gold.from.rates, gold.from.fileYear, gold.from.checked, gold.benefits.ded_ind.inn.year]).toEqual(["2028", "n1", { EE: 650 }, "2027", false, "2027"]);
});

test("on a phone the window's rows are easy to tap and its buttons stay in view", async ({ open }) => {
  const many = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`plans/m${i}`, { ...SEED["plans/p1"], id: "m" + i, planName: `Plan number ${i} `.repeat(6).trim(), createdAt: 50 + i }]));
  const { page } = await open({ ...FULL, ...many }); await phone(page); await page.evaluate(go("y2")); await page.locator("#syOffer").click();
  const dlg = page.getByRole("dialog"), heights = await dlg.locator(".sy-set label").evaluateAll(l => l.map(x => x.getBoundingClientRect().height)); expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  await expect(dlg.getByRole("button", { name: "Start from 2027" })).toBeInViewport({ ratio: 1 }); await expect(dlg.getByRole("button", { name: "Cancel" })).toBeInViewport({ ratio: 1 });
  expect(await dlg.evaluate(d => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(1);
});

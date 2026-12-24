// Starting a plan year from the one before, checking the copied plans, and replacing one from a renewal PDF.
import { test, expect, SEED, EMPTY_YEAR, COPIED_YEAR } from "./fixtures.mjs";

const year = section => `go({view:${section ? `"year", section:"${section}"` : `"yearhome"`}, clientId:"c1", yearId:"y2"})`;
const inYear = (db, coll) => Object.entries(db).filter(([k, v]) => k.startsWith(coll + "/") && v.yearId === "y2").map(([, v]) => v);
const life = { id: "l1", clientId: "c1", yearId: "y1", coverage: "life", planName: "Basic Life", carrier: "Sample Life", planType: "", sourceFile: "", createdAt: 10, columns: [{ id: "inn", name: "Benefit" }], benefits: { lf_ben: { inn: { value: "1x salary", page: null, quote: "" } } }, tierCount: 4, rates: { flat: 0.125 }, rateUnit: 1000, enroll: {}, vols: { flat: 3000000 } };
const LAST = {
  ...SEED, ...EMPTY_YEAR, "plans/l1": life,
  "years/y1": { ...SEED["years/y1"], coverages: ["accident"], contrib: { pay: 24, acaPct: 9, fpl: 1, wage: 12, baseline: "s1" } },
  "plans/p1": { ...SEED["plans/p1"], censusPlan: "Gold", pdfAssetId: "pdf1" },
  "layouts/y1": { id: "y1", yearId: "y1", clientId: "c1", sections: [{ id: "s_ded", name: "Deductible", rows: [{ key: "ded_ind", label: "One person" }] }, { id: "s_mine", name: "Mine", rows: [{ key: "r_mine", label: "Urgent care" }] }] },
  "contribs/s1": { ...SEED["contribs/s1"], slots: { p1: { method: "split", vals: { split: { ee: 80, self: 80, dep: 50 } }, as: "o1", enroll: { EE: 3 } }, p2: { method: "base", base: "p1", vals: {} } } },
};
// Fails the writes `when` says yes to, the way a lost connection does. Returns a function that brings the connection back.
async function failing(page, problems, when) {
  let n = 0, on = true;
  await page.route("**/api/db", r => r.request().method() === "PUT" && on && when(r.request().postDataJSON(), n++) ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.continue());
  return () => { on = false; const own = p => /Console error: (Failed to load resource|Copying the plan year failed|Finishing the copy failed)/.test(p); problems.splice(0, problems.length, ...problems.filter(p => !own(p))); };
}

test("an empty plan year starts from the year before, with nothing that shouldn't come along", async ({ open }) => {
  const { page, saved } = await open(LAST), before = await saved();
  await page.evaluate(year());
  await page.getByRole("button", { name: "Start from 2027" }).dblclick();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("heading")).toBeFocused();   // the second click must not reach anything in the window
  for (const name of ["Gold PPO 1500", "Silver PPO 3000", "Basic Life"]) await expect(dlg.getByLabel(name)).toBeChecked();
  await expect(dlg.getByLabel(/Gold PPO 2000/)).not.toBeChecked();
  await dlg.getByRole("button", { name: "Start from 2027" }).dblclick();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator("#syNote")).toContainText("3 plans left to check");
  await expect(page.locator("#syNote")).toBeFocused();
  const db = await saved(), plans = inYear(db, "plans"), gold = plans.find(p => p.planName === "Gold PPO 1500"), silver = plans.find(p => p.planName === "Silver PPO 3000");
  expect(plans).toHaveLength(3);
  for (const p of plans) expect([p.rates, p.enroll, p.vols, p.censusPlan, p.from.checked]).toEqual([{}, {}, {}, undefined, false]);
  expect(gold.benefits.ded_ind.inn).toEqual({ value: "$1,500", page: 1, quote: "$1,500", year: "2027" });
  expect(gold.pdfAssetId).toBe("pdf1");
  expect(gold.from).toMatchObject({ yearId: "y1", year: "2027", planId: "p1", rates: SEED["plans/p1"].rates });
  expect(db["layouts/y2"].sections).toEqual(LAST["layouts/y1"].sections);
  expect(db["years/y2"]).toMatchObject({ coverages: ["accident"], contrib: { pay: 24 }, copy: { done: true } });
  expect(Object.keys(db["years/y2"].contrib)).toEqual(["pay"]);
  const [sc] = inYear(db, "contribs");
  expect(sc.slots).toEqual({ [gold.id]: { method: "split", vals: { split: { ee: 80, self: 80, dep: 50 } } }, [silver.id]: { method: "base", base: gold.id, vals: {} } });
  for (const k in before) if (k !== "years/y2") expect(db[k], k).toEqual(before[k]);
});

test("a proposed plan the client moved to comes forward as a current plan, with its contributions", async ({ open }) => {
  const { page, saved } = await open(LAST);
  await page.evaluate(year());
  await page.getByRole("button", { name: "Start from 2027" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel(/Gold PPO 1500/).uncheck(); await dlg.getByLabel(/Gold PPO 2000/).check();
  await dlg.getByRole("button", { name: "Start from 2027" }).click();
  await expect(dlg).toHaveCount(0);
  const db = await saved(), gold = inYear(db, "plans").find(p => p.planName === "Gold PPO 2000"), silver = inYear(db, "plans").find(p => p.planName === "Silver PPO 3000"), [sc] = inYear(db, "contribs");
  expect([gold.role, gold.groupId]).toEqual([undefined, undefined]);
  expect(sc.slots[gold.id].vals.split.self).toBe(80);
  expect(sc.slots[silver.id].base).toBe(gold.id);
});

test("the window needs a plan, closes on Escape and gives the focus back", async ({ open }) => {
  const { page, saved } = await open(LAST);
  await page.evaluate(year());
  await page.getByRole("button", { name: "Start from 2027" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("heading")).toBeFocused();
  for (const box of await dlg.getByRole("checkbox").all()) await box.uncheck();
  await dlg.getByRole("button", { name: "Start from 2027" }).click();
  await expect(dlg.getByRole("alert")).toHaveText("Tick at least one plan.");
  await expect(dlg.getByRole("checkbox").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(page.locator("#syOffer")).toBeFocused();
  expect(inYear(await saved(), "plans")).toHaveLength(0);
});

test("a copy that stops partway is finished later without doubling anything", async ({ open }) => {
  const { page, saved, problems } = await open(LAST);
  let plans = 0; const restore = await failing(page, problems, b => b.path.startsWith("plans/") && ++plans > 1);
  await page.evaluate(year());
  await page.getByRole("button", { name: "Start from 2027" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Start from 2027" }).click();
  await expect(dlg.getByRole("alert")).toHaveText("1 of 3 plans were copied. Try again to finish. Nothing will be copied twice.");
  await dlg.getByRole("button", { name: "Try again" }).click();
  await expect(dlg.getByRole("alert")).toContainText("1 of 3 plans");
  await dlg.getByRole("button", { name: "Close" }).click();
  await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
  await page.evaluate(year());
  await expect(page.locator("#syNote")).toContainText("Copying from 2027 didn't finish. 1 of 3 plans were copied.");
  restore();
  await page.getByRole("button", { name: "Finish copying" }).dblclick();
  await expect(page.locator("#syNote")).toContainText("3 plans left to check");
  const db = await saved();
  expect(inYear(db, "plans").map(p => p.planName).sort()).toEqual(["Basic Life", "Gold PPO 1500", "Silver PPO 3000"]);
  expect(inYear(db, "contribs")).toHaveLength(1);
});

test("nothing is copied when the first save is refused or the year has filled up meanwhile", async ({ open }) => {
  const { page, saved, problems } = await open(LAST);
  const restore = await failing(page, problems, () => true);
  await page.evaluate(year());
  await page.getByRole("button", { name: "Start from 2027" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Start from 2027" }).click();
  await expect(dlg.getByRole("alert")).toContainText("Nothing was copied.");
  restore();
  await page.evaluate(() => db.doc("plans/z").set({ id: "z", clientId: "c1", yearId: "y2", planName: "Someone else's", createdAt: 1 }));
  await dlg.getByRole("button", { name: "Try again" }).click();
  await expect(dlg.getByRole("alert")).toContainText("2028 isn't empty any more.");
  expect(inYear(await saved(), "plans")).toHaveLength(1);
});

test("copied plans say so until checked, and last year's rates stay out of the totals", async ({ open }) => {
  const { page, saved } = await open({ ...SEED, ...COPIED_YEAR });
  await page.evaluate(year());
  await page.getByRole("button", { name: "Check plans" }).click();
  await expect(page.locator("#syLeft")).toHaveText("2 plans left to check: Medical PPO (2).");
  await expect(page.locator('[data-planhead="n1"]')).toContainText("Copied from 2027, not checked yet");
  await expect(page.locator('[data-planhead="n1"]')).toContainText("From sample.pdf, 2027");
  await expect(page.locator("#pm-n1-was-EE")).toHaveText("2027: $600.00");
  await expect(page.locator("#pm-n1-rates-EE")).toHaveValue("");
  await page.locator("#pm-n1-enroll-EE").fill("10"); await page.keyboard.press("Tab");
  await expect(page.locator("#pm-n1-monthly")).toHaveText("$0.00");
  await page.locator("#pm-n1-tierCount").selectOption("3");
  await expect(page.locator("#pm-n1-was")).toHaveText("2027 was 4-tier, so its rates aren't shown.");
  await expect(page.locator("#pm-n1-was-EE")).toHaveCount(0);
  await page.getByRole("button", { name: "Mark Gold PPO 1500 as checked" }).click();
  await expect(page.getByRole("button", { name: "Mark Silver PPO 3000 as checked" })).toBeFocused();
  await expect(page.locator("#syLeft")).toContainText("1 plan left to check");
  await page.locator('[data-act="edit-plan"][data-id="n2"]').click();
  await expect(page.locator(".savebar")).toContainText("Saving marks this plan as checked");
  await page.locator('[data-act="cite"]').first().click();
  await expect(page.locator(".cite .pg").first()).toHaveText("Page 1, 2027 PDF");
  await page.locator("#saveBtn").click();
  await expect(page.locator("table.cmp.net")).toBeVisible();   // back on the grid, so the save is done
  await expect(page.locator("#syLeft")).toHaveCount(0);
  const db = await saved();
  expect([db["plans/n1"].from.checked, db["plans/n2"].from.checked, db["plans/n2"].from.rates.EE]).toEqual([true, true, 480]);
});

test("a plan read from the renewal replaces the copied one and keeps its contributions, rates and enrollment", async ({ open }) => {
  const seed = { ...SEED, ...COPIED_YEAR, "plans/n1": { ...COPIED_YEAR["plans/n1"], rates: { EE: 650 }, enroll: { EE: 9 }, tierCount: 3 } };
  const { page, saved, problems } = await open(seed);
  await page.evaluate(year("summaries"));
  await page.evaluate(() => openDraft({ sourceFile: "renewal.pdf", plans: ["Gold PPO 1750", "Silver PPO 3000", "Bronze HMO"].map(planName => {
    const p = Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { planName, carrier: "New Health", fromPdf: true, pdfAssetId: "pdf2" }); p.benefits.ded_ind.inn = { value: "$1,750", page: 2, quote: "$1,750" }; return p; }) }));
  await page.locator("#saveBtn").click();
  await expect(page.locator("#p0-match")).toBeFocused();
  await expect(page.locator("#p0-match-err")).toHaveText("Choose a plan to replace, or A new plan.");
  await expect(page.locator("#p0-match")).toHaveValue("");
  await expect(page.locator("#p0-match-hint")).toHaveText("Likely match: Gold PPO 1500");
  await page.getByRole("button", { name: "Use Gold PPO 1500 as the match for Gold PPO 1750" }).click();
  await expect(page.locator("#p0-match")).toHaveValue("n1");
  await expect(page.locator('#p1-match option[value="n1"]')).toBeDisabled();
  await page.locator("#p1-match").selectOption("n2"); await page.locator("#p2-match").selectOption("new");
  await expect(page.locator(".savebar")).toContainText("2 replaced, 1 new. Replaced plans count as checked.");
  let plans = 0; const restore = await failing(page, problems, b => b.path.startsWith("plans/") && ++plans > 1);
  await page.locator("#saveBtn").click();
  await expect(page.locator("#saveBtn")).toHaveText("Try saving again");
  await expect(page.locator("#p0-match")).toBeDisabled();
  restore();
  await page.locator("#saveBtn").click();
  await expect(page.locator("table.cmp.net")).toContainText("Bronze HMO");
  const db = await saved(), gold = db["plans/n1"];
  expect(inYear(db, "plans")).toHaveLength(3);
  expect(gold).toMatchObject({ planName: "Gold PPO 1750", carrier: "New Health", sourceFile: "renewal.pdf", pdfAssetId: "pdf2", rates: { EE: 650 }, enroll: { EE: 9 }, tierCount: 3, from: { checked: true, year: "2027", rates: { EE: 600 } } });
  expect(gold.benefits.ded_ind.inn).toEqual({ value: "$1,750", page: 2, quote: "$1,750" });
  expect(gold.benefits.pcp.inn.value).toBe("");
  expect([gold.from.fileYear, db["contribs/n3"].slots.n1.method]).toEqual([undefined, "split"]);
});

test("which year is earlier is read from the label, whatever its format", async ({ open }) => {
  const { page } = await open();
  const years = await page.evaluate(() => ["2027", "2026-2027", "7/1/26 - 6/30/27", "7/1/2026 - 6/30/2027", "7/1-6/30/27", "2026-27", "Plan year FY2028", "Renewal"].map(StartYear._test.firstYear));
  expect(years).toEqual([2027, 2026, 2026, 2026, 2027, 2026, 2028, null]);
  expect(await page.evaluate(() => StartYear._test.order({ year: "Old", createdAt: 1 }, { year: "2027", createdAt: 2 }))).toBeLessThan(0);
});

// Everyday work on benefit summaries, with nothing copied from an earlier year: upload, review, save, edit, type by hand, propose, undo, leave early and delete.
import { test, expect, SEED } from "./fixtures.mjs";
import { claude, pdf, renewal, holding, chat } from "./helpers.mjs";

const TWO_CLIENTS = { ...SEED, "clients/c2": { id: "c2", name: "Other Bakery", createdAt: 50 }, "years/z1": { id: "z1", clientId: "c2", year: "2027", createdAt: 51 }, "years/y0": { id: "y0", clientId: "c1", year: "2026", createdAt: 1 } };
const go = (section, more = {}) => `go(${JSON.stringify({ view: "year", section, clientId: "c1", yearId: "y1", cov: "medical", planTab: "All", draft: null, ...more })})`;
const cell = (value, page = 1) => ({ value, page, quote: value });
const all = (db, yid = "y1") => Object.values(db).filter(p => p.columns && p.yearId === yid);
const named = (db, name) => all(db).filter(p => p.planName === name);
const without = (db, ...keys) => Object.fromEntries(Object.entries(db).filter(([k]) => !keys.includes(k) && !k.startsWith("data/")));
const READ = [
  { coverage: "medical", planName: "Bronze PPO 6000", planType: "PPO", benefits: { ded_ind: { inn: cell("$6,000"), oon: cell("$12,000") } } },
  { coverage: "dental", planName: "Dental High", planType: "DPPO", benefits: { dn_max: { inn: cell("$2,000") } } },
  { coverage: "medical", planName: "Copper PPO 7000", planType: "PPO", benefits: { ded_ind: { inn: cell("$7,000") } } },
];
const upload = async (page, plans = READ, name = "new plans") => {
  await claude(page, renewal(plans)); await page.evaluate(go("summaries")); await page.getByRole("button", { name: "Upload benefit summary" }).click();
  await page.locator("#pdfFile").setInputFiles(pdf(name)); await expect(page.locator("#saveBtn")).toBeVisible();
};
const tab = async (page, url) => { const p = await page.context().newPage(); await p.goto(url); await p.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); return p; };
const edit = async (page, value, id = "p1") => { await page.locator(`[data-act="edit-plan"][data-id="${id}"]`).click(); await page.locator("#p0-pcp-inn").fill(value); };
const save = async page => { await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); };
// Fails the writes `when` picks until the returned function is called.
async function failing(page, problems, when) {
  let on = true;
  await page.route("**/api/db", r => r.request().method() === "PUT" && on && when(r.request().postDataJSON()) ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback());
  return () => { on = false; problems.splice(0, problems.length, ...problems.filter(p => !/Console error: Failed to load resource/.test(p))); };
}
const type = async (page, id, v) => { const done = page.waitForResponse(r => r.url().endsWith("/api/db") && r.request().method() === "PUT"); await page.locator("#" + id).fill(String(v)); await page.locator("#" + id).press("Tab"); await done; };
const undo = async (page, n = -1) => page.locator("#chatPanel").getByRole("button", { name: "Undo" }).nth(n).click();
const leave = async (page, id) => { const b = page.locator(`#nav [data-act="open-year"][data-id="${id}"]`); if (!await b.isVisible()) await page.locator(`#nav [data-act="nav-toggle"][data-id="${id === "z1" ? "c2" : "c1"}"]`).click(); await b.click(); await expect(page.locator("#notice")).toBeVisible(); await b.click(); };

/* ---------- upload, review, save, edit ---------- */
test("an uploaded PDF is reviewed, corrected, moved to another coverage and saved once", async ({ open }) => {
  const { page, saved } = await open(SEED), before = await saved(); await upload(page);
  await expect(page.locator(".plan")).toHaveCount(3); await expect(page.locator('[id$="-match"]')).toHaveCount(0);
  await page.locator("#p0-ded_ind-inn").fill("$6,500"); await page.locator("#p0-carrier").fill("Third Carrier");
  await page.locator("#p2-coverage").selectOption("vision"); await expect(page.locator("#p2-vs_exam-inn")).toBeVisible();
  await page.locator("#saveBtn").dblclick(); await expect(page.locator("#yearBody")).toBeVisible();
  const db = await saved(), [bronze] = named(db, "Bronze PPO 6000"), [dental] = named(db, "Dental High"), [moved] = named(db, "Copper PPO 7000");
  expect(all(db)).toHaveLength(all(before).length + 3);
  expect([bronze.benefits.ded_ind.inn.value, bronze.benefits.ded_ind.inn.edited, bronze.carrier, bronze.benefits.ded_ind.oon.quote, bronze.sourceFile, bronze.from]).toEqual(["$6,500", true, "Third Carrier", "$12,000", "new plans.pdf", undefined]);
  expect([dental.coverage, dental.planType, dental.benefits.dn_max.inn.value, moved.coverage, moved.benefits.ded_ind]).toEqual(["dental", "DPPO", "$2,000", "vision", undefined]);
  expect(new Set([bronze, dental, moved].map(p => p.pdfAssetId)).size).toBe(1); expect(bronze.pdfAssetId).toBeTruthy();
  for (const k of ["plans/p1", "plans/p2", "plans/o1", "contribs/s1"]) expect(db[k]).toEqual(before[k]);
});

test("editing a saved plan keeps its rates, and moving it to a coverage priced another way clears them", async ({ open }) => {
  const { page, saved } = await open(SEED), before = await saved(); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await page.locator('[data-act="edit-plan"][data-id="p1"]').click(); await expect(page.locator("#p0-coverage")).toBeEnabled();
  await page.locator("#p0-pcp-inn").fill("$20 copay"); await page.locator("#p0-planName").fill("Gold PPO 1500 Plus"); await save(page);
  let p = (await saved())["plans/p1"], was = before["plans/p1"];
  expect([p.planName, p.benefits.pcp.inn.value, p.rates, p.enroll, p.tierCount, p.createdAt, p.sourceFile]).toEqual(["Gold PPO 1500 Plus", "$20 copay", was.rates, was.enroll, 4, was.createdAt, "sample.pdf"]);
  await page.locator('[data-act="edit-plan"][data-id="p1"]').click(); await page.locator("#p0-coverage").selectOption("life"); await save(page);
  p = (await saved())["plans/p1"]; expect([p.coverage, p.rates, p.vols]).toEqual(["life", {}, {}]);
  expect(all(await saved())).toHaveLength(all(before).length); expect((await saved())["plans/p2"]).toEqual(before["plans/p2"]);
});

test("canceling an edit changes nothing", async ({ open }) => {
  const { page, saved } = await open(SEED), before = await saved(); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await page.locator('[data-act="edit-plan"][data-id="p2"]').click(); await page.locator("#p0-pcp-inn").fill("$99");
  await page.getByRole("button", { name: "Cancel" }).click(); if (await page.locator("#saveBtn").isVisible()) await page.getByRole("button", { name: /Cancel|leave|Discard/ }).first().click();
  await expect(page.locator("#yearBody")).toBeVisible(); expect(without(await saved())).toEqual(without(before));
});

test("plans typed by hand, one without a name and one removed, are saved as typed", async ({ open }) => {
  const { page, saved } = await open(SEED), before = await saved(); await page.evaluate(go("summaries"));
  await page.getByRole("button", { name: "Upload benefit summary" }).click(); await page.getByRole("button", { name: "Enter a plan by hand instead" }).click(); await page.locator("#p0-planName").fill("<b>Typed</b> & Sons"); await page.locator("#p0-ded_ind-inn").fill("$800");
  await page.getByRole("button", { name: "Add another plan" }).click(); await page.locator("#p1-planName").fill("Not wanted");
  await page.getByRole("button", { name: "Add another plan" }).click(); await page.locator("#p2-ded_ind-inn").fill("$900");
  await page.getByRole("button", { name: "Remove plan" }).nth(1).click(); await save(page);
  const db = await saved(), added = all(db).filter(p => !before["plans/" + p.id]);
  expect(added.map(p => [p.planName, p.benefits.ded_ind.inn.value]).sort()).toEqual([["<b>Typed</b> & Sons", "$800"], ["Untitled plan", "$900"]]);
  await expect(page.locator("#yearBody b", { hasText: "Typed" })).toHaveCount(0);
});

test("a plan is edited straight after a chat change, its Undo, a rate, and another edit, with nothing refused or lost", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page), p1 = async () => (await saved())["plans/p1"]; await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "ded_ind", column: "in", value: "$1,600" }] }); await edit(page, "$21"); await expect(page.locator("#p0-ded_ind-inn")).toHaveValue("$1,600"); await save(page);
  await edit(page, "$22"); await save(page); await type(page, "pm-p1-rates-EE", 650);
  await undo(page); await expect.poll(async () => (await p1()).benefits.ded_ind.inn.value).toBe("$1,500"); await edit(page, "$23"); await save(page); await edit(page, "$24"); await save(page);
  const p = await p1(); expect([p.benefits.pcp.inn.value, p.benefits.ded_ind.inn.value, p.rates]).toEqual(["$24", "$1,500", { ...SEED["plans/p1"].rates, EE: 650 }]); await expect(page.locator("#notice")).toBeHidden();
});

test("a proposed plan is edited twice around rates typed in Marketing, and keeps them", async ({ open }) => {
  const { page, saved } = await open(SEED); await page.evaluate(go("marketing", { mkGroup: "g1", mkTab: "PPO" })); const rate = k => page.locator(`input[data-plan="o1"][data-tier="${k}"]`);
  const put = async (k, v) => { await rate(k).fill(String(v)); await rate(k).press("Tab"); await expect.poll(async () => (await saved())["plans/o1"].rates[k]).toBe(v); };
  await put("EE", 555.55); await edit(page, "$15", "o1"); await save(page); await put("FAM", 1666); await put("ES", 1111); await edit(page, "$16", "o1"); await save(page);
  const o = (await saved())["plans/o1"]; expect([o.benefits.pcp.inn.value, o.role, o.groupId, o.rates]).toEqual(["$16", "option", "g1", { ...SEED["plans/o1"].rates, EE: 555.55, FAM: 1666, ES: 1111 }]); await expect(rate("EE")).toHaveValue("555.55");
});

test("a rate the chat changes elsewhere while an edit is open stops that edit, says what to do, and doing it works", async ({ open }) => {
  const { page, saved, url } = await open(SEED), other = await tab(page, url), use = await chat(page), elsewhere = await chat(other), rate = { plan: "Gold PPO 1500", rates: { EE: 777 } };
  await page.evaluate(go("summaries", { planTab: "PPO" })); await other.evaluate(go("summaries", { planTab: "PPO" })); await edit(page, "$20");
  expect(await use("set_premium_inputs", rate)).toContain("Ask the person to save or discard it first.");   // in this tab the chat waits for the edit
  await elsewhere("set_premium_inputs", rate); await page.locator("#saveBtn").click();
  await expect(page.locator("#notice")).toHaveText(/^Gold PPO 1500 was changed after you opened it, so your changes were not saved\. They are still on this screen\. Cancel discards them, and then you can open the new version\./); await expect(page.locator("#p0-pcp-inn")).toHaveValue("$20");
  await page.getByRole("button", { name: "Cancel" }).click(); await expect(page.locator("#yearBody")).toBeVisible(); await expect(page.locator("#notice")).toBeHidden(); await edit(page, "$20"); await save(page);
  const p = (await saved())["plans/p1"]; expect([p.rates.EE, p.benefits.pcp.inn.value]).toEqual([777, "$20"]);
});

/* ---------- a save that fails ---------- */
test("a save that stops after the first plan can be retried, with nothing doubled or lost", async ({ open }) => {
  const { page, saved, problems } = await open(SEED), before = await saved(); await upload(page);
  let n = 0; const restore = await failing(page, problems, b => b.path.startsWith("plans/") && ++n > 1);
  await page.locator("#saveBtn").click(); await expect(page.locator("#notice")).toContainText("The connection was lost."); await expect(page.locator("#saveBtn")).toHaveText("Try saving again"); restore();
  await expect(page.locator("#p0-coverage")).toBeDisabled(); await expect(page.locator("#p2-coverage")).toBeEnabled();
  await page.locator("#p0-ded_ind-inn").fill("$6,100"); await page.locator("#p2-coverage").selectOption("vision"); await page.locator("#p1-dn_max-inn").fill("$2,500");
  await page.getByRole("button", { name: "Add another plan" }).click(); await page.locator("#p3-planName").fill("Added late"); await save(page);
  const db = await saved(); expect(all(db)).toHaveLength(all(before).length + 4);
  expect([named(db, "Bronze PPO 6000")[0].benefits.ded_ind.inn.value, named(db, "Dental High")[0].benefits.dn_max.inn.value, named(db, "Copper PPO 7000")[0].coverage, named(db, "Added late").length]).toEqual(["$6,100", "$2,500", "vision", 1]);
  await expect(page.locator("#notice")).toBeHidden();
});

for (const [what, when] of [["the layout", b => b.path.startsWith("layouts/")], ["the plan", b => b.path.startsWith("plans/")]]) test(`an edit whose save fails at ${what} stays on screen and saves the second time`, async ({ open }) => {
  const { page, saved, problems } = await open(SEED), before = await saved(); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await page.locator('[data-act="edit-plan"][data-id="p1"]').click(); await page.locator("#p0-pcp-inn").fill("$20 copay"); const restore = await failing(page, problems, when);
  await page.locator("#saveBtn").click(); await expect(page.locator("#notice")).toContainText("could not be saved"); await expect(page.locator("#saveBtn")).toHaveText("Save changes"); await expect(page.locator("#saveBtn")).toBeEnabled(); await expect(page.locator("#p0-pcp-inn")).toHaveValue("$20 copay");
  expect((await saved())["plans/p1"]).toEqual(before["plans/p1"]); restore();
  await expect(page.locator("#p0-coverage")).toBeEnabled(); await save(page);
  const p = (await saved())["plans/p1"]; expect([p.benefits.pcp.inn.value, p.rates]).toEqual(["$20 copay", before["plans/p1"].rates]);
});

/* ---------- leaving while it saves ---------- */
for (const [to, heading] of [["y0", "2026"], ["z1", "Other Bakery"]]) for (const fails of [false, true]) test(`leaving for ${heading} during a save that ${fails ? "fails" : "works"}`, async ({ open }) => {
  const { page, saved, problems } = await open(TWO_CLIENTS), before = await saved(); await upload(page, READ.slice(0, 2));
  const second = b => b.path.startsWith("plans/") && b.value.planName === "Dental High", restore = fails && await failing(page, problems, second), held = await holding(page, second);
  await page.locator("#saveBtn").click(); await held.reached; await leave(page, to); await expect(page.locator("#app h1")).toContainText(heading); held.release();
  await expect(page.locator("#notice")).toContainText(fails ? "1 of 2 plans were saved to Sample Bakery, plan year 2027." : "Saved 2 plans to Sample Bakery, plan year 2027.");
  await expect(page.locator("#app h1")).toContainText(heading); if (restore) restore();
  const db = await saved(); expect(all(db)).toHaveLength(all(before).length + (fails ? 1 : 2)); expect(all(db, to)).toEqual([]);
  expect(Object.keys(db).filter(k => k.startsWith("layouts/")).every(k => db[k].yearId === "y1")).toBe(true);
});

/* ---------- Marketing ---------- */
test("a proposed plan is uploaded, survives a failed save, and is edited in its group", async ({ open }) => {
  const { page, saved, problems } = await open(SEED), before = await saved(); await claude(page, renewal(READ.slice(0, 1)));
  await page.evaluate(go("marketing", { mkGroup: "g1", mkTab: "PPO" })); await page.getByRole("button", { name: "Upload proposed plan" }).click(); await page.locator("#pdfFile").setInputFiles(pdf("quote"));
  await expect(page.locator("#app h1")).toHaveText("Review proposed plans"); const restore = await failing(page, problems, b => b.path.startsWith("plans/"));
  await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveText("Try saving again"); restore(); await page.locator("#saveBtn").click();
  await expect(page.locator("#yearBody")).toContainText("Renewal options"); await expect(page.locator("#yearBody")).toContainText("Bronze PPO 6000");
  let db = await saved(); const [p] = named(db, "Bronze PPO 6000"); expect([p.role, p.groupId]).toEqual(["option", "g1"]); expect(all(db)).toHaveLength(all(before).length + 1);
  await page.locator('[data-act="edit-plan"][data-id="o1"]').click(); await expect(page.locator("#app h1")).toHaveText("Edit proposed plan"); await page.locator("#p0-pcp-inn").fill("$15");
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toContainText("Renewal options");
  db = await saved(); const o = db["plans/o1"], was = before["plans/o1"]; expect([o.role, o.groupId, o.rates, o.benefits.pcp.inn.value]).toEqual(["option", "g1", was.rates, "$15"]);
});

test("leaving Marketing during a save still puts the proposed plan in its group", async ({ open }) => {
  const { page, saved } = await open(TWO_CLIENTS); await claude(page, renewal(READ.slice(0, 1)));
  await page.evaluate(go("marketing", { mkGroup: "g1" })); await page.getByRole("button", { name: "Upload proposed plan" }).click(); await page.locator("#pdfFile").setInputFiles(pdf("quote")); await expect(page.locator("#saveBtn")).toBeVisible();
  const held = await holding(page, b => b.path.startsWith("plans/")); await page.locator("#saveBtn").click(); await held.reached; await leave(page, "z1"); held.release();
  await expect(page.locator("#notice")).toHaveText("Saved 1 plan to Sample Bakery, plan year 2027."); const [p] = named(await saved(), "Bronze PPO 6000"); expect([p.role, p.groupId, p.clientId]).toEqual(["option", "g1", "c1"]);
});

/* ---------- chat changes and Undo ---------- */
test("undoing a chat change to rows, columns, plan type, rates or a removed plan puts everything back", async ({ open }) => {
  for (const [tool, input] of [
    ["edit_layout", { operations: [{ op: "add_row", section: "Deductible", label: "Embedded" }, { op: "remove_row", row: "pcp" }] }],
    ["edit_columns", { plan: "Gold PPO 1500", operations: [{ op: "add", name: "Tier 1" }, { op: "remove", column: "oon" }] }],
    ["update_plan_info", { plan: "Gold PPO 1500", plan_type: "HMO", plan_name: "Gold HMO" }],
    ["update_plan_info", { plan: "Gold PPO 1500", coverage: "dental" }],
    ["set_premium_inputs", { plan: "Gold PPO 1500", rate_structure: 3, rates: { EE: 700, E1: 1100 }, enrollment: { EE: 3 } }],
    ["remove_plans", { plans: ["Gold PPO 1500", "Silver PPO 3000"] }],
  ]) await test.step(tool, async () => {
    const { page, saved, close } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" })); const before = await saved();
    expect(await use(tool, input)).not.toContain("Error"); expect(without(await saved())).not.toEqual(without(before));
    await undo(page); await expect(page.locator("#chatPanel").getByRole("button", { name: "Undo" })).toHaveCount(0);
    const db = await saved(), tidy = p => ({ name: p.planName, type: p.planType, cov: p.coverage, columns: p.columns.map(c => c.id), rates: p.rates, enroll: p.enroll, tiers: p.tierCount, ded: p.benefits.ded_ind, pcp: p.benefits.pcp });
    for (const id of ["p1", "p2"]) expect(tidy(db["plans/" + id]), tool).toEqual(tidy(before["plans/" + id]));
    await page.evaluate(go("summaries", { planTab: "PPO" })); await expect(page.locator("#yearBody")).toContainText("$25 copay"); await close();
  });
});

test("undoing a change of plan type brings back the empty column it dropped, and contributions go back too", async ({ open }) => {
  const seed = structuredClone(SEED); for (const r of Object.values(seed["plans/p1"].benefits)) r.oon = { value: "", page: null, quote: "" };
  const { page, saved } = await open(seed), use = await chat(page), p1 = async () => (await saved())["plans/p1"]; await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_plan_info", { plan: "Gold PPO 1500", plan_type: "HMO" }); expect((await p1()).columns).toHaveLength(1); await undo(page); await expect.poll(async () => (await p1()).planType).toBe("PPO");
  expect([(await p1()).columns, (await p1()).benefits.pcp]).toEqual([seed["plans/p1"].columns, seed["plans/p1"].benefits.pcp]);
  await use("set_contributions", { scenario: "Current", plans: [{ plan: "Gold PPO 1500", method: "split", employee_percent: 60, dependent_percent: 10 }] }); expect((await saved())["contribs/s1"].slots).not.toEqual(SEED["contribs/s1"].slots);
  await undo(page); await expect.poll(async () => (await saved())["contribs/s1"].slots).toEqual(SEED["contribs/s1"].slots);
});

test("a double click on Undo, with a slow connection, puts the change back once and shows no error", async ({ open }) => {
  for (const [tool, input] of [["update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] }], ["edit_layout", { operations: [{ op: "add_row", section: "Services", label: "Zed" }] }]]) await test.step(tool, async () => {
    const { page, saved, close } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" })); await use(tool, input);
    await page.route("**/api/db", async r => { await new Promise(ok => setTimeout(ok, 250)); await r.fallback(); });
    const b = page.locator("#chatPanel").getByRole("button", { name: "Undo" }); await b.dblclick(); await expect(b).toHaveCount(0); await page.waitForTimeout(900); await expect(page.locator("#notice")).toBeHidden();
    const db = await saved(); expect([db["plans/p1"].benefits.pcp.inn.value, db["layouts/y1"]]).toEqual(["$25 copay", undefined]); await close();
  });
});

test("several chat changes undone out of order all go back, and the rows wait for the newer row change", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page), b = page.locator("#chatPanel").getByRole("button", { name: "Undo" }), gold = { plan: "Gold PPO 1500" }; await page.evaluate(go("summaries", { planTab: "PPO" })); const before = await saved();
  await use("edit_layout", { operations: [{ op: "remove_row", row: "pcp" }] }); await use("update_values", { changes: [{ ...gold, row: "ded_ind", column: "in", value: "$9" }] }); await use("set_premium_inputs", { ...gold, rates: { EE: 1 } }); await use("edit_layout", { operations: [{ op: "add_row", section: "Services", label: "Zed" }] }); await use("update_plan_info", { ...gold, carrier: "Other" });
  await b.nth(0).click(); await expect(page.locator("#notice")).toContainText("medical rows were changed after this");
  for (const [i, n] of [[1, 4], [1, 3], [1, 2], [1, 1], [0, 0]]) { await b.nth(i).click(); await expect(b).toHaveCount(n); await expect(page.locator("#notice")).toBeHidden(); }
  const db = await saved(), pick = p => [p.carrier, p.rates, p.enroll, p.columns, p.benefits.ded_ind, p.benefits.pcp]; expect(pick(db["plans/p1"])).toEqual(pick(before["plans/p1"])); expect(db["layouts/y1"]).toBe(undefined); expect(db["plans/p2"]).toEqual(before["plans/p2"]);
});

test("undoing a coverage move the chat made brings back the rates and counts it cleared", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_plan_info", { plan: "Gold PPO 1500", coverage: "life" }); expect((await saved())["plans/p1"].coverage).toBe("life");
  await undo(page); await expect.poll(async () => (await saved())["plans/p1"].coverage).toBe(undefined);
  const p = (await saved())["plans/p1"]; expect([p.rates, p.enroll, p.tierCount]).toEqual([SEED["plans/p1"].rates, SEED["plans/p1"].enroll, 4]);
});

test("undoing two chat changes one after the other, newest first, ends where it began", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] }); await use("set_premium_inputs", { plan: "Gold PPO 1500", rates: { EE: 999 } });
  await type(page, "pm-p1-rates-FAM", 1900);
  await undo(page); await expect.poll(async () => (await saved())["plans/p1"].rates.EE).toBe(600); await undo(page); await expect.poll(async () => (await saved())["plans/p1"].benefits.pcp.inn.value).toBe("$25 copay");
  expect((await saved())["plans/p1"].rates).toEqual({ ...SEED["plans/p1"].rates, FAM: 1900 });
});

test("undoing a chat change keeps other benefits changed since", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] });
  await page.locator('[data-act="edit-plan"][data-id="p1"]').click(); await page.locator("#p0-ded_ind-inn").fill("$1,600"); await save(page);
  await undo(page); await expect.poll(async () => (await saved())["plans/p1"].benefits.pcp.inn.value).toBe("$25 copay");
  expect((await saved())["plans/p1"].benefits.ded_ind.inn.value).toBe("$1,600");
});

test("undo is refused once an ordinary plan was read again from another PDF, and nothing changes", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] });
  await page.locator('[data-act="edit-plan"][data-id="p1"]').click(); await page.locator("#reFile").evaluate(() => { pendingRx = 0; }); await page.locator("#reFile").setInputFiles(pdf("corrected")); await expect(page.locator("#rx0")).not.toContainText("sample.pdf"); await expect(page.locator("#saveBtn")).toBeEnabled(); await expect(page.locator('[data-act="reextract"]')).toBeEnabled(); await save(page);
  const before = await saved(); expect(before["plans/p1"].pdfAssetId).toBeTruthy(); await undo(page); await expect(page.locator("#notice")).toContainText("Gold PPO 1500 was updated from a PDF after this change");
  expect((await saved())["plans/p1"]).toEqual(before["plans/p1"]);
});

test("an undo saved with a chat before changes noted what they touched still works", async ({ open }) => {
  const { page, saved } = await open(SEED), use = await chat(page); await page.evaluate(go("summaries", { planTab: "PPO" }));
  await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }] });
  await page.waitForTimeout(300); const db = await saved(), [path, msg] = Object.entries(db).find(([, m]) => (m.cards || []).some(c => c.ops));
  for (const c of msg.cards) for (const op of c.ops || []) { delete op.pdf; delete op.grid; }
  await page.evaluate(([p, m]) => db.doc(p).set(m), [path, msg]); await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); await page.evaluate(go("summaries", { planTab: "PPO" }));
  if (!await page.locator("#chatPanel").getByRole("button", { name: "Undo" }).count()) await page.locator("#nav").getByText("Please").first().click();
  await undo(page); await expect.poll(async () => (await saved())["plans/p1"].benefits.pcp.inn.value).toBe("$25 copay"); expect((await saved())["plans/p1"].rates).toEqual(SEED["plans/p1"].rates);
});

/* ---------- deleting a year ---------- */
test("deleting a year while a review is being saved into it leaves nothing behind", async ({ open }) => {
  const { page, saved } = await open(TWO_CLIENTS), before = await saved(); await upload(page, READ.slice(0, 2));
  const held = await holding(page, b => b.path.startsWith("plans/")); await page.locator("#saveBtn").click(); await held.reached;
  await page.locator('#nav [data-act="del-year"][data-id="y1"]').click({ force: true }); await page.locator("#delYes").click();
  const gone = page.locator("#delDlg"); await expect.poll(async () => await gone.count() === 0 || await page.locator("#delErr").isVisible()).toBe(true);
  held.release(); await page.waitForTimeout(800);
  const db = await saved(); if (db["years/y1"]) return expect(all(db)).toHaveLength(all(before).length + 2);   // refusing while it saves is fine too
  expect(Object.keys(db).filter(k => db[k].yearId === "y1")).toEqual([]); for (const k of ["clients/c2", "years/z1", "years/y0"]) expect(db[k]).toEqual(before[k]);
});

test("plans saved while another tab is at the last step of deleting the year don't stay behind", async ({ open }) => {
  const { page, saved, url } = await open(TWO_CLIENTS), other = await tab(page, url); await upload(page, READ.slice(0, 2));
  const last = await holding(other, b => b.path === "years/y1"), deleted = other.evaluate(() => deleteYear("y1")); await last.reached;   // everything in the year is gone, and the year itself is next
  await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveCount(0); last.release(); await deleted;
  await expect.poll(async () => { const db = await saved(); return Object.keys(db).filter(k => k === "years/y1" || db[k].yearId === "y1").length; }).toBe(0);
});

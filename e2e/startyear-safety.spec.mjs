// Starting from last year when things overlap: saves that stop halfway, people who leave or edit at the same time, undoing late, and copies cut short.
import { readFile } from "node:fs/promises";
import { test, expect, SEED, EMPTY_YEAR, COPIED_YEAR, STOPPED_YEAR } from "./fixtures.mjs";
import { claude, pdf, renewal } from "./helpers.mjs";

const go = (yearId, section, more = {}) => `go(${JSON.stringify({ view: section ? "year" : "yearhome", ...(section ? { section } : {}), clientId: "c1", yearId, ...more })})`;
const of = (db, coll, yid) => Object.entries(db).filter(([k, v]) => k.startsWith(coll + "/") && v.yearId === yid).map(([, v]) => v);
const TYPED = { ...SEED, ...COPIED_YEAR, "plans/n1": { ...COPIED_YEAR["plans/n1"], rates: { EE: 650 }, enroll: { EE: 9 }, updatedAt: 100 } };
const kept = p => [p.coverage, p.rates, p.enroll];
const KEPT = [undefined, { EE: 650 }, { EE: 9 }];
// Opens the review screen with plans as if they had just been read from renewal.pdf.
const review = (page, names) => page.evaluate(names => { go({ view: "upload", section: "summaries", clientId: "c1", yearId: "y2" }); openDraft({ sourceFile: "renewal.pdf", plans: names.map((planName, i) => { const p = Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), { id: "draft_" + i, planName, fromPdf: true }); p.benefits.ded_ind.inn = { value: "$1,750", page: 1, quote: "$1,750" }; return p; }) }); }, names);
async function failing(page, problems, when) {
  let on = true;
  await page.route("**/api/db", r => r.request().method() === "PUT" && on && when(r.request().postDataJSON()) ? r.fulfill({ status: 500, json: { message: "The connection was lost." } }) : r.fallback());
  return () => { on = false; const own = p => /Console error: (Failed to load resource|Copying the plan year failed|Finishing the copy failed)/.test(p); problems.splice(0, problems.length, ...problems.filter(p => !own(p))); };
}
// Holds back the first write `when` says yes to. `reached` settles once it is waiting, `release()` lets it through.
async function holding(page, when) {
  let release, at, used = false; const gate = new Promise(r => { release = r; }), reached = new Promise(r => { at = r; });
  await page.route("**/api/db", async r => { if (!used && r.request().method() === "PUT" && when(r.request().postDataJSON())) { used = true; at(); await gate; } await r.fallback(); });
  return { reached, release };
}
// Claude, with its answers played by the test: `use(tool, input)` makes the chat call one of its tools and gives back what the tool said.
async function chat(page) {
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
const tab = async (page, url) => { const p = await page.context().newPage(); await p.goto(url); await p.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); return p; };

/* ---------- a save that stopped halfway ---------- */
async function halfSaved(open) {
  const o = await open(TYPED), { page, problems } = o, use = await chat(page);
  await review(page, ["Gold PPO 1750", "Platinum PPO"]);
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p1-match").selectOption("new");
  return { ...o, use, stop: async () => { const restore = await failing(page, problems, b => b.path.startsWith("plans/") && b.path !== "plans/n1"); await page.locator("#saveBtn").click(); await expect(page.locator("#saveBtn")).toHaveText("Try saving again"); restore(); } };
}
test("a plan already saved keeps its coverage on the review screen, and says why", async ({ open }) => {
  const { page, saved, stop } = await halfSaved(open); await stop();
  await expect(page.locator("#p0-coverage")).toBeDisabled(); await expect(page.locator("#p0-saved")).toContainText("To change its coverage, save the rest first");
  await expect(page.locator("#p1-coverage")).toBeEnabled();
  // Even when something changes the box anyway.
  await page.locator("#p0-coverage").evaluate(s => { s.disabled = false; }); await page.locator("#p0-coverage").selectOption("dental");
  await expect(page.locator("#notice")).toContainText("already saved under Medical"); await expect(page.locator("#p0-coverage")).toHaveValue("medical");
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  expect(kept((await saved())["plans/n1"])).toEqual(KEPT);
});
test("the chat can't change the coverage of a plan already saved, and is told why", async ({ open }) => {
  const { page, saved, use, stop } = await halfSaved(open); await stop();
  expect(await use("update_plan_info", { plan: "Gold PPO 1750", coverage: "dental" })).toContain("already saved under Medical");
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  expect(kept((await saved())["plans/n1"])).toEqual(KEPT);
});
test("undoing a chat change can't move a plan already saved to another coverage", async ({ open }) => {
  const { page, saved, use, stop } = await halfSaved(open);
  await page.locator("#p0-coverage").selectOption("dental");
  expect(await use("update_plan_info", { plan: "Gold PPO 1750", coverage: "medical" })).toContain('"changed":1');
  await page.locator("#p0-match").selectOption("n1"); await stop();
  await page.locator("#chatPanel").getByRole("button", { name: "Undo" }).click(); await expect(page.locator("#notice")).toContainText("already saved under Medical");
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  expect(kept((await saved())["plans/n1"])).toEqual(KEPT);
});
test("no other plan in the review can take a record that was already replaced", async ({ open }) => {
  const { page, saved, stop } = await halfSaved(open); await stop();
  await page.evaluate(() => { delete state.draft.plans[0].match; viewReview(); });   // the saved record counts, not the choice that led to it
  await expect(page.locator('#p1-match option[value="n1"]')).toBeDisabled();
  await page.evaluate(() => { state.draft.plans[1].match = "n1"; });
  await page.locator("#saveBtn").click(); await expect(page.locator("#p1-match-err")).toBeVisible();
  await page.locator("#p1-match").selectOption("new"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  const db = await saved(); expect(db["plans/n1"].planName).toBe("Gold PPO 1750"); expect(of(db, "plans", "y2")).toHaveLength(3);
});

/* ---------- leaving, or working on, a year while it is being saved ---------- */
test("leaving for last year during a save still puts the renewal in this year", async ({ open }) => {
  const { page, saved } = await open(TYPED), before = await saved(); await review(page, ["Gold PPO 1750", "Platinum PPO"]);
  await page.evaluate(() => { draftFile = new File(["%PDF-1.4 made up"], "renewal.pdf", { type: "application/pdf" }); });
  let release, at; const gate = new Promise(r => { release = r; }), reached = new Promise(r => { at = r; });
  await page.route("**/api/assets", async r => { at(); await gate; await r.continue(); });
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p1-match").selectOption("new");
  await page.locator("#saveBtn").click(); await reached;
  for (const id of ["#p0-match", "#p0-coverage", "#p1-match", "#saveBtn"]) await expect(page.locator(id)).toBeDisabled();
  if (!await page.locator('#nav [data-act="open-year"][data-id="y1"]').isVisible()) await page.locator('#nav [data-act="nav-toggle"]').first().click();
  const leave = page.locator('#nav [data-act="open-year"][data-id="y1"]'); await leave.click(); await expect(page.locator("#notice")).toContainText("still being saved"); await leave.click();
  await expect(page.locator("#app h1")).toContainText("2027"); release();
  await expect(page.locator("#notice")).toHaveText("Saved 2 plans to Sample Bakery, plan year 2028."); await expect(page.locator("#app h1")).toContainText("2027");
  const db = await saved(), n1 = db["plans/n1"]; for (const k in before) if (before[k].yearId === "y1") expect(db[k], k).toEqual(before[k]);
  expect(of(db, "plans", "y1")).toHaveLength(of(before, "plans", "y1").length); expect(of(db, "layouts", "y1")).toEqual([]);
  expect([n1.planName, n1.rates, !!n1.pdfAssetId]).toEqual(["Gold PPO 1750", { EE: 650 }, true]); expect(of(db, "plans", "y2")).toHaveLength(3); expect(db["layouts/y2"].yearId).toBe("y2");
});
test("a save that fails after the person left says what was saved and where", async ({ open }) => {
  const { page, problems } = await open(TYPED); await review(page, ["Gold PPO 1750", "Platinum PPO"]);
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p1-match").selectOption("new");
  const restore = await failing(page, problems, b => b.path.startsWith("plans/") && b.path !== "plans/n1"), hold = await holding(page, b => b.path === "plans/n1");
  await page.locator("#saveBtn").click(); await hold.reached; await page.evaluate(go("y1", null, { draft: null })); hold.release();
  await expect(page.locator("#notice")).toContainText("1 of 2 plans were saved to Sample Bakery, plan year 2028."); restore();
});
test("a copied plan a colleague just updated isn't replaced until it is chosen again", async ({ open }) => {
  const { page, saved, url } = await open(TYPED), other = await tab(page, url); await review(page, ["Gold PPO 1750", "Platinum PPO"]);
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#p1-match").selectOption("new");
  // Rates typed on the grid are kept by a replacement, so they don't count as a change.
  await other.evaluate(go("y2", "summaries")); await other.locator("#pm-n2-rates-EE").fill("500"); await other.locator("#pm-n2-rates-EE").press("Tab");
  await other.evaluate(() => db.doc("plans/n1").update({ planName: "Gold PPO 1800", sourceFile: "newer.pdf", updatedAt: Date.now() }));
  await page.locator("#saveBtn").click();
  await expect(page.locator("#notice")).toContainText("Gold PPO 1800 was just updated by someone else"); await expect(page.locator("#p0-match-err")).toContainText("Gold PPO 1800 was just updated"); await expect(page.locator("#p0-match")).toHaveValue("");
  expect((await saved())["plans/n1"].sourceFile).toBe("newer.pdf");
  await other.evaluate(() => db.doc("plans/n1").update({ rates: { EE: 700 } }));
  await page.locator("#p0-match").selectOption("n1"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  const db = await saved(); expect([db["plans/n1"].planName, db["plans/n1"].rates]).toEqual(["Gold PPO 1750", { EE: 700 }]); expect(of(db, "plans", "y2")).toHaveLength(3);
});

/* ---------- undoing a chat change late ---------- */
const stored = (page, id) => page.evaluate(async id => (await db.doc("plans/" + id).get()).data(), id);   // the page's own database, which catches up a moment after the file
const undo = page => page.locator("#chatPanel").getByRole("button", { name: "Undo" }).click();
test("undoing a chat change keeps the rates, counts and structure typed since, on any plan", async ({ open }) => {
  for (const [id, yid, name] of [["n1", "y2", "Gold PPO 1500"], ["p1", "y1", "Gold PPO 1500"]]) await test.step(id, async () => {
    const { page, saved, close } = await open(TYPED), use = await chat(page); await page.evaluate(go(yid, "summaries"));
    expect(await use("update_values", { changes: [{ plan: name, row: "pcp", column: "in", value: "$30" }] })).toContain('"changed":1');
    for (const [box, v] of [["rates-EE", "712.34"], ["enroll-ES", "4"]]) { await page.locator(`#pm-${id}-${box}`).fill(v); await page.locator(`#pm-${id}-${box}`).press("Tab"); const [f, k] = box.split("-"); await expect.poll(() => stored(page, id).then(p => p[f][k])).toBe(+v); }
    await page.locator(`#pm-${id}-tierCount`).selectOption("3");
    await expect.poll(() => stored(page, id).then(p => p.tierCount)).toBe(3);
    await undo(page); await expect.poll(async () => (await saved())["plans/" + id].benefits.pcp.inn.value).toBe("$25 copay");
    const p = (await saved())["plans/" + id]; expect([p.rates.EE, p.enroll.ES, p.tierCount]).toEqual([712.34, 4, 3]); await close();
  });
});
test("undoing a rate the chat set puts back that rate and leaves the others", async ({ open }) => {
  const { page, saved } = await open(TYPED), use = await chat(page); await page.evaluate(go("y2", "summaries"));
  expect(await use("set_premium_inputs", { plan: "Gold PPO 1500", rates: { EE: 999, FAM: 1999 } })).toContain('"changed":2');
  await expect(page.locator("#pm-n1-rates-EE")).toHaveValue("999.00");
  await page.locator("#pm-n1-rates-ES").fill("1300"); await page.locator("#pm-n1-rates-ES").press("Tab"); await expect.poll(() => stored(page, "n1").then(p => p.rates.ES)).toBe(1300);
  await undo(page); await expect.poll(async () => (await saved())["plans/n1"].rates).toEqual({ EE: 650, ES: 1300 });
});
test("undoing a chat change is refused once a PDF has replaced the plan", async ({ open }) => {
  const { page, saved } = await open(TYPED), use = await chat(page); await page.evaluate(go("y2", "summaries"));
  await use("update_values", { changes: [{ plan: "Gold PPO 1500", row: "pcp", column: "in", value: "$30" }, { plan: "Silver PPO 3000", row: "pcp", column: "in", value: "$45" }] });
  await review(page, ["Gold PPO 1750"]); await page.locator("#p0-match").selectOption("n1"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  const before = await saved(); await undo(page);
  await expect(page.locator("#notice")).toContainText("Gold PPO 1750 was updated from a PDF after this change");
  const db = await saved(); for (const k of ["plans/n1", "plans/n2"]) expect(db[k]).toEqual(before[k]);
});
test("undoing the older of two chat changes leaves the newer one, and what people changed since", async ({ open }) => {
  const { page, saved } = await open(TYPED), use = await chat(page), n1 = async () => (await saved())["plans/n1"]; await page.evaluate(go("y2", "summaries"));
  const older = page.locator("#chatPanel").getByRole("button", { name: "Undo" }).first();
  await use("update_values", { changes: [{ plan: "n1", row: "pcp", column: "in", value: "$30" }, { plan: "n1", row: "ded_ind", column: "in", value: "$1,600" }] });
  await use("update_values", { changes: [{ plan: "n1", row: "pcp", column: "in", value: "$35" }] });
  await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator("#p0-planName").fill("Gold renamed"); await page.locator("#p0-carrier").fill("New Health"); await page.locator("#p0-col-oon").fill("Outside"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  await older.click(); await expect.poll(async () => (await n1()).benefits.ded_ind.inn.value).toBe("$1,500");
  let p = await n1(); expect([p.benefits.pcp.inn.value, p.planName, p.carrier, p.columns[1].name, p.rates]).toEqual(["$35", "Gold renamed", "New Health", "Outside", { EE: 650 }]);
  await expect(page.locator("#chatPanel").getByRole("button", { name: "Undo" })).toHaveCount(1);   // the first one is done with
  await older.click(); await expect.poll(async () => (await n1()).benefits.pcp.inn.value).toBe("$30");
});
test("undoing a chat change puts a plan back to not checked when it was checked with the chat's value, and only then", async ({ open }) => {
  for (const [tool, input, checked] of [["update_values", { changes: [{ plan: "n1", row: "pcp", column: "in", value: "$30" }] }, false], ["update_plan_info", { plan: "n1", carrier: "Other" }, true]]) await test.step(tool, async () => {
    const { page, saved, close } = await open(TYPED), use = await chat(page), n1 = async () => (await saved())["plans/n1"], was = await n1(); await page.evaluate(go("y2", "summaries")); await use(tool, input);
    await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); expect((await n1()).from.checked).toBe(true);
    await undo(page); await expect.poll(async () => { const p = await n1(); return [p.benefits.pcp.inn.value, p.carrier, p.from.checked]; }).toEqual([was.benefits.pcp.inn.value, was.carrier, checked]); await close();
  });
});
test("an undo with nothing left to put back says so and changes nothing", async ({ open }) => {
  const { page, saved } = await open(TYPED), use = await chat(page); await page.evaluate(go("y2", "summaries"));
  await use("update_plan_info", { plan: "n1", carrier: "First" }); await use("update_plan_info", { plan: "n1", carrier: "Second" }); const before = await saved();
  await page.locator("#chatPanel").getByRole("button", { name: "Undo" }).first().click(); await expect(page.locator("#notice")).toContainText("has been changed again since");
  expect((await saved())["plans/n1"]).toEqual(before["plans/n1"]);
});
test("a column the chat added goes with Undo while it is empty, and stays once someone fills it in", async ({ open }) => {
  for (const filled of [false, true]) await test.step(filled ? "filled in" : "empty", async () => {
    const { page, saved, close } = await open(TYPED), use = await chat(page), cols = async () => (await saved())["plans/n1"].columns.map(c => c.name); await page.evaluate(go("y2", "summaries"));
    await use("edit_columns", { plan: "n1", operations: [{ op: "add", name: "Tier 1" }, { op: "rename", column: "oon", name: "Outside" }] }); const id = (await saved())["plans/n1"].columns[2].id;
    if (filled) { await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator("#p0-pcp-" + id).fill("$10"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); }
    await undo(page); await expect.poll(cols).toEqual(["In-network", "Out-of-network", ...(filled ? ["Tier 1"] : [])]);
    if (filled) expect((await saved())["plans/n1"].benefits.pcp[id].value).toBe("$10"); await close();
  });
});
test("undoing a chat change to the rows is refused once the rows were changed by someone, or by a copy", async ({ open }) => {
  await test.step("rows added since", async () => {
    const { page, saved, close } = await open(TYPED), use = await chat(page); await page.evaluate(go("y2", "summaries"));
    await use("edit_layout", { coverage: "medical", operations: [{ op: "add_row", section: "Deductible", label: "From the chat" }] });
    await page.locator('[data-act="edit-plan"][data-id="n1"]').click(); await page.locator('[data-act="lay-add-row"]').first().click(); await page.locator('[id^="p0-row-"][value=""]').first().fill("By hand"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
    const before = await saved(); expect(JSON.stringify(before["layouts/y2"])).toContain("By hand"); await undo(page);
    await expect(page.locator("#notice")).toContainText("medical rows were changed after this"); expect((await saved())["layouts/y2"]).toEqual(before["layouts/y2"]); await close();
  });
  await test.step("the year was started from 2027 since", async () => {
    const { page, saved, close } = await open({ ...SEED, ...EMPTY_YEAR }), use = await chat(page); await page.evaluate(go("y2", "summaries"));
    await use("edit_layout", { coverage: "medical", operations: [{ op: "add_row", section: "Deductible", label: "From the chat" }] }); expect((await saved())["layouts/y2"]).toBeTruthy();
    await page.evaluate(go("y2")); await page.locator("#syOffer").click(); await page.locator("#syGo").click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
    const before = await saved(); await undo(page); await expect(page.locator("#notice")).toContainText("medical rows were changed after this"); expect((await saved())["layouts/y2"]).toEqual(before["layouts/y2"]); await close();
  });
});
test("undo doesn't bring a plan back into a year that was deleted", async ({ open }) => {
  for (const [tool, input] of [["update_plan_info", { plan: "n1", carrier: "Other" }], ["remove_plans", { plans: ["n1"] }]]) await test.step(tool, async () => {
    const { page, saved, close } = await open(TYPED), use = await chat(page); await page.evaluate(go("y2", "summaries")); await use(tool, input);
    await page.evaluate(() => deleteYear("y2")); await undo(page); await expect(page.locator("#notice")).toContainText("That plan year was deleted.");
    expect(of(await saved(), "plans", "y2")).toEqual([]); await close();
  });
});

/* ---------- a year deleted, or a plan changed, while it is being saved ---------- */
test("a review being saved into a year another tab deletes leaves nothing behind, and says so", async ({ open }) => {
  for (const leaves of [false, true]) await test.step(leaves ? "after leaving" : "still there", async () => {
    const { page, url, saved, close } = await open(TYPED), other = await tab(page, url); await review(page, ["Gold PPO 1750", "Platinum PPO"]);
    await page.locator("#p0-match").selectOption("new"); await page.locator("#p1-match").selectOption("new");
    const hold = await holding(page, b => b.path.startsWith("plans/") && b.value.planName === "Platinum PPO"); await page.locator("#saveBtn").click(); await hold.reached;
    if (leaves) await page.evaluate(go("y1", null, { draft: null })); await other.evaluate(() => deleteYear("y2")); hold.release();
    await expect(page.locator("#notice")).toHaveText(/^Nothing was saved to Sample Bakery, plan year 2028, because the plan year was deleted\.$/); await expect(page.locator("#app h1")).toContainText(leaves ? "2027" : "Sample Bakery");
    const db = await saved(); expect(Object.keys(db).filter(k => k === "years/y2" || db[k].yearId === "y2")).toEqual([]); await close();
  });
});
test("plans the chat saves directly into a year being deleted are cleaned up, and Claude is told", async ({ open }) => {
  const { page, url, saved } = await open(TYPED), other = await tab(page, url), read = renewal([{ coverage: "medical", planName: "Gold PPO 1750", planType: "PPO", benefits: { ded_ind: { inn: { value: "$1,750", page: 1, quote: "$1,750" } } } }]);
  const asked = await claude(page, p => p.includes("Return only JSON in this shape") ? read(p) : p.includes("TOOL RESULT") ? "Done with the renewal." : /"file_id":"([^"]+)"/.test(p) ? { tool: "extract_benefit_summary", input: { file_id: p.match(/"file_id":"([^"]+)"/)[1] } } : "A short name");
  await page.evaluate(`go({view:"tools", tool:"contracts", clientId:"c1", yearId:"y2", draft:null})`); const hold = await holding(page, b => b.path.startsWith("plans/"));
  await page.locator('#chatPanel input[type="file"]').setInputFiles(pdf("renewal")); await page.getByLabel("Message to Claude").fill("Read this renewal"); await page.keyboard.press("Enter"); await hold.reached;
  await other.evaluate(() => deleteYear("y2")); hold.release(); await expect(page.locator("#chatPanel")).toContainText("Done with the renewal.");
  expect(asked.join("")).toContain("Nothing was saved, because the plan year was deleted."); const db = await saved(); expect(Object.keys(db).filter(k => /^(years|plans|layouts)\//.test(k) && (k === "years/y2" || db[k].yearId === "y2"))).toEqual([]);
});
const editing = async (page, id = "n1", value = "$20") => { await page.locator(`[data-act="edit-plan"][data-id="${id}"]`).click(); await page.locator("#p0-pcp-inn").fill(value); };
test("an edit doesn't overwrite a plan someone replaced in the meantime, and keeps what was typed", async ({ open }) => {
  const { page, url, saved } = await open(TYPED), other = await tab(page, url); await page.evaluate(go("y2", "summaries")); await editing(page); await page.locator('[data-act="lay-add-row"]').first().click(); await page.locator('[id^="p0-row-"][value=""]').first().fill("By hand");
  await review(other, ["Gold PPO 1750"]); await other.locator("#p0-match").selectOption("n1"); await other.locator("#saveBtn").click(); await expect(other.locator("#yearBody")).toBeVisible();
  const before = await saved(); expect(before["plans/n1"].from.replaced).toBe(true);
  for (let i = 0; i < 2; i++) { await page.locator("#saveBtn").click(); await expect(page.locator("#notice")).toContainText("Gold PPO 1750 was changed after you opened it, so your changes were not saved. They are still on this screen. Cancel discards them, and then you can open the new version."); await expect(page.locator("#saveBtn")).toHaveText("Save changes"); }
  await expect(page.locator("#p0-pcp-inn")).toHaveValue("$20"); const after = await saved(); expect([after["plans/n1"], after["layouts/y2"]]).toEqual([before["plans/n1"], before["layouts/y2"]]);
});
test("rates typed on a grid don't stop an edit, and are kept by it", async ({ open }) => {
  const { page, url, saved } = await open({ ...TYPED, "plans/o1": { ...SEED["plans/o1"], updatedAt: 100 } }), other = await tab(page, url);
  await page.evaluate(go("y2", "summaries")); await editing(page); await other.evaluate(go("y2", "summaries"));
  for (const [box, v] of [["rates-EE", "701"], ["enroll-EE", "8"]]) { await other.locator("#pm-n1-" + box).fill(v); await other.locator("#pm-n1-" + box).press("Tab"); const [f, k] = box.split("-"); await expect.poll(() => stored(page, "n1").then(p => p[f][k])).toBe(+v); }
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); const n1 = (await saved())["plans/n1"]; expect([n1.benefits.pcp.inn.value, n1.rates.EE, n1.enroll.EE]).toEqual(["$20", 701, 8]);
  // A proposed plan, whose rates are typed in Marketing.
  const mk = go("y1", "marketing", { mkGroup: "g1", mkTab: "PPO", cov: "medical" }); await page.evaluate(mk); await editing(page, "o1"); await other.evaluate(mk);
  const rate = other.locator('input[data-plan="o1"][data-tier="EE"]'); await rate.fill("555"); await rate.press("Tab"); await expect.poll(() => stored(page, "o1").then(p => p.rates.EE)).toBe(555);
  await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible(); const o1 = (await saved())["plans/o1"]; expect([o1.benefits.pcp.inn.value, o1.rates.EE]).toEqual(["$20", 555]);
});
test("an edit that was stored although its answer got lost can be saved again", async ({ open }) => {
  const { page, saved, problems } = await open(TYPED); await page.evaluate(go("y2", "summaries")); await editing(page); let lost = false;
  await page.route("**/api/db", async r => { if (!lost && r.request().method() === "PUT" && r.request().postDataJSON().path === "plans/n1") { lost = true; const { path, value } = r.request().postDataJSON(); await r.fetch(); await page.evaluate(([p, v]) => new BroadcastChannel("benefits-local-db").postMessage({ path: p, value: v }), [path, value]); await r.fulfill({ status: 500, json: { message: "The connection was lost." } }); } else await r.fallback(); });
  await page.locator("#saveBtn").click(); await expect(page.locator("#notice")).toContainText("The connection was lost."); await expect.poll(() => stored(page, "n1").then(p => p.benefits.pcp.inn.value)).toBe("$20");
  await page.locator("#p0-pcp-inn").fill("$22"); await page.locator("#saveBtn").click(); await expect(page.locator("#yearBody")).toBeVisible();
  expect((await saved())["plans/n1"].benefits.pcp.inn.value).toBe("$22"); problems.splice(0, problems.length, ...problems.filter(p => !/Failed to load resource/.test(p)));
});
test("leaving before a save fails says what to do again: an edit, or plans typed by hand", async ({ open }) => {
  for (const [what, prepare, said] of [
    ["an edit", page => editing(page), "Your changes to Gold PPO 1500 were not saved. Open it and make them again."],
    ["typed by hand", async page => { await page.evaluate(() => openDraft({ sourceFile: "", plans: [blankPlan("", "PPO", layoutFor("y2"))] })); await page.locator("#p0-planName").fill("Typed plan"); }, "0 of 1 plan was saved to Sample Bakery, plan year 2028. The rest were not, because saving stopped after you left the review. Add them again."],
  ]) await test.step(what, async () => {
    const { page, problems, close } = await open(TYPED); await page.evaluate(go("y2", "summaries")); await prepare(page);
    const restore = await failing(page, problems, b => b.path.startsWith("plans/")), hold = await holding(page, b => b.path.startsWith("plans/"));
    await page.locator("#saveBtn").click(); await hold.reached; await page.evaluate(go("y1", null, { draft: null })); hold.release(); await expect(page.locator("#notice")).toHaveText(said); restore(); await close();
  });
});

test("an edit saved into a year another tab deleted says the year is gone", async ({ open }) => {
  const { page, url, saved } = await open(TYPED), other = await tab(page, url); await page.evaluate(go("y2", "summaries")); await editing(page);
  const hold = await holding(page, b => b.path === "plans/n1"); await page.locator("#saveBtn").click(); await hold.reached; await other.evaluate(() => deleteYear("y2")); hold.release();
  await expect(page.locator("#notice")).toContainText("because the plan year was deleted.");
  // The edited plan was there before this save, so the clean-up leaves it. Nothing else may stay behind.
  expect(of(await saved(), "plans", "y2").map(p => p.id)).toEqual(["n1"]);
});
test("a plan year is not deleted while this tab is saving into it", async ({ open }) => {
  const { page, saved } = await open(TYPED); await page.evaluate(go("y2", "summaries")); await editing(page);
  const hold = await holding(page, b => b.path === "plans/n1"); await page.locator("#saveBtn").click(); await hold.reached;
  expect(await page.evaluate(() => deleteYear("y2").then(() => "deleted", e => e.message))).toContain("Plans are still being saved into it."); hold.release();
  await expect(page.locator("#yearBody")).toBeVisible(); expect((await saved())["plans/n1"].benefits.pcp.inn.value).toBe("$20");
});

/* ---------- copies cut short ---------- */
test("starting a year while another copy is still being finished says to wait", async ({ open }) => {
  const { page, saved } = await open({ ...SEED, ...STOPPED_YEAR, "years/y3": { id: "y3", clientId: "c1", year: "2029", createdAt: 40 } });
  const hold = await holding(page, b => b.path === "plans/n2"); await page.evaluate(go("y2")); await page.locator("#syFinish").click(); await hold.reached;
  await page.evaluate(go("y3")); await page.locator("#syOffer").click(); await page.locator("#syGo").click(); await expect(page.locator("#syErr")).toHaveText("Another plan year is still being copied. Try again in a moment.");
  hold.release(); await expect.poll(async () => (await saved())["years/y2"].copy.done).toBe(true); await page.locator("#syGo").click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(of(await saved(), "plans", "y3").length).toBeGreaterThan(0);
});
test("finishing a copy keeps the rows someone set up since, and adds last year's missing ones", async ({ open }) => {
  const layout = (id, yearId, rows, more) => ({ id, yearId, clientId: "c1", sections: [{ id: "s_ded", name: "Deductible", rows }], ...more });
  const stopped = { ...EMPTY_YEAR["years/y2"], copy: { ...STOPPED_YEAR["years/y2"].copy, rows: false, at: 1000 } };
  for (const [when, updatedAt, keys, label] of [["after", 2000, ["ded_ind", "r_new", "ded_fam", "r_last"], "Renamed"], ["before", 500, ["ded_ind", "ded_fam", "r_last"], "One person"]]) await test.step("rows changed " + when + " the copy began", async () => {
    const { page, saved, close } = await open({ ...SEED, "years/y2": stopped, "layouts/y1": layout("y1", "y1", [{ key: "ded_ind", label: "One person" }, { key: "ded_fam", label: "Family" }, { key: "r_last", label: "Last year's row" }]),
      "layouts/y2": layout("y2", "y2", [{ key: "ded_ind", label: "Renamed" }, { key: "r_new", label: "New row" }], { updatedAt }) });
    await page.evaluate(go("y2")); await page.locator("#syFinish").click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check");
    const rows = (await saved())["layouts/y2"].sections.flatMap(s => s.rows); expect(rows.map(r => r.key)).toEqual(keys); expect(rows[0].label).toBe(label); await close();
  });
});
test("a second tab says a copy is under way, and moves on by itself when it stopped", async ({ open }) => {
  const seed = at => ({ ...SEED, ...STOPPED_YEAR, "years/y2": { ...STOPPED_YEAR["years/y2"], copy: { ...STOPPED_YEAR["years/y2"].copy, at } } });
  const { page } = await open(seed(Date.now() - 55000)); await page.evaluate(go("y2"));
  await expect(page.locator("#syNote")).toContainText("Being copied now"); await expect(page.locator("#syFinish")).toHaveCount(0);
  await expect(page.locator("#syNote")).toContainText("didn't finish", { timeout: 12000 }); await expect(page.locator("#syFinish")).toBeVisible();
});
test("while one tab copies another waits, and only the tab that saw it fail offers to finish", async ({ open }) => {
  const { page, url, problems } = await open({ ...SEED, ...EMPTY_YEAR }), other = await tab(page, url); await other.evaluate(go("y2")); await page.evaluate(go("y2"));
  const restore = await failing(page, problems, b => b.path.startsWith("contribs/")), hold = await holding(page, b => b.path.startsWith("plans/"));
  await page.locator("#syOffer").click(); await page.locator("#syGo").click(); await hold.reached;
  await expect(other.locator("#syNote")).toContainText("Being copied now"); await expect(other.locator("#syFinish")).toHaveCount(0);
  hold.release(); await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#syFinish")).toBeVisible(); await expect(other.locator("#syNote")).toContainText("Being copied now"); restore();
  await page.locator("#syFinish").click(); await expect(page.locator("#syNote")).toContainText("2 plans left to check"); await expect(other.locator("#syNote")).toContainText("2 plans left to check");
});
test("a plan someone saved while the copy was running is left as they saved it", async ({ open }) => {
  const { page, url, saved } = await open({ ...SEED, ...STOPPED_YEAR, "plans/n1": undefined }), other = await tab(page, url);
  const hold = await holding(page, b => b.path === "plans/n1"); await page.evaluate(go("y2")); await page.locator("#syFinish").click(); await hold.reached;
  await other.evaluate(p => db.doc("plans/n2").set(p), { ...COPIED_YEAR["plans/n2"], planName: "Theirs", rates: { EE: 512 } }); hold.release();
  await expect(page.locator("#syNote")).toContainText("left to check"); expect((await saved())["plans/n2"]).toMatchObject({ planName: "Theirs", rates: { EE: 512 } });
});
test("a year being filled can't be deleted from the same page, and one deleted elsewhere leaves nothing behind", async ({ open }) => {
  const { page, url, saved } = await open({ ...SEED, ...STOPPED_YEAR, "plans/n1": undefined }), other = await tab(page, url);
  const hold = await holding(page, b => b.path === "plans/n1"); await page.evaluate(go("y2")); await page.locator("#syFinish").click(); await hold.reached;
  const trash = page.locator('#nav [data-act="del-year"][data-id="y2"]'); await trash.hover(); await trash.click(); await page.locator("#delYes").click();
  await expect(page.locator("#delErr")).toContainText("Plans are still being copied into it."); await page.locator("#delNo").click(); expect((await saved())["years/y2"]).toBeTruthy();
  await other.evaluate(() => deleteYear("y2")); hold.release();
  await expect(page.locator("#notice")).toHaveText("This plan year was deleted.");
  const db = await saved(); expect(Object.keys(db).filter(k => k === "years/y2" || db[k].yearId === "y2")).toEqual([]);
});
test("deleting a year also removes records this page never heard of", async ({ open }) => {
  const { page, saved } = await open({ ...SEED, ...COPIED_YEAR, "layouts/y2": { id: "y2", yearId: "y2", clientId: "c1", sections: [] } });
  await page.evaluate(async () => { data.plans = data.plans.filter(p => p.id !== "n2"); data.contribs = data.contribs.filter(s => s.id !== "n3"); data.layouts = []; await deleteYear("y2"); });
  const db = await saved(); expect(Object.keys(db).filter(k => k === "years/y2" || db[k].yearId === "y2")).toEqual([]);
});

/* ---------- the Excel export ---------- */
test("the benefit summary export says which plans are last year's, and is unchanged without any", async ({ open }) => {
  const { page } = await open({ ...SEED, ...COPIED_YEAR, "plans/n2": { ...COPIED_YEAR["plans/n2"], from: { ...COPIED_YEAR["plans/n2"].from, checked: true } } });
  const rows = async yid => { await page.evaluate(go(yid, "summaries")); const wait = page.waitForEvent("download"); await page.getByRole("button", { name: "Export to Excel" }).click(); const bytes = [...await readFile(await (await wait).path())];
    return page.evaluate(b => XLSX.utils.sheet_to_json(XLSX.read(new Uint8Array(b), { type: "array" }).Sheets["Medical PPO"], { header: 1, raw: true, defval: null }), bytes); };
  const copied = await rows("y2"), usual = await rows("y1"), row = (l, name) => l.find(r => r[0] === name);
  expect(row(copied, "Source file").filter(Boolean)).toEqual(["Source file", "sample.pdf, 2027", "sample.pdf, 2027"]);
  expect(row(copied, "Checked").filter(Boolean)).toEqual(["Checked", "Copied from 2027, not checked yet"]);
  expect(usual.slice(0, 7).map(r => r[0])).toEqual(["Benefit", "Network", "Carrier", "Plan type", "Source file", null, "Deductible"]);
  expect(row(usual, "Source file").filter(Boolean)).toEqual(["Source file", "sample.pdf", "sample.pdf"]); expect(JSON.stringify(usual)).not.toMatch(/2027|Checked/);
  expect(copied.length).toBe(usual.length + 1);
});

/* ---------- on the screen ---------- */
test("on a phone, saving without a choice shows the question clear of the save bar", async ({ open }) => {
  const { page } = await open(TYPED);
  for (const height of [640, 720, 780, 840, 900]) await test.step("at height " + height, async () => {
    await page.setViewportSize({ width: 390, height }); await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
    await review(page, ["Gold PPO 1750", "Platinum PPO"]); await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("#saveBtn").click(); await expect(page.locator("#p0-match")).toBeFocused();
    const box = s => page.locator(s).boundingBox(), bar = await box(".savebar");
    for (const s of ["#p0-match", "#p0-match-err"]) { const b = await box(s); expect(b.y + b.height <= bar.y || b.y >= bar.y + bar.height, s + " is behind the save bar").toBe(true); await expect(page.locator(s)).toBeInViewport({ ratio: 1 }); }
  });
});
test("the empty guide note takes no space, and unchecked plans stand out in the grid", async ({ open }) => {
  const { page } = await open({ ...SEED, ...COPIED_YEAR }); await page.evaluate(go("y1", "guides")); await page.locator('[data-act="oe-new"]').first().click();
  await expect(page.locator("#syGuide")).toBeAttached();
  expect(await page.locator("#syGuide").evaluate(n => { const gap = parseFloat(getComputedStyle(n.parentElement).rowGap); return [getComputedStyle(n).display, Math.round(n.nextElementSibling.getBoundingClientRect().top - n.previousElementSibling.getBoundingClientRect().bottom - gap)]; })).toEqual(["block", 0]);
  await page.evaluate(go("y2", "summaries")); await expect(page.locator('[data-planhead="n1"] .pm-warn')).toHaveCSS("font-size", "13px"); await expect(page.locator('[data-planhead="n1"] .pm-warn')).toHaveCSS("font-weight", "600");
});

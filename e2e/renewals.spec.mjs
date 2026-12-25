// Renewal dates, steps, owners and the three views on the Clients page.
import { test, expect, SEED, RENEWALS, COPIED_YEAR, inDays } from "./fixtures.mjs";
import { show } from "./screens.mjs";
import { chat, claude } from "./helpers.mjs";

const list = { go: { view: "year", clientId: "c1", yearId: "y1", section: "renewal" } }, home = v => ({ go: { view: "clients", home: v } });
const step = (page, name) => page.locator(".rn-step").filter({ hasText: name });
const box = (page, name) => step(page, name).getByRole("checkbox");
const ALL = { ...SEED, ...RENEWALS };

test("a renewal date fills in the checklist, and work already saved is ticked", async ({ open }) => {
  const { page, saved } = await open(SEED); await show(page, list);
  await expect(page.locator(".rn-step")).toHaveCount(0);
  await page.getByLabel("Renewal date").fill(inDays(100));
  await expect(page.locator(".rn-step")).toHaveCount(9);
  // The sample year has rates, a proposed plan, a scenario and a guide, but no census.
  for (const name of ["Get the renewal", "Collect quotes", "Run contribution", "Make the enrollment guide"]) await expect(box(page, name)).toBeChecked();
  for (const name of ["Get the census", "Hold the renewal meeting", "Hold open enrollment"]) await expect(box(page, name)).not.toBeChecked();
  await expect(step(page, "Get the census")).toContainText("20 days late");
  await expect.poll(async () => (await saved())["renewals/y1"]).toMatchObject({ yearId: "y1", clientId: "c1", date: inDays(100) });
  await page.getByLabel("Renewal date").fill(inDays(130));   // later: nothing is late any more, and the field keeps the focus
  await expect(page.locator(".rn-bad")).toHaveCount(0); await expect(page.getByLabel("Renewal date")).toBeFocused();
  await expect.poll(async () => (await saved())["renewals/y1"].date).toBe(inDays(130));
});

test("ticks, skips and owners are saved, and an automatic tick can be taken off", async ({ open }) => {
  const { page, saved } = await open(ALL); await show(page, list);
  await box(page, "Hold the renewal meeting").click(); await box(page, "Get the renewal").click();
  await step(page, "Hold open enrollment").getByRole("button", { name: "Skip" }).click();
  await step(page, "Get the signed decision").getByRole("combobox").selectOption({ label: "Elena" });
  await expect(box(page, "Hold the renewal meeting")).toBeChecked(); await expect(box(page, "Get the renewal")).not.toBeChecked(); await expect(step(page, "Hold open enrollment")).toContainText("Skipped");
  await expect.poll(async () => { const r = (await saved())["renewals/y1"]; return [r.s_meeting?.done, r.s_renewal?.done, r.s_enroll?.done, r.s_decision?.owner]; }).toEqual([true, false, "skip", "t2"]);
  await page.reload(); await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); await show(page, list);
  await expect(box(page, "Hold the renewal meeting")).toBeChecked(); await expect(box(page, "Get the renewal")).not.toBeChecked();
  await expect(step(page, "Get the signed decision").getByRole("combobox")).toHaveValue("t2");
});

test("two people ticking different steps both keep their tick", async ({ open }) => {
  const { page, url, saved } = await open(ALL); await show(page, list);
  const two = await page.context().newPage(); await two.goto(url); await two.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`); await show(two, list);
  await box(page, "Hold the renewal meeting").click(); await expect.poll(async () => (await saved())["renewals/y1"].s_meeting?.done).toBe(true);
  await box(two, "Get the signed decision").click();
  await expect.poll(async () => { const r = (await saved())["renewals/y1"]; return [r.s_meeting?.done, r.s_decision?.done]; }).toEqual([true, true]);
});

test("a scenario copied from last year doesn't tick its step until someone changes it", async ({ open }) => {
  const seed = { ...SEED, ...COPIED_YEAR, "renewals/y2": { id: "y2", yearId: "y2", clientId: "c1", date: inDays(80), createdAt: 1 } };
  seed["years/y2"] = { ...seed["years/y2"], copy: { id: "k1", from: "y1", year: "2027", plans: [], scenario: { from: "s1", id: "n3" }, rows: true, done: true, at: 20 } };
  seed["contribs/n3"] = { ...seed["contribs/n3"], createdAt: 20, updatedAt: 20 };
  const screen = { go: { ...list.go, yearId: "y2" } }, a = await open(seed); await show(a.page, screen);
  await expect(box(a.page, "Run contribution")).not.toBeChecked(); await expect(box(a.page, "Get the renewal")).not.toBeChecked();
  const b = await open({ ...seed, "contribs/n3": { ...seed["contribs/n3"], updatedAt: 30 } }); await show(b.page, screen);
  await expect(box(b.page, "Run contribution")).toBeChecked();
});

test("folders show the next renewal first, and each half opens its own page", async ({ open }) => {
  const { page } = await open(ALL); await show(page, home("folders"));
  await expect(page.locator(".rn-top b")).toHaveText(["Sample Bakery", "Example Dental", "Test Logistics", "Mock Childcare"]);
  await expect(page.locator(".rn-folder").first()).toContainText("45days");
  await page.locator(".rn-stat").first().click(); await expect(page.getByRole("heading", { name: "Renewal checklist" })).toBeVisible();
  await show(page, home("folders")); await page.locator(".rn-top").first().click(); await expect(page.getByText("Choose a plan year.")).toBeVisible();
});

test("the timeline counts the renewals in progress and can show one month", async ({ open }) => {
  const { page } = await open(ALL); await show(page, home("timeline"));
  await expect(page.locator(".rn-tl")).toHaveCount(3);
  await expect(page.locator("#rnm-0 span")).toHaveText("2");
  await page.locator("#rnm-0").click(); await expect(page.locator(".rn-tl")).toHaveCount(2);
  await page.locator("#rnAll").click(); await expect(page.locator(".rn-tl")).toHaveCount(3);
});

test("the to-do list sorts by due date, narrows to a person and lets a tick be undone", async ({ open }) => {
  const { page, saved } = await open(ALL); await show(page, home("todo"));
  await expect(page.locator(".rn-row").first()).toContainText("Get the census"); await expect(page.locator(".rn-row").first()).toContainText("75 days late");
  await page.getByRole("button", { name: /^Marcus/ }).click();
  await expect(page.locator(".rn-list").first()).toContainText("Get the signed decision"); await expect(page.locator(".rn-list").first()).not.toContainText("Get the census");
  const tick = page.getByRole("checkbox", { name: /Get the signed decision, Sample Bakery/ });
  await tick.click(); await expect(tick).toBeChecked(); await expect.poll(async () => (await saved())["renewals/y1"].s_decision?.done).toBe(true);
  await tick.click(); await expect(tick).not.toBeChecked(); await expect.poll(async () => (await saved())["renewals/y1"].s_decision?.done).toBe(false);
  await tick.click(); await page.getByRole("tab", { name: "Folders" }).click(); await page.getByRole("tab", { name: "To-do list" }).click(); await expect(tick).toHaveCount(0);
});

test("your role picks the view you start on, and is remembered", async ({ open }) => {
  const { page } = await open(ALL), tab = n => page.getByRole("tab", { name: n, selected: true });
  await expect(tab("Folders")).toBeVisible();
  await page.getByLabel("My role").selectOption("producer"); await expect(tab("Timeline")).toBeVisible();
  await page.getByLabel("My role").selectOption("associate"); await expect(tab("To-do list")).toBeVisible();
  await expect(page.locator('.rn-chip[aria-pressed="true"]')).toContainText("Account associate");
  await page.waitForTimeout(300); await page.reload(); await expect(tab("To-do list")).toBeVisible(); await expect(page.getByLabel("My role")).toHaveValue("associate");
  await page.getByRole("tab", { name: "Folders" }).click(); await expect(tab("Folders")).toBeVisible();   // still free to look at the others
});

test("team members can be added and removed, and one person in a role gets new clients", async ({ open }) => {
  const { page, saved } = await open(SEED); await page.getByRole("button", { name: "Team" }).click(); const dlg = page.locator("#rnDlg");
  await dlg.getByLabel("Name", { exact: true }).fill("<b>Jo</b>"); await dlg.getByLabel("Role", { exact: true }).selectOption("analyst"); await dlg.getByRole("button", { name: "Add" }).click();
  await expect(dlg.locator(".rn-person b")).toHaveText(["<b>Jo</b>"]); await dlg.getByRole("button", { name: "Close" }).click();
  await show(page, list); await page.getByLabel("Renewal date").fill(inDays(100));
  await expect(step(page, "Collect quotes").getByRole("combobox").locator("option").first()).toHaveText("<b>Jo</b>");
  await expect.poll(async () => Object.keys((await saved())["clients/c1"].team || {})).toEqual(["analyst"]);
  await page.locator("#rnTeam2").click(); await dlg.getByRole("button", { name: /^Remove/ }).click(); await dlg.getByRole("button", { name: /^Confirm/ }).click(); await expect(dlg.locator(".rn-person")).toHaveCount(0);
  await dlg.getByRole("button", { name: "Close" }).click(); await expect(step(page, "Collect quotes").getByRole("combobox").locator("option").first()).toHaveText("Benefit analyst");
});

test("a change that can't be saved is put back and says so", async ({ open }) => {
  const { page } = await open(ALL); await show(page, list);
  await page.evaluate(() => { const real = db.doc; db.doc = p => p.startsWith("renewals/") ? { ...real(p), update: () => Promise.reject(new Error("No edit access.")) } : real(p); });
  await box(page, "Hold the renewal meeting").click();
  await expect(page.locator("#notice")).toContainText("No edit access."); await expect(box(page, "Hold the renewal meeting")).not.toBeChecked();
});

test("removing the date asks first, and deleting a plan year takes its renewal too", async ({ open }) => {
  const { page, saved } = await open(ALL); await show(page, { go: { ...list.go, clientId: "r1", yearId: "ry1" } });
  await page.locator("#rnRemove").click(); expect((await saved())["renewals/ry1"]).toBeTruthy(); await page.locator("#rnRemove").click();
  await expect(page.locator(".rn-step")).toHaveCount(0); await expect.poll(async () => (await saved())["renewals/ry1"]).toBeFalsy();
  await page.evaluate(() => deleteYear("y1")); expect((await saved())["renewals/y1"]).toBeFalsy();
});

// What the chat was told: the workspace JSON at the start of the first question.
const told = asked => JSON.parse(JSON.parse(asked[0]).messages[0].content[0].text.split("Workspace for this conversation (JSON):\n")[1]);
const ask = async page => { await page.getByLabel("Message to Claude").fill("What do I need to do?"); await page.keyboard.press("Enter"); await expect(page.locator("#chatPanel")).toContainText("Here is your list."); };

test("chat knows the steps of the person's role, across clients", async ({ open }) => {
  const { page } = await open(ALL), asked = await claude(page, () => "Here is your list.");
  await page.getByLabel("My role").selectOption("am"); await ask(page);
  const mine = told(asked).my_renewal_steps;
  expect(mine.who).toContain("Account manager"); expect(mine.late).toBe(1); expect(mine.clients_without_a_renewal_date).toEqual(["Mock Childcare"]);
  expect(mine.steps[0]).toMatchObject({ client: "Example Dental", step: "Get the renewal from the carrier", due: inDays(-5), days_late: 5 });
  expect(new Set(mine.steps.map(s => s.client)).size).toBe(3); expect(mine.steps.map(s => s.step)).not.toContain("Get the census");
});

test("picking your name narrows the list to your own steps, and chat still knows after a reload", async ({ open }) => {
  const { page } = await open(ALL), asked = await claude(page, () => "Here is your list.");
  await page.getByLabel("My role").selectOption({ label: "Marcus, account manager" });
  await expect(page.getByRole("tab", { name: "Folders", selected: true })).toBeVisible();
  await page.waitForTimeout(300); await page.reload(); await expect(page.getByLabel("My role")).toHaveValue("p:t1");
  await page.getByRole("tab", { name: "To-do list" }).click(); await expect(page.locator('.rn-chip[aria-pressed="true"]')).toContainText("Marcus");
  await show(page, list); await ask(page);   // from inside a plan year too
  const mine = told(asked).my_renewal_steps;
  expect(mine.who).toBe("Marcus (Account manager)"); expect(new Set(mine.steps.map(s => s.client))).toEqual(new Set(["Sample Bakery"])); expect(mine.steps.every(s => s.has_it === "Marcus")).toBe(true);
});

test("without a role chat is told to ask, and can look up a role, a person or one client", async ({ open }) => {
  const { page } = await open(ALL);
  const look = (whose, client) => page.evaluate(a => { try { return Renewals.steps(...a); } catch (e) { return { error: e.message }; } }, [whose, client]);
  expect(await look("me")).toMatchObject({ who: "unknown", team: ["Elena", "Marcus"] });
  expect((await look("Producer")).steps.map(s => s.step)).toEqual(Array(3).fill("Hold the renewal meeting"));
  expect((await look("marcus")).open_steps).toBe(2);
  expect(new Set((await look("everyone", "test logistics")).steps.map(s => s.client))).toEqual(new Set(["Test Logistics"]));
  expect((await look("Nobody")).error).toContain("Elena, Marcus"); expect((await look("everyone", "Nowhere")).error).toContain("Nowhere");
  const run = await chat(page); expect(JSON.parse(await run("get_renewal_steps", { whose: "Account associate" })).who).toContain("Account associate");   // with no plan year open
});

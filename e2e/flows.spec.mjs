// Whole jobs, done the way a person does them.
import { test, expect, SEED } from "./fixtures.mjs";
import { SCREENS, show } from "./screens.mjs";

test("add a client, a plan year and a plan by hand, and find them after a reload", async ({ open }) => {
  const { page, saved } = await open();
  await page.locator("#app").getByRole("button", { name: "New client" }).click();
  await page.getByLabel("New client name").fill("Sample Hardware");
  await page.keyboard.press("Enter");
  await expect(page.locator("#app h1")).toHaveText("Sample Hardware");
  await page.locator("#app").getByRole("button", { name: "Add plan year" }).click();
  await page.getByRole("textbox", { name: "Plan year" }).fill("2027");
  await page.keyboard.press("Enter");
  await expect(page.locator("#app h1")).toContainText("2027");
  await page.locator("#app").getByRole("button", { name: /^Benefit summaries/ }).click();
  await page.locator("#app").getByRole("button", { name: /by hand/ }).click();
  await page.getByLabel("Plan name").fill("Bronze HMO");
  await page.locator("#p0-ded_ind-inn").fill("$6,500");
  await page.locator("#saveBtn").click();
  await expect(page.locator("table.cmp.net")).toContainText("$6,500");
  await page.reload();
  await page.locator("#app").getByRole("button", { name: /^Sample Hardware/ }).click();
  await expect(page.locator("#yearList")).toContainText("1 benefit summary plan");
  expect(Object.values(await saved()).find(d => d.planName === "Bronze HMO").benefits.ded_ind.inn.value).toBe("$6,500");
});

test("leaving an unsaved review warns first", async ({ open }) => {
  const { page } = await open(SEED);
  await show(page, SCREENS.find(s => s.name === "review a plan"));
  const leave = page.locator("#crumbs").getByRole("button", { name: "Clients" });
  await leave.click();
  await expect(page.locator("#notice")).toContainText("isn't saved yet");
  await expect(page.locator("#saveBtn")).toBeVisible();
  await leave.click();
  await expect(page.locator("#app h1")).toHaveText("Clients");
});

test("deleting a plan year asks first, then removes everything in it and nothing else", async ({ open }) => {
  const other = { "years/y2": { id: "y2", clientId: "c1", year: "2026", createdAt: 1 }, "clients/c2": { id: "c2", name: "Other Client", createdAt: 9 } };
  for (const [from, to] of [["plans/p1", "plans/k1"], ["contribs/s1", "contribs/k2"], ["mkgroups/g1", "mkgroups/k3"], ["oedocs/d1", "oedocs/k4"]]) other[to] = { ...SEED[from], id: to.split("/")[1], yearId: "y2" };
  const { page, saved } = await open({ ...SEED, ...other });
  await show(page, SCREENS.find(s => s.name === "plan year"));
  const trash = page.locator('#nav [data-act="del-year"][data-id="y1"]');
  await trash.hover(); await trash.click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  expect(Object.keys(await saved())).toContain("years/y1");
  await trash.hover(); await trash.click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete plan year" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(async () => Object.keys(await saved()).filter(k => !k.startsWith("data/users/")).sort()).toEqual(["clients/c1", ...Object.keys(other)].sort());
});

test("saved text shows as text and never runs as code", async ({ open }) => {
  // Breaks out of an attribute as well as out of ordinary text, in every field people or Claude can fill in.
  const evil = `"><img src=x onerror=window.ran=1>`, evilSeed = more => { const seed = structuredClone({ ...SEED, ...more }); fill(seed); return seed; }, typed = ["name", "year", "planName", "carrier", "title", "sub", "text", "value", "quote", "sourceFile", "industry", "fileYear"];
  function fill(o) { for (const k in o) if (o[k] && typeof o[k] === "object") fill(o[k]); else if (typeof o[k] === "string" && typed.includes(k)) o[k] = evil; }
  for (const screen of SCREENS) {
    const { page, close } = await open(evilSeed(screen.seed));
    await show(page, screen);
    expect(await page.evaluate(() => [window.ran, document.querySelectorAll('img[src="x"]').length]), screen.name).toEqual([undefined, 0]);
    await close();
  }
});

test("the dark setting is remembered", async ({ open }) => {
  const { page } = await open(SEED);
  await page.getByRole("button", { name: "Dark" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-app-theme", "dark");
});

test("on a phone the client list opens from the menu button", async ({ open }) => {
  const { page } = await open(SEED);
  await page.setViewportSize({ width: 390, height: 800 });
  const item = page.locator("#nav").getByRole("button", { name: "Sample Bakery", exact: true });
  await expect(item).not.toBeInViewport();
  await page.getByRole("button", { name: "Show clients" }).click();
  await expect(item).toBeInViewport();
  await item.click();
  await expect(page.locator("#app h1")).toHaveText("Sample Bakery");
});

test("on a phone the chat opens and closes", async ({ open }) => {
  const { page } = await open(SEED);
  await page.setViewportSize({ width: 390, height: 800 }); await page.reload();
  const message = page.getByLabel("Message to Claude");
  await expect(message).not.toBeInViewport();
  await page.getByRole("button", { name: "Ask Claude" }).click();
  await expect(message).toBeInViewport();
  await page.getByRole("button", { name: "Close chat" }).click();
  await expect(message).not.toBeInViewport();
});

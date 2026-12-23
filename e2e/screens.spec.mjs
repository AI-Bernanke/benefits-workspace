// Every screen opens without errors, fits its width, and is photographed in test-results/screens.
import { test, expect, SEED } from "./fixtures.mjs";
import { SCREENS, show } from "./screens.mjs";

for (const screen of SCREENS) test(`${screen.name} opens and fits`, async ({ open }, info) => {
  const { page } = await open({ ...SEED, ...screen.seed }), main = page.locator(screen.area || "#app");
  await show(page, screen);
  if (screen.heading) await expect(main.getByRole("heading", { name: screen.heading, exact: true }).first()).toBeVisible();
  await expect(main.getByRole("button").first()).toBeVisible();
  await expect(main).not.toContainText("Loading");
  await page.screenshot({ path: `test-results/screens/${info.project.name}-${screen.name.replaceAll(" ", "-")}.png`, fullPage: true, animations: "disabled" });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, "The page should not scroll sideways").toBeLessThanOrEqual(1);
});

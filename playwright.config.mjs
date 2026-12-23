// Browser tests. Each test starts its own copy of the local server on a throwaway data folder, so dev/data and .env are never touched.
import { defineConfig, devices } from "@playwright/test";

const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1360, height: 900 } };
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 45000,
  expect: { timeout: 7000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: { trace: "retain-on-failure", actionTimeout: 8000 },
  projects: [
    { name: "light", use: { ...desktop, colorScheme: "light" } },
    // Behavior is the same in every look, so only the screen checks repeat in dark mode and on a phone.
    { name: "dark", testMatch: "screens.spec.mjs", use: { ...desktop, colorScheme: "dark" } },
    { name: "phone", testMatch: "screens.spec.mjs", use: { ...devices["Pixel 7"], colorScheme: "light" } },
  ],
});

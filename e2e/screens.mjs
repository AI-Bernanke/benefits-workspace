// Every screen that opens without an answer from Claude or an uploaded file. Add new ones here: the screen and button checks pick them up on their own.
// `go` is the app's own navigation. `then` is a button in the main area to press after it, for screens that need one.
// `heading` proves the right screen opened. `quiet` marks a screen with nothing to press until someone types or picks a file.
const at = { clientId: "c1", yearId: "y1" }, year = section => ({ view: "year", ...at, section });
export const SCREENS = [
  { name: "clients", heading: "Clients", go: { view: "clients" } },
  { name: "client", heading: "Sample Bakery", go: { view: "client", clientId: "c1" } },
  { name: "plan year", heading: "Sample Bakery 2027", go: { view: "yearhome", ...at } },
  { name: "benefit summaries", heading: "Benefit summaries", go: year("summaries") },
  { name: "upload a summary", heading: "Upload a benefit summary", go: { view: "upload", ...at, section: "summaries" } },
  { name: "review a plan", heading: "Edit plan", go: year("summaries"), then: '[data-act="edit-plan"]' },
  { name: "contributions", heading: "Contribution analysis", go: year("contributions") },
  { name: "census", heading: "Census", go: year("census") },
  { name: "upload a census", go: year("census"), then: '[data-act="cx-upload"]', quiet: true },
  { name: "marketing", heading: "Marketing", go: year("marketing") },
  { name: "upload a proposed plan", heading: "Upload a proposed plan", go: year("marketing"), then: '[data-act="mk-upload"]' },
  { name: "benchmarking", heading: "Benchmarking", go: year("benchmark") },
  { name: "enrollment guides", heading: "Enrollment guides", go: year("guides") },
  { name: "new guide", heading: "New enrollment guide", go: year("guides"), then: '[data-act="oe-new"]' },
  { name: "guide editor", go: year("guides"), then: '[data-act="oe-open"]' },
  { name: "enrollment presentations", heading: "Enrollment presentations", go: year("decks") },
  { name: "rules for all clients", heading: "Rules for all clients", go: { view: "rules", rulesScope: "global" }, quiet: true },
  { name: "client rules", heading: "Rules for Sample Bakery", go: { view: "rules", rulesScope: "client", clientId: "c1" } },
  { name: "plan year rules", heading: "Rules for Sample Bakery 2027", go: { view: "rules", rulesScope: "year", ...at } },
  { name: "contract compare", heading: "Contract compare", go: { view: "tools", tool: "contracts" } },
  { name: "contract rules", heading: "Contract compare", go: { view: "tools", tool: "contracts" }, then: '[data-act="cr-root"][data-id="rules"]' },
  { name: "designer studio", heading: "Designer Studio", go: { view: "tools", tool: "studio" } },
  { name: "design editor", go: { view: "tools", tool: "studio" }, then: '[data-act="ds-open"]' },
];
export async function show(page, screen) {
  await page.evaluate(`go(${JSON.stringify(screen.go)})`);
  if (screen.then) await page.locator(`#app ${screen.then}`).first().click();
  await page.evaluate(() => document.fonts.ready);
}

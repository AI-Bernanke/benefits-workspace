// Every screen that opens without an answer from Claude or an uploaded file. Add new ones here: the screen and button checks pick them up on their own.
// `go` is the app's own navigation. `then` is a button in the main area to press after it, for screens that need one.
// `seed` holds records it needs besides SEED, `run` is code for a screen only Claude's answer leads to, and `area` is where it draws when that isn't the main area.
// `heading` proves the right screen opened. `quiet` marks a screen with nothing to press until someone types or picks a file.
import { RENEWALS, EMPTY_YEAR, COPIED_YEAR, STOPPED_YEAR } from "./fixtures.mjs";
const at2 = { clientId: "c1", yearId: "y2" }, renewal = `openDraft({sourceFile:"renewal.pdf", plans:["Gold PPO 1750", "Bronze HDHP"].map(planName => Object.assign(blankPlan("renewal.pdf", "PPO", layoutFor("y2")), {planName, fromPdf:true}))})`;
const at = { clientId: "c1", yearId: "y1" }, year = section => ({ view: "year", ...at, section });
export const SCREENS = [
  { name: "clients", heading: "Clients", go: { view: "clients" } },
  { name: "client folders", heading: "Clients", seed: RENEWALS, go: { view: "clients", home: "folders" } },
  { name: "renewal timeline", heading: "Clients", seed: RENEWALS, go: { view: "clients", home: "timeline" } },
  { name: "to-do list", heading: "Clients", seed: RENEWALS, go: { view: "clients", home: "todo" } },
  { name: "team", heading: "Your team", seed: RENEWALS, go: { view: "clients" }, then: '[data-act="rn-team"]', area: "#rnDlg" },
  { name: "renewal checklist", heading: "Renewal checklist", seed: RENEWALS, go: year("renewal") },
  { name: "client", heading: "Sample Bakery", go: { view: "client", clientId: "c1" } },
  { name: "plan year", heading: "Sample Bakery 2027", go: { view: "yearhome", ...at } },
  { name: "empty plan year", heading: "Sample Bakery 2028", seed: EMPTY_YEAR, go: { view: "yearhome", ...at2 } },
  { name: "start from last year", heading: "Start from an earlier plan year", seed: EMPTY_YEAR, go: { view: "yearhome", ...at2 }, then: '[data-act="sy-open"]', area: "#syDlg" },
  { name: "copied plan year", heading: "Sample Bakery 2028", seed: COPIED_YEAR, go: { view: "yearhome", ...at2 } },
  { name: "unfinished copy", heading: "Sample Bakery 2028", seed: STOPPED_YEAR, go: { view: "yearhome", ...at2 } },
  { name: "copied plans", heading: "Benefit summaries", seed: COPIED_YEAR, go: { view: "year", ...at2, section: "summaries" } },
  { name: "edit a copied plan", heading: "Edit plan", seed: COPIED_YEAR, go: { view: "year", ...at2, section: "summaries" }, then: '[data-act="edit-plan"]' },
  { name: "match a renewal", heading: "Review extraction", seed: COPIED_YEAR, go: { view: "upload", ...at2, section: "summaries" }, run: renewal },
  { name: "new guide from copied plans", heading: "New enrollment guide", seed: COPIED_YEAR, go: { view: "year", ...at2, section: "guides" }, then: '[data-act="oe-new"]' },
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
  if (screen.run) await page.evaluate(screen.run);
  if (screen.then) await page.locator(`#app ${screen.then}`).first().click();
  await page.evaluate(() => document.fonts.ready);
}

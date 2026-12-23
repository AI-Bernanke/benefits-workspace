// Presses one of every kind of button on every screen, each in a fresh copy of the app. A button that changes nothing is a failure.
import { test, expect, SEED } from "./fixtures.mjs";
import { SCREENS, show } from "./screens.mjs";

// Everything a person could notice after a press.
const look = page => page.evaluate(() => JSON.stringify([
  document.body.className, document.body.innerHTML, scrollY, document.activeElement?.id, document.querySelectorAll("dialog[open]").length,
  document.documentElement.getAttribute("data-app-theme"), [...document.querySelectorAll("input,textarea,select")].map(x => x.type === "checkbox" ? x.checked : x.value),
]));
// Waits until the page has stopped changing by itself, and returns how it looks then.
async function settled(page) {
  let last = await look(page);
  for (let i = 0, same = 0; i < 40 && same < 4; i++) { await page.waitForTimeout(50); const now = await look(page); same = now === last ? same + 1 : 0; last = now; }
  return last;
}
// Buttons a press should change something on. The tab or page you are already on is left out: pressing it rightly does nothing.
const LIVE = `button:visible:enabled:not([aria-selected="true"]):not([aria-current]):not([aria-pressed="true"])`;
// One selector per kind of button showing in one part of the page: by action, or by ID, label or words when it has no action.
const kinds = (page, area) => page.locator(`${area} ${LIVE}`).evaluateAll(all => [...new Set(all.map(b => {
  const s = JSON.stringify, label = b.getAttribute("aria-label");
  return b.dataset.act ? `[data-act=${s(b.dataset.act)}]` + (b.dataset.sec ? `[data-sec=${s(b.dataset.sec)}]` : "") : b.id ? `[id=${s(b.id)}]` : b.dataset.themeSet ? `[data-theme-set=${s(b.dataset.themeSet)}]` : label ? `[aria-label=${s(label)}]` : `:text-is(${s(b.textContent.trim())})`;
}))]);

async function pressAll(open, screen, area) {
  const first = await open({ ...SEED, ...screen.seed }); await show(first.page, screen); await settled(first.page);
  const list = await kinds(first.page, area), dead = []; await first.close();
  expect(list.length > 0, `Whether "${screen.name}" has buttons to press in ${area}`).toBe(!screen.quiet);
  for (const button of list) await test.step(`press ${button}`, async () => {
    const { page, problems, close } = await open({ ...SEED, ...screen.seed }), had = problems.length; await show(page, screen); await settled(page);
    const target = page.locator(`${area} ${LIVE}${button}`).first(), box = target.locator("xpath=self::button[@type='submit']/ancestor::form[1]").locator("input[type=text],input:not([type]),textarea").first();
    if (await box.count() && !(await box.inputValue())) await box.fill("Sample");   // a form's button rightly does nothing while the form is empty
    // Scroll to the button and put the focus on it first, so none of those can pass for a result of the press.
    await expect(async () => { await target.scrollIntoViewIfNeeded({ timeout: 1000 }); await target.hover({ timeout: 1000 }); await target.focus({ timeout: 1000 }); }).toPass({ timeout: 8000 });
    const before = await settled(page);
    let acted = false; const yes = () => { acted = true; };
    page.on("filechooser", yes); page.on("download", yes);
    page.on("request", r => { if (["PUT", "POST"].includes(r.method())) yes(); });   // saving or asking Claude counts, even when the screen ends up the same
    await target.click();
    const worked = await expect.poll(async () => acted || (await look(page)) !== before, { timeout: 4000 }).toBe(true).then(() => true, () => false);
    if (!worked) dead.push(`${button} does nothing`);
    // An error message is a change, but not a working button. These two are right: Claude is off, and the sample form is only part filled.
    const bad = (await page.locator(".notice.bad:visible,.dlg-err:visible").allInnerTexts()).filter(m => !/permission to ask Claude|Describe the look you want/.test(m));
    if (bad.length) dead.push(`${button} shows an error: ${bad.join("; ")}`);
    if (problems.length > had) dead.push(`${button}: ${problems.slice(had).join("; ")}`);
    await close();
  });
  expect(dead, `Buttons on "${screen.name}" that failed`).toEqual([]);
}

test.describe.configure({ timeout: 150000 });   // each test opens the app once per button, which takes a while on a slow computer
const HOME = SCREENS.find(s => s.name === "plan year");
for (const screen of SCREENS) test(`every button works on ${screen.name}`, async ({ open }) => { await pressAll(open, screen, screen.area || "#app"); });
for (const [name, area] of [["sidebar", "#nav"], ["header", "#top"], ["chat panel", "#chatPanel"]]) test(`every button works in the ${name}`, async ({ open }) => { await pressAll(open, HOME, area); });

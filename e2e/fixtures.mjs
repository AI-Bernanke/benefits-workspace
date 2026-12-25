// What every browser test shares: a private server, made-up data, and a watch for page errors and calls to other sites.
import { test as base, expect } from "@playwright/test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "../dev/server.mjs";

// Made-up records only. Never put real client or employee data here.
const cell = (value, page = 1) => ({ value, page, quote: value });
const plan = (id, planName, carrier, planType, ded, rate, createdAt) => ({
  id, clientId: "c1", yearId: "y1", planName, carrier, planType, sourceFile: "sample.pdf", createdAt, updatedAt: createdAt,
  columns: [{ id: "inn", name: "In-network" }, { id: "oon", name: "Out-of-network" }],
  benefits: { ded_ind: { inn: cell(ded), oon: cell("$5,000") }, ded_fam: { inn: cell("$3,000"), oon: cell("$10,000") }, pcp: { inn: cell("$25 copay", 2), oon: cell("40%", 2) } },
  tierCount: 4, rates: { EE: rate, ES: rate * 2, EC: rate * 1.8, FAM: rate * 3 }, enroll: { EE: 20, ES: 5, EC: 4, FAM: 8 },
});
export const SEED = {
  "clients/c1": { id: "c1", name: "Sample Bakery", createdAt: 1, profile: { state: "OH", employees: 60, industry: "Retail" } },
  "years/y1": { id: "y1", clientId: "c1", year: "2027", createdAt: 2 },
  "plans/p1": plan("p1", "Gold PPO 1500", "Sample Health", "PPO", "$1,500", 600, 3),
  "plans/p2": plan("p2", "Silver PPO 3000", "Sample Health", "PPO", "$3,000", 480, 4),
  "contribs/s1": { id: "s1", yearId: "y1", clientId: "c1", name: "Current", slots: { p1: { method: "split", vals: { split: { ee: 80, dep: 50 } } } }, createdAt: 5 },
  "mkgroups/g1": { id: "g1", yearId: "y1", clientId: "c1", name: "Renewal options", current: {}, createdAt: 6 },
  "plans/o1": { ...plan("o1", "Gold PPO 2000", "Example Mutual", "PPO", "$2,000", 560, 7), role: "option", groupId: "g1" },
  "oedocs/d1": {
    id: "d1", type: "guide", clientId: "c1", yearId: "y1", name: "Sample Bakery 2027 benefits guide", lang: "en", details: {}, opt: { covs: ["medical"], sid: "s1" }, ok: [], createdAt: 8, updatedAt: 8,
    pages: [
      { id: "cover", layout: "cover", title: "Your 2027 benefits", sub: "Sample Bakery" },
      { id: "start", layout: "content", title: "Getting started", sub: "", blocks: [{ type: "text", title: "", text: "Read this guide, then choose your plans." }, { type: "cards", items: [{ title: "Compare", text: "Look at both plans." }, { title: "Choose", text: "Pick the one that suits you." }] }] },
      { id: "back", layout: "back", title: "Questions?", sub: "[HR contact name, phone and email]" },
    ],
  },
};
// The year after, still empty, and the same year once it was started from 2027. Screens that need one add it to SEED.
export const EMPTY_YEAR = { "years/y2": { id: "y2", clientId: "c1", year: "2028", createdAt: 20 } };
const copied = (id, src) => ({
  ...structuredClone(src), id, yearId: "y2", createdAt: src.createdAt + 20, rates: {}, enroll: {},
  benefits: Object.fromEntries(Object.entries(src.benefits).map(([k, row]) => [k, Object.fromEntries(Object.entries(row).map(([c, e]) => [c, { ...e, year: "2027" }]))])),
  from: { yearId: "y1", year: "2027", planId: src.id, coverage: "medical", rates: src.rates, tierCount: 4, checked: false, fileYear: "2027" },
});
export const COPIED_YEAR = { ...EMPTY_YEAR, "plans/n1": copied("n1", SEED["plans/p1"]), "plans/n2": copied("n2", SEED["plans/p2"]), "contribs/n3": { ...SEED["contribs/s1"], id: "n3", yearId: "y2", slots: { n1: SEED["contribs/s1"].slots.p1 } } };
// The same copy when it stopped after the first plan.
export const STOPPED_YEAR = { ...COPIED_YEAR, "years/y2": { ...EMPTY_YEAR["years/y2"], copy: { id: "k1", from: "y1", year: "2027", plans: [{ from: "p1", id: "n1" }, { from: "p2", id: "n2" }], scenario: { from: "s1", id: "n3" }, rows: true, done: false, at: 20 } } };
delete STOPPED_YEAR["plans/n2"]; delete STOPPED_YEAR["contribs/n3"];

// Renewals at different points, with dates counted from today so the same steps are late whenever the tests run.
export const inDays = n => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + n)).toISOString().slice(0, 10); };
const other = (n, name, days, extra = {}) => ({
  [`clients/r${n}`]: { id: `r${n}`, name, createdAt: 30 + n }, [`years/ry${n}`]: { id: `ry${n}`, clientId: `r${n}`, year: "2027", createdAt: 40 + n },
  ...(days == null ? {} : { [`renewals/ry${n}`]: { id: `ry${n}`, yearId: `ry${n}`, clientId: `r${n}`, date: inDays(days), createdAt: 50 + n, ...extra } }),
});
export const RENEWALS = {
  "team/t1": { id: "t1", name: "Marcus", role: "am", createdAt: 21 }, "team/t2": { id: "t2", name: "Elena", role: "associate", createdAt: 22 },
  "clients/c1": { ...SEED["clients/c1"], team: { am: "t1" } },
  "renewals/y1": { id: "y1", yearId: "y1", clientId: "c1", date: inDays(45), createdAt: 23 },
  ...other(1, "Example Dental", 85, { s_census: { done: true, owner: null, at: 1, by: null } }), ...other(2, "Test Logistics", 200), ...other(3, "Mock Childcare", null),
};

// Opens fresh copies of the app: `const { page, saved } = await open(SEED)`. `saved()` reads what is on disk through the server.
export const test = base.extend({
  open: async ({ browser, contextOptions }, use) => {
    const cleanups = [], problems = [];
    await use(async (seed = {}) => {
      const dataDir = await mkdtemp(path.join(tmpdir(), "benefits-e2e-"));
      await writeFile(path.join(dataDir, "db.json"), JSON.stringify(seed));
      const server = await createServer({ dataDir, env: {}, envFile: path.join(dataDir, ".env") });
      await new Promise(r => server.listen(0, "127.0.0.1", r));
      const url = `http://127.0.0.1:${server.address().port}`, context = await browser.newContext(contextOptions), page = await context.newPage();
      page.on("pageerror", e => problems.push(`Page error: ${e.message}`));
      // Tests run with Claude off, so the server turning down a request to it is expected.
      page.on("console", m => { if (m.type() === "error" && !m.location().url.endsWith("/api/sample")) problems.push(`Console error: ${m.text()}`); });
      // Watches every tab, and stops the call before it leaves this computer.
      await context.route(u => /^https?:/.test(u.href) && !u.href.startsWith(url), r => r.abort());
      context.on("request", r => { if (/^https?:/.test(r.url()) && !r.url().startsWith(url)) problems.push(`Contacted another site: ${r.url()}`); });
      const close = async () => { await context.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }); };
      cleanups.push(close);
      await page.goto(url);
      // Each kind of record redraws the screen as it arrives, so wait for all of them.
      await page.waitForFunction(`dbState === "ready" && Object.values(loaded).every(Boolean)`);
      return {
        page, url, problems,
        saved: async () => (await fetch(url + "/api/db", { headers: { "x-benefits-local": "1" } })).json(),
        close: async () => { cleanups.splice(cleanups.indexOf(close), 1); await close(); },
      };
    });
    for (const c of cleanups) await c();
    expect(problems, "The page should run without errors and contact no other site").toEqual([]);
  },
});
export { expect };

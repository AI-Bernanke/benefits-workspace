# Benefits workspace

A web app for employee benefits brokerage teams: analysts, account managers, account executives, producers. The people using it know benefits, not software. Favor plain words, few buttons, and work they can check.

Plain HTML, CSS and JavaScript. No framework, no build step, nothing to install. People run their own copy in one of two ways: on the local server in `dev/`, or as a private artifact in their own Claude account. There is no shared server, and there must not be one: each person's data stays in their own copy.

This is 0.01 Alpha, a public MIT-licensed project. Never commit client or employee data, API keys or a link to anyone's own artifact.

## Commands

- `npm start`: local copy at http://localhost:5173, data in `dev/data` (git-ignored)
- `npm test`: every script parses, `index.html` loads every file, and the local server behaves
- `npm run test:e2e`: opens the screens in light, dark and phone width, presses their buttons, and runs whole jobs in a real browser. Some jobs upload made-up files, and a stand-in plays Claude's answers, so passing says nothing about how good real answers are. Once per computer: `npm ci && npx playwright install chromium`
- `npm run bundle`: one-file build in `dist/` for the Claude version
- `npm run package`: both downloads, as zip files in `dist/`

## Files

`app/` is the whole product. Scripts are classic scripts that share one global scope, loaded in the order listed in `index.html`. Each file opens with a comment saying what it owns and what it stores; read that first.

| File | Owns |
|---|---|
| `index.html` | Page shell, global `state` and `data`, navigation (`go`), sidebar (`renderNav`), benefit summary extraction, review and grid, plan year delete, live data subscriptions (`connect`) |
| `coverage.js` | Coverage types, their rows and pricing basis; `extractPlans`; rows added by rules (`ruleRows`) |
| `premium.js` | Enrollment, rates, premium; benefit summary Excel export |
| `census.js` | Census reading, cleaning plan, review, export |
| `contrib.js` | Contribution scenarios |
| `marketing.js` | Proposed plans against current |
| `marketdata.js`, `bench.js` | Built-in federal data; benchmarking |
| `redline.js`, `contracts.js` | Contract engine; Contract compare screens and rules |
| `design.js`, `studio.js` | Page layout and PowerPoint engine; organization brand (`Brand`) and Designer Studio (`Studio`) |
| `oe.js` | Enrollment guides and presentations (`OE`) |
| `startyear.js` | Starting an empty plan year from an earlier one; copied plans still to check; replacing one from a PDF |
| `renewals.js` | Renewal dates, steps, owners and team; the Folders, Timeline and To-do list views on the Clients page; the role picker |
| `rules.js` | Plain-English rules files the team writes for Claude |
| `chat.js` | Chat panel, saved chats, and the tools Claude can call |
| `vendor/` | Libraries and fonts, unedited, with their licenses |
| `theme.css`, `base.css`, others | Tokens for light and dark, shared styles, one stylesheet per tool |

Each tool is a module that returns `panel`, `click`, `guard` (a message when leaving would lose work) and `reset`. Buttons carry `data-act`; one click handler in `index.html` offers the action to each module in turn. An action that leaves the screen must be in the `leaving` list there, or unsaved work is lost without a warning.

## The runtime

The app reaches the platform only through `await window.claude?.use?.(name)`, which gives `null` when unavailable. Handle `null` every time.

- `db`: documents at even paths (`plans/<id>`), collections at odd ones; `get`, `set`, `update`, `delete`, `where`, `onSnapshot`. Snapshot data is frozen, so copy before editing. A record can be at most 256 KB.
- `sample(input, opts)` and `sample.json(...)`: ask Claude. Pass `cache:false` when a repeat must give a new answer. A tool description can be at most 1 KB and its schema 4 KB. Check `sample.limits()` before sending images or tools.
- `assets.upload(blob)` gives `{id}`, served at `/_blob/<id>`.
- `downloads.save({filename, data})`: the only way to save a file on claude.ai. Links to `blob:` addresses are blocked there.
- `user`: `id()`, `canEdit()`, `profiles(ids)`.

`dev/runtime.js` imitates these locally and `dev/server.mjs` backs them. If the app starts using something new from the platform, add it to both. Passing locally doesn't prove it works on claude.ai.

The app must not load anything from another site. Libraries and fonts go in `app/vendor`, and the local server's content policy blocks the rest. Open PDFs with `isEvalSupported:false`.

## Data

| Path | Holds |
|---|---|
| `clients/<id>` | Name, `profile` (state, employees, industry), `brand`, `team` (who fills each role) |
| `years/<id>` | `clientId`, `year` (free text), `contrib`, `bench`, `oe` settings, `coverages` (tabs added). `copy`: what was copied from an earlier year, and whether it finished |
| `plans/<id>` | A plan: coverage, columns, `benefits[row][column] = {value, page, quote, year}` (`year` only when the page and quote are from an earlier year's PDF), rates, enrollment. `role:"option"` means a proposed plan in Marketing. `from` means it was copied from an earlier year: last year's rates (shown, never added up) and whether it has been checked |
| `layouts/<yearId>` or `<yearId>_<coverage>` | Sections and rows for one coverage in one year |
| `censuses/<id>`, `censusrows/<id>` | Census summary and its rows in pieces |
| `mkgroups`, `mkcompare` | Marketing groups and better/worse verdicts |
| `contribs/<id>` | Contribution scenarios |
| `market/<id>` | Uploaded market data |
| `contracts`, `contracttext`, `ctrules` | Contract comparisons, contract text in pieces, contract rules |
| `renewals/<yearId>` | Renewal date, and one field for each step someone has touched. Steps the app can see for itself (a census, rates, a guide) are worked out, not saved |
| `team/<id>` | Name and role of people steps are given to. Labels only: they give nobody access |
| `designs/<id>`, `brand/brokerage` | Saved looks; the organization's logo, colors and default design |
| `oedocs/<id>` | Guides and presentations |
| `rules/global`, `rules/c_<clientId>`, `rules/y_<yearId>` | Rules files |
| `data/users/<id>` and `.../lists/chats` | One person's chat messages and list of chats; private to them |
| `data/users/<id>/lists/state/home` | One person's role, and their name on the team list if they picked it. It sets the view they start on and whose steps chat lists; private to them |

Real data already exists in these shapes. Keep reading old records when a shape changes. When adding something under a plan year, delete it in `deleteYear` too.

Change a saved plan only through `saveGrid` (rates, counts and the choices around them) or `planWrite` (anything else), both in `index.html`. They keep the writes to one plan in order. Without them, on a slow database, an edit can put back an old rate, or a rate can undo an edit.

## Rules that must hold

- **SSNs are never saved.** The census tool uses them in memory to match dependents, and masks them before anything goes to Claude. `test/census.test.mjs` covers this; add a case when you find a new way of writing them.
- **Claude never supplies numbers.** Plan values carry a page and quote. Benefit and cost tables in guides are built from saved plans. Figures that don't match saved data are flagged. Market figures come only from the built-in or uploaded data.
- **Extracted values are reviewed before saving.** Chat changes to saved data show a card with Undo.
- **Built-in market data is US federal only** (MEPS, BLS). Don't add KFF or other licensed data.
- **Legal notices are drafts.** They are plain-English versions of the Department of Labor models. Keep saying that compliance must review them.
- **Escape everything** that comes from a file, Claude or the database with `esc()` before it goes into HTML.
- **Deleting asks first**, and trash cans show only on hover.

## How it should behave

- Rules sit at the top of the client tree. Menus of tools list tools only.
- Everyday tools belong inside a plan year. Occasional ones go under Tools in the sidebar. Chats are below that.
- The chat works from any screen. If a request needs a plan year and it isn't clear which, it asks with buttons. It never tells people to open one first.
- Designer Studio applies to the whole organization: its logo and colors go on every guide and presentation. A client's logo is optional and sits beside it; a client's colors are used only when turned on for that client.
- Network columns (in and out of network) are columns, not rows. Medical plans are split into tabs by type.
- Light and dark modes must both work. The dark theme is neutral, not green.

## Writing in the app

Plain, short, sentence case. Say what happened and what to do next. No jargon, no exclamation points, no all-caps labels.

## Tests and merging

- Browser tests live in `e2e/`. Each one starts its own server on made-up data, so they never touch `dev/data`. A new screen goes in the list in `e2e/screens.mjs`.
- `main` takes pull requests only, once GitHub's `Tests` and `Browser tests` checks pass.
- Playwright is the only npm package, and only for tests. The app itself still installs nothing.

## Checking a change

1. `npm test` and `npm run test:e2e`
2. `npm start`, then use the screen you changed in light and dark, with the chat open and closed, and at phone width.
3. For anything that asks Claude, try it with a real key and a real document.

Not yet proven with real files: contract compare on carrier contracts, uploaded market data, and exported guides opened in PowerPoint itself.

## Setting up or updating someone's artifact

Run `npm test && npm run bundle`, then follow `claude-version/CLAUDE.md` with `dist/benefits-workspace.html`. For an update, people can also edit their artifact from inside claude.ai, so read the live version first and carry over anything that isn't in `app/`. Never create a new artifact for an update: the database belongs to the old one.

## Making a release

1. Change the version in `package.json` and the README.
2. `npm test && npm run package`
3. Try both zip files from a fresh folder.
4. Attach them to a GitHub release, marked as a pre-release while this is an alpha.

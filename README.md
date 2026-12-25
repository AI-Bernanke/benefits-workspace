# Benefits workspace

A workspace for employee benefits teams. See which clients renew next as folders, a timeline or a to-do list. Clients hold plan years, and each plan year has a renewal checklist, benefit summaries, contribution analysis, census, marketing, benchmarking, enrollment guides and enrollment presentations. Contract compare and Designer Studio sit under Tools, and a chat with Claude works across all of it.

**This is 0.01 Alpha, a very early version.** Expect rough edges. Start with sample or de-identified files, and check every number before it goes to a client.

There is no shared server. Everyone runs their own copy, on their own computer or in their own Claude account, and nobody else can see their data, including the people who make this.

## Pick a version

| | Local version | Claude version |
|---|---|---|
| Runs | On your computer, in your browser | In your Claude account, as a private artifact |
| You need | [Node.js](https://nodejs.org) 20.12 or later | A Claude account, and Claude Code or the Claude desktop app |
| Your data is kept | In the `dev/data` folder on your computer | In your artifact, on claude.ai |
| AI features | Your own Anthropic API key, billed by use | Your Claude plan |
| Works offline | Yes, except the AI features | No |

Download either one from [Releases](https://github.com/AI-Bernanke/benefits-workspace/releases).

## Local version

1. Install the LTS version of [Node.js](https://nodejs.org) if you don't have it.
2. Download `benefits-workspace-local.zip` and unzip it somewhere you keep files.
3. Open `Start on Windows.bat` or `Start on Mac.command`. Your browser opens the workspace. Keep the small window open while you work.
4. To use the AI features, choose **Turn on Claude** at the top of the page and paste an API key from the Claude Console. Everything else works without one.

Your computer may warn you the first time, because the files are not signed. On Windows, choose More info, then Run anyway. On a Mac, right-click the file and choose Open; on newer versions of macOS, allow it under System Settings, Privacy & Security.

On any computer, `npm start` in the folder does the same thing. There is nothing to install with npm.

**Moving to a newer version:** copy the `dev/data` folder and the `.env` file from your old folder into the new one.

## Claude version

Download `benefits-workspace-claude.zip`, unzip it, open the folder in Claude Code or the Claude desktop app, and ask Claude to set it up. The steps are in [claude-version/README.md](claude-version/README.md).

## Where your data goes

- **Local version.** Your work is saved in `dev/data` as ordinary, unencrypted files, so protect it as you would any client file. The page can contact only the small server on your own computer. That server contacts only Anthropic, and only when you use an AI feature.
- **Claude version.** Your work is saved in your own artifact, which only you can open until you share it. Sharing the artifact shares the data in it.
- **What Claude reads.** When you use an AI feature, the content it needs is sent to Anthropic under the terms of your own account. For a census, that is sample rows and a summary of each column, which can include names, birth dates and ZIP codes. For benefit summaries and contracts, it is the document.
- **Social Security numbers.** The census tool masks them before asking Claude and does not save them. It finds them by pattern and column heading, so an unusual file could get past it. Other tools and the chat do not look for them, so don't put SSNs there.

Check your company's rules, and your agreements with clients and carriers, before you use real employee data. This project makes no claim of HIPAA compliance.

## Work on it with us

Changes, bug reports and ideas are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). `CLAUDE.md` explains how the app is built, for people and for Claude Code.

| Command | What it does |
|---|---|
| `npm start` | Runs the local version at http://localhost:5173 |
| `npm test` | Checks the app files, the local server and SSN handling |
| `npm run test:e2e` | Opens the screens in a real browser and presses their buttons, except those that need an answer from Claude or an uploaded file. Needs `npm ci` and `npx playwright install chromium` once |
| `npm run bundle` | Writes the whole app to one file, `dist/benefits-workspace.html` |
| `npm run package` | Writes both zip files to `dist/` |

## Not proven yet

Contract compare on real carrier contracts, uploaded market data, and exported guides opened in PowerPoint have not been tested with real files.

Legal notices in enrollment guides are drafts. Compliance must review them.

## License

[MIT](LICENSE). The libraries and fonts in `app/vendor` have their own licenses, listed in [app/vendor/README.md](app/vendor/README.md).

# Working on Benefits workspace

Bug reports from people who do benefits work are as useful as code. Open an issue and say what you did, what you expected and what happened.

**Never put real client or employee data in an issue, a pull request or a test.** That includes screenshots, censuses, contracts and carrier PDFs. Make up a small example that shows the same problem.

To report a security problem, use **Report a vulnerability** on the repo's Security tab if it is there. If it isn't, open an issue that asks for a private contact and leaves out the details.

## Changing the code

1. Fork the repo and make a branch.
2. Read `CLAUDE.md`. It covers how the app is built and the rules that must hold.
3. Run `npm start`, make your change, and try it in light and dark and at phone width.
4. Run `npm test`. For the browser tests, run `npm ci` and `npx playwright install chromium` once, then `npm run test:e2e`.
5. Open a pull request that says what changed and how you checked it.

GitHub runs both sets of tests on every pull request, and both must pass before it can be merged.

The app has no dependencies to install and no build step. Playwright is only for the browser tests. If a change needs a new library, put the file in `app/vendor` with its license. The app must not load anything from another site.

# Testing

```bash
npm test                                      # every test
npm run test:watch                            # re-run as you type
npm run test:coverage                         # every test, with a coverage report
npx vitest run test/qa/plan.test.ts           # one file
npx vitest run --dir test -t "fork PR"        # tests whose name matches
npm run check                                 # what CI runs: typecheck, tests with coverage, bot tests, build
```

Tests never use the network, a GitHub App or an AI key.

## Coverage

`npm run test:coverage` prints a table and writes a browsable report to `coverage/index.html`. Files that no test imports are listed with 0 %, so they're good places to start.

CI fails if the totals drop below the thresholds in `vitest.config.ts`. They sit a little under the current numbers; raise them when coverage grows.

## Where tests go

`test/` mirrors `src/`: the tests for `src/qa/plan.ts` are in `test/qa/plan.test.ts`. If a module has no test file yet, create it at the matching path.

| Path | What it's for |
|---|---|
| `test/app.test.ts` | Whole workflows: a webhook event goes in, GitHub API calls come out |
| `test/support/github.ts` | `fakeGitHub` and `probotWith`, for tests at that level |
| `test/support/fixtures.ts` | A sample bug report and diff that several tests share |
| `.github/bot/test/` | The contributor bot, run with `npm run test:bot` |

## Replacing the outside world

**GitHub.** List the routes your test needs. Any other route returns 404, and every call is recorded:

```ts
const gh = fakeGitHub({ "GET /repos/acme/shop/issues/7/comments": [] });
const probot = probotWith(gh.fetchImpl as typeof fetch);
// ...send an event, then:
expect(gh.calls.some((c) => c.method === "POST")).toBe(true);
```

**AI.** Pass `disabledAi` to test the rule-based path, or an object with `enabled: true` and your own `structured()`. `test/ai/client.test.ts` shows how to fake Claude's HTTP responses.

**Health checks.** `runHealthChecks` takes a `fetch` as its second argument.

**Time.** `scoreContributors` accepts `now`. Prefer a parameter like that to changing the system clock.

## What to test

- A bug fix has a test that fails without the fix.
- An AI feature has a test for its rule-based fallback too.
- Check behaviour (the plan, the comment, the API call), not private helpers.

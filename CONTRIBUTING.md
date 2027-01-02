# Contributing to RepoPilot

Thanks for helping out! First-time contributors are welcome, and you don't need a GitHub App or an AI key to work on most issues: the tests run offline. This guide covers picking an issue, running the project and opening a pull request.

## 1. Pick an issue

1. Browse the open issues. Good places to start:
   - [`good first issue`](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22): small and well-scoped, with the files to look at
   - [`difficulty: medium`](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22difficulty%3A+medium%22) once you've done one
   - [`help wanted`](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) for bigger challenges
2. **Comment `/assign` on the issue.** The [contributor bot](docs/Bot.md) assigns it to you if it's free, so two people don't do the same work.
3. Open a pull request within **7 days** (a draft is fine). If you need longer, say so on the issue. After 10 days without a pull request or an update, the issue is freed.
4. You can hold **2 open issues at a time**. Finish one, or comment `/unassign`, before taking another.
5. Have an idea that isn't an issue yet? Open a feature request first, so we can agree on it before you write code.

Taking part in Social Winter of Code? Read the [SWoC guide](docs/SWOC.md) too.

## 2. Run it locally

You need **Node.js 22.12 or later**; `.nvmrc` pins 24, the version CI uses.

```bash
# Fork the repo on GitHub, then:
git clone https://github.com/YOUR_USERNAME/RepoPilot.git
cd RepoPilot
npm install
npm run check
```

If `npm run check` passes, you're ready. For most issues you only need the tests:

| Script | What it does |
|---|---|
| `npm run check` | Typecheck, tests and build, the same as CI |
| `npm run test:watch` | Re-run the affected tests as you type |
| `npm run test:coverage` | Every test, with a [coverage report](docs/Testing.md#coverage) in `coverage/` |
| `npx vitest run --dir test qa` | Run only the test files whose name contains `qa` |
| `npm run test:bot` | Tests for the contributor bot in `.github/bot` |

To see RepoPilot comment on a real repository, register your own test App: [docs/Setup.md](docs/Setup.md) takes you through it.

## 3. Where things live

| Folder | What's in it |
|---|---|
| `src/app.ts` | GitHub events and slash commands, wired to handlers |
| `src/handlers/` | One file per workflow stage; these talk to GitHub |
| `src/intelligence/`, `src/pr/`, `src/qa/`, `src/assignment/`, `src/verify/` | The logic of each stage |
| `src/ai/` | The Claude client and prompt-safety helpers |
| `src/render/markdown.ts` | Every comment and check summary RepoPilot writes |
| `src/server.ts`, `src/intake/` | HTTP server, feedback and error intake |
| `src/config.ts` | The schema for `.github/repopilot.yml` |
| `test/` | Vitest tests, in the same layout as `src/` ([how to write one](docs/Testing.md)) |

[docs/Architecture.md](docs/Architecture.md) shows how they fit together.

## 4. Principles

Changes that break one of these won't be merged:

- **Maintainers stay in control.** RepoPilot never approves, requests changes or merges.
- **Everything works without AI.** Each AI step has a rule-based fallback, and each fallback has a test.
- **Text from GitHub is untrusted.** Wrap it with `fence()` before it goes into a prompt, and never run model output.
- **No stored state.** RepoPilot finds its earlier work through comment markers and check runs.

## 5. Coding conventions

- **TypeScript** in strict mode. No `any`; imports end in `.js` (the project is native ESM).
- **Formatting:** 2 spaces, double quotes, semicolons, matching the code around you.
- **Validation:** anything from outside (config, request bodies, model output) goes through a Zod schema.
- **Tests:** new behaviour comes with a test. Tests must not use the network or an API key: pass a fake `AiProvider`, Octokit or `fetch`, as the existing ones do.
- **Docs:** if you change a command, option, endpoint or permission, update the README and the matching page in `docs/`. New config options also go in `templates/repopilot.yml`.
- **Dependencies:** ask on the issue before adding one.

## 6. Open a pull request

1. Create a branch off `main`: `git checkout -b fix/short-description`.
2. Use [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `docs:`, `test:`, `perf:`, `refactor:`, `ci:`, for example `fix(qa): keep the review risk on label changes`.
3. Keep it to one issue and write `Closes #123` in the description.
4. Run `npm run check`.
5. Open the pull request against **`main`** and fill in the template.

A maintainer reviews every pull request. Being asked for changes is normal: push more commits to the same branch. First-time contributors' CI runs may wait for a maintainer's approval; that's a GitHub setting, not a problem with your change. A pull request with no activity for 14 days gets a reminder and is closed 7 days later; you can reopen it.

**AI tools** are fine to use, but you're responsible for every line: understand it, test it, and be ready to explain it.

## 7. Getting help

- **About an issue or your pull request:** comment on it. Asking early saves time.
- **Something is broken or unclear:** open an issue with the matching form.
- **A security problem:** report it privately, as described in [SECURITY.md](SECURITY.md).

By contributing you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md), and that your work is released under the [MIT License](LICENSE).

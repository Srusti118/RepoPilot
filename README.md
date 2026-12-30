# RepoPilot

**From bug report to verified fix.** RepoPilot is an open-source GitHub App that triages issues, explains them to the contributor who will fix them, reviews the pull request, runs only the QA that matters, and checks that the deployed application still works after the merge. Maintainers make every final decision: RepoPilot comments and reports checks, and it never approves or merges anything.

**[Demo](#demo)** · **[Quick start](#quick-start)** · **[Good first issues](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)** · **[Contributing guide](CONTRIBUTING.md)** · **[Docs](docs/README.md)**

[![CI](https://github.com/Srusti118/RepoPilot/actions/workflows/ci.yml/badge.svg)](https://github.com/Srusti118/RepoPilot/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white&style=flat-square)](https://www.typescriptlang.org)
[![Probot](https://img.shields.io/badge/Probot-14-00B0D8?logo=probot&logoColor=white&style=flat-square)](https://probot.github.io)
[![License](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)
[![Good first issues](https://img.shields.io/github/issues/Srusti118/RepoPilot/good%20first%20issue?label=good%20first%20issues&color=7057ff&style=flat-square)](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
[![SWoC27](https://img.shields.io/badge/SWoC27-issues-1d9bf0?style=flat-square)](docs/SWOC.md)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](CONTRIBUTING.md)

> **New to open source? Start here.** Issues are labelled by difficulty (`difficulty: easy`, `medium`, `hard`) and area. Pick a [good first issue](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), comment `/assign` to take it, and follow [CONTRIBUTING.md](CONTRIBUTING.md). You don't need a GitHub App or an AI key: the tests run offline.

---

## Demo

[![Watch the RepoPilot demo video](docs/media/repopilot-demo.jpg)](docs/media/repopilot-demo.mp4)

**[Watch the demo video](docs/media/repopilot-demo.mp4)**

## How it works

```mermaid
flowchart TD
    A[User feedback / automated bug detection] --> B[AI issue analysis]
    B --> C[Severity, reproduction steps, labels]
    C --> D[Developer Mode + contributor suggestions]
    D --> E[Contributor fixes the issue]
    E --> F[PR raised]
    F --> G[AI code review]
    G --> H[Adaptive QA: targeted or full]
    H --> I{Checks passed?}
    I -- No --> J[Feedback to developer] --> E
    I -- Yes --> K[Maintainer approval]
    K --> L[Merge to main]
    L --> M[Staging / production verification]
    M --> N{Application healthy?}
    N -- No --> O[Regression issue + alert]
    N -- Yes --> P[Verified resolution]
```

## What it does

| Stage | Trigger | What RepoPilot does |
|---|---|---|
| **Intake** | `POST /api/feedback/:owner/:repo`, `POST /api/errors/:owner/:repo` | Turns in-app feedback and runtime errors into issues. Repeated errors are grouped by fingerprint, so you get one issue with occurrence comments instead of hundreds of duplicates. These issues aren't triaged automatically yet: comment `/repopilot analyze` on one to run triage. |
| **Smart Issue Intelligence** | `issues.opened`, `issues.reopened` | Classifies type and severity, pulls out reproduction steps, expected and actual behaviour, and lists what the reporter left out. Applies `type:*` / `severity:*` labels. |
| **Developer Mode** | Bug issues | With AI on, shows where the bug probably lives, the likely root cause (with a confidence rating), the affected files and functions, a step-by-step fix, and the test cases that prove it. Without AI, it lists the files that best match the report. |
| **Contributor suggestions** | After Developer Mode | Ranks people by recent commits to the affected files plus CODEOWNERS. By default it only suggests; it never assigns on its own. |
| **PR review** | Pull request opened, updated, reopened or marked ready | Posts inline review comments (with suggested changes) and a summary comment with a risk rating. Static checks for secrets, `.only` tests and debug statements run even with AI turned off. Reports the `RepoPilot Review` check. |
| **Adaptive QA** | After the review | Sorts the changed files into categories (ui, api, database, dependencies…) and picks **targeted** or **full** QA. Then it dispatches your QA workflow with the selected suites and reports the `RepoPilot Adaptive QA` check. If QA fails, it tells the author. |
| **Post-merge verification** | `deployment_status` (or merge) | Probes your staging/production health checks. If they pass, linked issues get `repopilot:verified`. If they fail, it opens a regression issue and alerts the owners you configured. |

### Adaptive QA rules (auto mode)

| Change | QA |
|---|---|
| Docs only | Skipped |
| UI only | Targeted: `unit`, `e2e` |
| API only | Targeted: `unit`, `integration`, `api` |
| Dependencies, DB migrations, infrastructure, or config | **Full** |
| More than 40 files changed | **Full** |
| AI review rates the change high-risk | **Full** |

You can override this with the `qa:full`, `qa:targeted` and `qa:skip` labels or `/repopilot qa full`, or set it per repo in `.github/repopilot.yml`.

### Commands

Comment these on an issue or PR:

| Command | Who |
|---|---|
| `/repopilot help` | anyone |
| `/repopilot analyze`: re-run triage + Developer Mode | maintainers, issue author |
| `/repopilot assign @user` | maintainers |
| `/repopilot review`: re-run the AI review | maintainers |
| `/repopilot qa [full\|targeted]`: run QA, including approving it for fork PRs | maintainers |
| `/repopilot verify`: re-run post-merge verification | maintainers |

## Quick start

Requires Node.js 20.19 or later to run, and 22.12 or later to run the tests (`.nvmrc` pins 24).

```bash
git clone https://github.com/Srusti118/RepoPilot.git
cd RepoPilot
npm install
npm run setup        # opens the GitHub App registration flow at http://localhost:3000
```

`npm run setup` registers a GitHub App from [`app.yml`](app.yml) under your account and writes `APP_ID`, `PRIVATE_KEY` and `WEBHOOK_SECRET` to `.env`. Stop it once that's done, then:

```bash
# add your Claude key to .env (optional; without it RepoPilot uses heuristics only)
echo "ANTHROPIC_API_KEY=sk-ant-..." >> .env
npm start
```

Install the App on a repository, then in that repository:

1. Copy [`templates/repopilot-qa.yml`](templates/repopilot-qa.yml) to `.github/workflows/repopilot-qa.yml` and adapt the "Run suite" step to your test runner.
2. Optionally copy [`templates/repopilot.yml`](templates/repopilot.yml) to `.github/repopilot.yml` and set your health-check URLs.
3. In branch protection for `main`, require the `RepoPilot Review` and `RepoPilot Adaptive QA` checks **and** at least one maintainer approval. That gives you the "verified merge" gate.

To receive webhooks on your own machine, you also need a forwarder. [docs/Setup.md](docs/Setup.md) covers that, deployment and troubleshooting.

### Docker

```bash
docker build -t repopilot .
docker run --env-file .env -p 3000:3000 repopilot
```

## Sending feedback and errors

Call the intake endpoints **from your backend**, never from browser code: the token is a server secret.

```bash
curl -X POST https://repopilot.example.com/api/feedback/acme/shop \
  -H "Authorization: Bearer $REPOPILOT_INTAKE_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Checkout button does nothing","description":"Clicked Pay twice, nothing happened.","url":"/cart","appVersion":"2.4.1"}'

curl -X POST https://repopilot.example.com/api/errors/acme/shop \
  -H "Authorization: Bearer $REPOPILOT_INTAKE_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"TypeError","message":"items.reduce is not a function","stack":"...","release":"2.4.1","environment":"production"}'
```

Issues are public on public repositories. Don't send emails, names or other personal data in feedback payloads. Every field, limit and error code is in [docs/API.md](docs/API.md).

## Configuration

| Variable | Purpose |
|---|---|
| `APP_ID`, `PRIVATE_KEY` / `PRIVATE_KEY_PATH`, `WEBHOOK_SECRET` | GitHub App credentials (written by `npm run setup`) |
| `WEBHOOK_PROXY_URL` | smee.io channel for local webhooks. `npm start` and `npm run dev` need a [separate forwarder](docs/Setup.md#receiving-webhooks-on-your-machine) |
| `ANTHROPIC_API_KEY` | Enables the default Anthropic provider. Without credentials it falls back to heuristics. |
| `REPOPILOT_AI_PROVIDER` | `anthropic` (default), `openai`, or `ollama` |
| `REPOPILOT_AI_BASE_URL` | OpenAI-compatible API base URL, including `/v1` if required |
| `REPOPILOT_AI_API_KEY` | Optional bearer token for the OpenAI-compatible endpoint |
| `REPOPILOT_MODEL` | Model name; required for OpenAI-compatible providers, default `claude-opus-5-5` for Anthropic |
| `REPOPILOT_AI=off` | Force heuristics-only mode |
| `REPOPILOT_INTAKE_TOKEN` | Bearer token for the intake endpoints. If it isn't set, intake is disabled. |
| `REPOPILOT_INTAKE_REPOS` | Comma-separated `owner/repo` allowlist for intake. If it isn't set, every repository with the App installed is accepted. |

Per-repository options go in `.github/repopilot.yml`: start from [`templates/repopilot.yml`](templates/repopilot.yml), and see [docs/Configuration.md](docs/Configuration.md) for what each one does.

## Design notes

- **Maintainers stay in control.** Reviews are posted as `COMMENT` only. Assignment is suggest-only by default. Merging is left to people and branch protection.
- **Fork safety.** QA for fork PRs runs only after a maintainer comments `/repopilot qa`, because the QA workflow runs with repository secrets.
- **Untrusted input.** Issue bodies, comments and diffs reach the model inside tagged blocks, and the instructions tell it to treat that content as data. Output is schema-validated (structured outputs). File paths cited in Developer Mode are checked against the real tree, and inline comments go only on lines in the diff. RepoPilot never executes model output.
- **Works without AI.** Every stage has a deterministic fallback: keyword triage, path-ranked Developer Mode, static review checks, and rule-based QA planning.
- **Your code and AI.** When AI is enabled, issue text, diffs and relevant source files are sent to the configured provider. `REPOPILOT_AI=off` disables AI calls. See [Setup](docs/Setup.md) for a local Ollama example.
- **Stateless.** Nothing is stored. RepoPilot finds its own comments by hidden markers and matches QA runs to PRs through the workflow `run-name`.
- **Refusal fallback.** Claude requests use the server-side fallback (`fallbacks: "default"`), so a safety-classifier decline is retried on a fallback model in the same call.

## Development

```bash
npm install
npm run check        # typecheck, tests and build, the same as CI
npm run test:watch   # re-run tests as you work
npm run dev          # start the app in watch mode (needs a registered App)
```

The source is organised by workflow stage: [docs/Architecture.md](docs/Architecture.md) has the map.

## Documentation

| Page | What's in it |
|---|---|
| [Setup](docs/Setup.md) | Register the App, run it locally, deploy it, troubleshooting |
| [Configuration](docs/Configuration.md) | Environment variables and `.github/repopilot.yml` |
| [API](docs/API.md) | Feedback and error-report endpoints |
| [Architecture](docs/Architecture.md) | How the code fits together |
| [Workflows](docs/Workflows.md) | Each stage step by step, with diagrams |
| [Decisions](docs/Decisions.md) | Why it works this way, and what each choice costs |
| [Testing](docs/Testing.md) | Where tests go and how to write one without a network |
| [Roadmap](docs/Roadmap.md) | What may come next |
| [SWoC guide](docs/SWOC.md) | Dates, points, labels and rules |
| [Contributor bot](docs/Bot.md) | `/assign`, reminders and labels in this repository |

## Contributing

Contributions of every size are welcome: bug fixes, features, docs and tests. Read [CONTRIBUTING.md](CONTRIBUTING.md), then pick an issue:

| Start with | Link |
|---|---|
| Beginner-friendly | [good first issue](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) |
| Moderate | [difficulty: medium](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22difficulty%3A+medium%22) |
| Bigger challenges | [help wanted](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) |
| Tests | [testing](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3Atesting) |
| Docs | [documentation](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3Adocumentation) |
| Social Winter of Code | [SWoC27](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3ASWoC27) · [guide](docs/SWOC.md) |

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security problems privately as described in [SECURITY.md](SECURITY.md).

### Contributors

Thanks to everyone who has contributed!

<a href="https://github.com/Srusti118/RepoPilot/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Srusti118/RepoPilot" alt="Contributors" />
</a>

## License

[MIT](LICENSE) © Srusti118

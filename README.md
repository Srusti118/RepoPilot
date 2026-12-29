# RepoPilot

**From bug report to verified fix, automated.**

RepoPilot is an open-source GitHub App that covers the whole path from a bug report to a verified fix. It triages issues, explains them to the contributor who will fix them, reviews the pull request, runs only the QA that matters, and checks that the deployed application still works after the merge. Maintainers make every final decision: RepoPilot comments and reports checks, and it never approves or merges anything.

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
| **Intake** | `POST /api/feedback/:owner/:repo`, `POST /api/errors/:owner/:repo` | Turns in-app feedback and runtime errors into issues. Repeated errors are grouped by fingerprint, so you get one issue with occurrence comments instead of hundreds of duplicates. |
| **Smart Issue Intelligence** | `issues.opened` | Classifies type and severity, pulls out reproduction steps, expected and actual behaviour, and lists what the reporter left out. Applies `type:*` / `severity:*` labels. |
| **Developer Mode** | Bug issues | Shows where the bug probably lives, the likely root cause (with a confidence rating), the affected files and functions, a step-by-step fix, and the test cases that prove it. |
| **Contributor suggestions** | After Developer Mode | Ranks people by recent commits to the affected files plus CODEOWNERS. By default it only suggests; it never assigns on its own. |
| **PR review** | `pull_request.opened/synchronize` | Posts inline review comments (with suggested changes) and a summary comment with a risk rating. Static checks for secrets, `.only` tests and debug statements run even with AI turned off. Reports the `RepoPilot Review` check. |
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

Requirements: Node.js 20 or later.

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

Issues are public on public repositories. Don't send emails, names or other personal data in feedback payloads.

## Configuration

| Variable | Purpose |
|---|---|
| `APP_ID`, `PRIVATE_KEY` / `PRIVATE_KEY_PATH`, `WEBHOOK_SECRET` | GitHub App credentials (written by `npm run setup`) |
| `WEBHOOK_PROXY_URL` | smee.io URL for receiving webhooks locally |
| `ANTHROPIC_API_KEY` | Enables AI analysis. If it isn't set, RepoPilot falls back to heuristics. |
| `REPOPILOT_MODEL` | Claude model (default `claude-opus-5-5`) |
| `REPOPILOT_AI=off` | Force heuristics-only mode |
| `REPOPILOT_INTAKE_TOKEN` | Bearer token for the intake endpoints. If it isn't set, intake is disabled. |
| `REPOPILOT_INTAKE_REPOS` | Comma-separated `owner/repo` allowlist for intake |

See [`templates/repopilot.yml`](templates/repopilot.yml) for every per-repository option.

## Design notes

- **Maintainers stay in control.** Reviews are posted as `COMMENT` only. Assignment is suggest-only by default. Merging is left to people and branch protection.
- **Fork safety.** QA for fork PRs runs only after a maintainer comments `/repopilot qa`, because the QA workflow runs with repository secrets.
- **Untrusted input.** Issue bodies, comments and diffs reach Claude inside tagged blocks, and the instructions tell it to treat that content as data. Output is schema-validated (structured outputs). File paths Claude cites are checked against the real tree. RepoPilot never executes model output.
- **Works without AI.** Every stage has a deterministic fallback: keyword triage, path-ranked Developer Mode, static review checks, and rule-based QA planning.
- **Stateless.** Nothing is stored. RepoPilot finds its own comments by hidden markers and matches QA runs to PRs through the workflow `run-name`.
- **Refusal fallback.** Claude requests use the server-side fallback (`fallbacks: "default"`), so a safety-classifier decline is retried on a fallback model in the same call.

## Development

```bash
npm run dev         # watch mode
npm test            # vitest
npm run typecheck
npm run build
```

```
src/
  ai/            Claude client (structured outputs) and prompt-safety helpers
  intelligence/  issue triage and Developer Mode
  assignment/    CODEOWNERS parsing and contributor scoring
  pr/            diff parsing, static checks, AI review
  qa/            change classification and QA planning
  verify/        health checks
  intake/        feedback and error-report intake
  handlers/      GitHub event handlers and slash commands
  render/        Markdown for comments, checks and issues
  app.ts         Probot event wiring
  server.ts      HTTP server: webhooks + intake + /health
```

## Roadmap

- One-command environment setup assistant for contributors
- Scheduled repository scanner for potential bugs
- Generated test cases committed as a draft PR
- Dashboard for triage, QA and verification history

## License

[MIT](LICENSE) © Srusti118

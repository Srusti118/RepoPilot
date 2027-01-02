# Architecture

RepoPilot is one stateless Node.js process: a [Probot](https://probot.github.io) app plus a small HTTP server for intake. There is no database. The HTTP handler can be tested without a GitHub App. On SIGTERM or SIGINT the server stops accepting connections and drains active requests, with a ten-second shutdown deadline.

```mermaid
flowchart LR
  GH[GitHub webhooks] --> S[server.ts]
  APPS[Your backend] -->|feedback, errors| S
  S --> A[app.ts]
  S --> I[intake/]
  A --> H[handlers/]
  H --> L["intelligence/ · pr/ · qa/ · assignment/ · verify/"]
  L --> AI[ai/ Claude client]
  H --> R[render/markdown.ts]
  H --> API[(GitHub API)]
  I --> API
```

## From event to result

| Event | Handler | Result |
|---|---|---|
| `issues.opened`, `issues.reopened` | `handlers/issues.ts` | One analysis comment and labels |
| `pull_request` opened, synchronize, reopened, ready_for_review | `handlers/pull-requests.ts` | Review comments, the `RepoPilot Review` check, then QA |
| `pull_request.labeled` with a `qa:*` label | `handlers/pull-requests.ts` | A new QA plan |
| `workflow_run.completed` | `handlers/qa-results.ts` | The `RepoPilot Adaptive QA` check is completed |
| `deployment_status.created`, or `pull_request.closed` when the trigger is `merge` | `handlers/verification.ts` | Verified issues, or a regression issue |
| `issue_comment.created` | `app.ts`, `handlers/commands.ts` | A slash command runs |

[Workflows](Workflows.md) goes through each one step by step.

## Source layout

```text
src/
  ai/            Claude client (structured outputs) and prompt-safety helpers
  intelligence/  issue triage and Developer Mode
  assignment/    CODEOWNERS parsing and contributor scoring
  pr/            diff parsing, static checks, AI review
  qa/            change classification and QA planning
  verify/        health checks
  intake/        feedback and error-report intake
  handlers/      GitHub event handlers and slash-command parsing
  github/        Octokit helpers: comments, labels, repository files
  render/        Markdown for comments, checks and issues
  config.ts      schema for .github/repopilot.yml
  app.ts         event wiring
  server.ts      Environment, Probot setup and HTTP server startup
  http.ts        Request handler: webhooks, intake, /health and graceful shutdown
  probot-entry.ts  entry point for `npm run setup`
```

Handlers call GitHub; the logic folders are mostly pure functions, which is why they're easy to test. `test/` has the same layout as `src/`: see [Testing](Testing.md).

## Key ideas

**AI is optional.** Handlers receive an `AiProvider`. Its `structured()` call returns data that matches a Zod schema, or `null` when there's no key, the call fails, or the answer is refused or cut off. Callers then use the rule-based path, and the comment says so.

**State lives on GitHub.** Hidden HTML markers (`MARKERS` in `render/markdown.ts`) let RepoPilot update its own comment instead of adding another. A QA run is matched to its pull request through the workflow's `run-name`.

**Untrusted text is data.** Issues, comments and diffs go into prompts through `fence()`, which stops them closing their own tag, and every system prompt says not to follow instructions inside. Developer Mode drops file paths that don't exist in the repository. Model output is never executed.

**People decide.** Reviews use the `COMMENT` event only. Commands other than `help` need write access, except `analyze`, which the issue's author can also run. QA on fork pull requests waits for a maintainer.

The reasons behind these are in [Decisions](Decisions.md).

## Adding something

| You want to add | Change |
|---|---|
| A static review check | `RULES` in `src/pr/findings.ts` |
| A QA category or default suite | `src/qa/classify.ts` and `src/qa/plan.ts` |
| A slash command | `src/handlers/commands.ts`, then the `switch` in `src/app.ts` |
| A config option | `src/config.ts`, `templates/repopilot.yml`, [Configuration](Configuration.md) |
| A GitHub permission or event | `app.yml`. Existing installations must accept the change, so explain why in the pull request |

# Configuration

## Environment variables

Set these where RepoPilot runs. [`.env.example`](../.env.example) has them all.

| Variable | Purpose |
|---|---|
| `APP_ID` | GitHub App ID. Required |
| `PRIVATE_KEY` or `PRIVATE_KEY_PATH` | The App's private key, or the path to its `.pem` file |
| `WEBHOOK_SECRET` | Verifies that webhooks come from GitHub |
| `WEBHOOK_PROXY_URL` | Your smee.io channel. Used by `npm run setup`; for `npm start` and `npm run dev`, run the [forwarder](Setup.md#receiving-webhooks-on-your-machine) |
| `ANTHROPIC_API_KEY` | Turns on AI analysis |
| `REPOPILOT_MODEL` | Claude model. The default is `DEFAULT_MODEL` in `src/ai/client.ts` |
| `REPOPILOT_DAILY_TOKEN_LIMIT` | Optional non-negative safe integer token limit per repository per UTC day; unset or empty means unlimited |
| `REPOPILOT_AI` | `off` forces heuristics-only mode even with a key |
| `REPOPILOT_INTAKE_TOKEN` | Bearer token for the [intake endpoints](API.md). Unset means intake is off |
| `REPOPILOT_INTAKE_REPOS` | Comma-separated `owner/repo` list that intake accepts. Unset means every repository the App is installed on |
| `PORT` | Default `3000` |
| `LOG_LEVEL` | For example `info` or `debug` |

For example, set `REPOPILOT_DAILY_TOKEN_LIMIT=1000000` to limit each repository independently. Values must contain only decimal digits and be at most `9007199254740991`; zero blocks all AI requests. An unset or empty value imposes no limit. Negative, fractional, non-numeric, whitespace-only, and unsafe integer values disable AI and produce an error log.

Consumption is input plus output plus cache-creation and cache-read input tokens, using the usage reported by Anthropic. Requests are charged to the UTC day on which they start, even if they finish after midnight. Once reported usage reaches the limit, later requests for that repository use heuristics. A request's final usage is unknown beforehand, and simultaneous in-flight requests can overshoot the limit. Usage unavailable after a provider failure cannot be counted.

Counters are in memory; expired days are cleaned up on later requests or completions once no requests for that day remain in flight. Restarting the process resets them; multiple instances maintain separate counters and limits. This is not a hard spending cap.

## Per-repository options

Put these in `.github/repopilot.yml` in the repository RepoPilot is installed on. Every key is optional. If any value is invalid, RepoPilot logs a warning and uses the defaults for the **whole** file. [`templates/repopilot.yml`](../templates/repopilot.yml) is a copy-paste starting point, and `src/config.ts` is the source of truth.

### `features`

| Key | Default | Turns on |
|---|---|---|
| `triage` | `true` | Issue analysis. When off, Developer Mode and contributor suggestions don't run automatically either |
| `developerMode` | `true` | Developer Mode on bugs |
| `assignment` | `true` | Contributor suggestions |
| `prReview` | `true` | Pull request review |
| `adaptiveQa` | `true` | QA planning and dispatch |
| `postMergeVerification` | `true` | Health checks after a merge or deployment |

### `triage`

| Key | Default | Meaning |
|---|---|---|
| `onlyWithLabels` | `[]` | Triage only issues with one of these labels. Empty means all |
| `applyLabels` | `true` | Add `type:*`, `severity:*` and, when it fits, `good first issue` |

### `assignment`

| Key | Default | Meaning |
|---|---|---|
| `suggestOnly` | `true` | `false` also assigns the top suggestion |
| `maxSuggestions` | `3` | 1 to 10 |
| `exclude` | `[]` | Usernames never to suggest |

### `review`

| Key | Default | Meaning |
|---|---|---|
| `ignore` | lockfiles, `dist`, minified files | Globs left out of the review |
| `maxComments` | `15` | Inline comments per review, 0 to 50. The rest go in the summary |
| `blockingSeverity` | `critical` | Findings at this level or above fail the `RepoPilot Review` check: `critical`, `high`, `medium`, `low` or `never` |

### `qa`

| Key | Default | Meaning |
|---|---|---|
| `mode` | `auto` | `auto`, `targeted` or `full` |
| `workflow` | `repopilot-qa.yml` | Workflow file to dispatch |
| `workflowRef` | the default branch | Branch that holds the workflow |
| `autoRunForForks` | `false` | Runs fork code with your repository's secrets. Leave it off |
| `fullQaFileThreshold` | `40` | More changed files than this means full QA |
| `fullQaCategories` | `dependencies`, `database`, `infrastructure`, `config` | Categories that force full QA |
| `fullSuites` | `unit`, `integration`, `api`, `e2e`, `regression` | Suites in a full run |
| `categories` | `{}` | Your own category globs. A built-in name replaces that category |
| `suites` | `{}` | Suites per category in targeted mode |

A file takes the first category that matches: your own first, then `docs`, `tests`, `dependencies`, `database`, `infrastructure`, `config`, `ui`, `api`. Anything else is `core`.

A `/repopilot qa full` or `targeted` command wins over the `qa:full`, `qa:skip` and `qa:targeted` labels, and labels win over `mode`.

### `verification`

| Key | Default | Meaning |
|---|---|---|
| `trigger` | `deployment` | `deployment` waits for a successful `deployment_status`; `merge` checks right after a merge to the default branch |
| `environments` | `staging`, `production` | Deployment environments to verify |
| `alert` | `[]` | Users or teams mentioned on a regression issue |
| `healthChecks` | `[]` | What to probe. Verification is skipped while this is empty |

Each health check has a `name` and a `url`, plus optional `expectStatus` (`200`), `expectBodyContains` and `timeoutMs` (`10000`, from 100 to 60000).

# Workflows

What RepoPilot does at each stage, step by step, and where the code is. For the overall picture, start with [Architecture](Architecture.md).

## 1. Intake: feedback and errors become issues

Code: `src/server.ts`, `src/intake/intake.ts`

```mermaid
sequenceDiagram
  participant B as Your backend
  participant S as server.ts
  participant G as GitHub
  B->>S: POST /api/errors/:owner/:repo
  S->>S: Check token, allowlist, size, schema
  S->>S: fingerprint(name, message, stack)
  S->>G: Search open issues for the fingerprint
  alt Already reported
    S->>G: Comment "Seen again"
  else New error
    S->>G: Create an issue with the fingerprint in a hidden marker
  end
  S-->>B: Issue number and URL
```

The fingerprint ignores ids, numbers and quoted values in the message, so the same error with different data lands on one issue. It reads Chrome, Node.js, Firefox and Safari stack traces, and ignores the origin, query string and content hash of a file, so a new release of the same bundle does too. Feedback always creates a new issue. Requests and responses are in [API](API.md).

## 2. Issue analysis

Code: `src/handlers/issues.ts`, `src/intelligence/`, `src/assignment/`

```mermaid
flowchart TD
  A[Issue opened] --> B[triageIssue: type, severity, steps]
  B --> C{Bug?}
  C -- No --> G[Labels and one comment]
  C -- Yes --> D[rankPaths: files that match the report]
  D --> E[analyzeForDeveloper: cause, fix, tests]
  E --> F[recommendContributors: commits and CODEOWNERS]
  F --> G
```

- Claude sees the ranked files' contents. Without AI, the ranked list itself is the result.
- A commit counts 1 when fresh and half as much every 120 days. Owning a file in CODEOWNERS adds 3.
- Running it again updates the same comment and replaces only `type:*` and `severity:*` labels.

## 3. Pull request review

Code: `src/handlers/pull-requests.ts` (`runReview`), `src/pr/`

1. Create the `RepoPilot Review` check, in progress.
2. Read the changed files, and up to three issues the description says it closes.
3. Leave out ignored files, and files that don't fit the size limit. The comment lists them.
4. Run the static rules, then ask Claude for findings.
5. Post findings on lines in the diff as inline comments, and the rest in the summary comment.
6. Complete the check. It fails only if a finding reaches `review.blockingSeverity`.

Draft pull requests wait until they're ready for review.

## 4. Adaptive QA

Code: `src/qa/`, `runAdaptiveQa` in `src/handlers/pull-requests.ts`, `src/handlers/qa-results.ts`

```mermaid
sequenceDiagram
  participant R as RepoPilot
  participant G as GitHub
  participant W as Your QA workflow
  R->>R: classifyFiles, then planQa
  alt Nothing to test
    R->>G: Check: skipped
  else Pull request from a fork
    R->>G: Check: queued until a maintainer comments /repopilot qa
  else
    R->>G: Check: in progress
    R->>W: workflow_dispatch with the PR, commit, mode and suites
    W-->>R: workflow_run.completed
    R->>G: Complete the check, and tell the author if it failed
  end
```

`planQa` decides in this order: a maintainer's command, a `qa:*` label, the repository's `qa.mode`, then the change itself (categories, number of files, review risk). RepoPilot recognises its own runs by the workflow's `run-name`, so keep that line from the template.

## 5. Post-merge verification

Code: `src/handlers/verification.ts`, `src/verify/health.ts`

1. A deployment to one of `verification.environments` succeeds, or a pull request is merged when `verification.trigger` is `merge`.
2. RepoPilot requests every configured health check once and comments the results on the pull request.
3. All pass: linked issues get `repopilot:verified` and a comment.
4. Any fails: it opens a regression issue naming the pull request, and mentions the people in `verification.alert`.

Without health checks in the configuration, this stage does nothing.

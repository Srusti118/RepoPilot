# Changelog

All notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com), and versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added
- Contributor docs: contributing guide, code of conduct, security policy, SWoC guide, and setup, architecture, workflow, testing, decision, configuration and API pages in `docs/`.
- Issue forms, a pull request template, code owners and Dependabot.
- Contributor bot: `/assign` and `/unassign` on issues, assignment reminders, stale pull requests and area labels.
- A 30-second demo video in the README.
- `npm run check`, which runs the same checks as CI.

### Changed
- Tests are split into one file per module, in the same layout as `src/`.
- CI and `.nvmrc` use the same Node.js version (24).

### Fixed
- `npm start` and `npm run dev` no longer crash at startup with "Probot logger is not initialized".
- `npm start` and `npm run dev` now forward webhooks from `WEBHOOK_PROXY_URL` outside production, without a separate forwarder.
- AI pull request reviews now run. The request was too large for a non-streaming call, so every review fell back to static checks.
- README: intake issues aren't triaged automatically yet, `npm start` doesn't use `WEBHOOK_PROXY_URL`, and the tests need Node.js 22.12 or later.

## [0.1.0]

First public version.

### Added
- Issue triage with type and severity labels, Developer Mode, and contributor suggestions from commit history and CODEOWNERS.
- Pull request review with inline comments, static checks and the `RepoPilot Review` check.
- Adaptive QA: change classification, targeted or full plans, and workflow dispatch.
- Post-merge verification with health checks and regression issues.
- Feedback and error-report intake endpoints.
- Slash commands, and a heuristics-only mode that needs no AI key.

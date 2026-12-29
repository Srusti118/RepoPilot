# Contributor bot

A few GitHub Actions scripts that keep this repository's issues moving. They use no AI and no secrets, only the token GitHub gives every workflow.

This is not RepoPilot itself. RepoPilot's own commands start with `/repopilot` and work where the App is installed; the bot ignores them.

## Commands

Comment these on an issue, alone on a line:

| Command | What it does |
|---|---|
| `/assign` | Assigns the issue to you, if it's open, free and ready |
| `/unassign` | Gives the issue back |

`/assign` is refused if you already hold 2 open issues, or if the issue is labelled `needs info`, `question`, `wontfix`, `duplicate` or `invalid`.

## Automatic jobs

| When | What happens |
|---|---|
| 7 days without a pull request or a comment from you | A reminder on the issue |
| 10 days | The issue is unassigned, at least 2 days after the reminder |
| A pull request is idle for 14 days | It's labelled `stale`, and closed 7 days later if nothing changes |
| A pull request is opened or updated | `area: …`, `documentation` and `testing` labels from the files it changes |

To stop the assignment clock, open a pull request (a draft counts) that mentions the issue number, or comment on the issue.

## For maintainers

| File | Purpose |
|---|---|
| `.github/bot/config.json` | Limits, days, maintainers (exempt from both) and labels that block `/assign` |
| `.github/bot/commands.cjs`, `assignments.cjs`, `lib.cjs` | The scripts |
| `.github/bot/test/` | Tests: `npm run test:bot`, also run by CI |
| `.github/labeler.yml` | Which paths get which label |
| `.github/workflows/bot-*.yml` | When each job runs |

The bot starts working once these files are on `main`. **Security rule:** `bot-labeler.yml` runs with write access on pull requests from forks, so it must never check out or run their code.

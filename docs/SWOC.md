# Social Winter of Code (SWoC) Season 7

RepoPilot's issues are labelled for contributors in **[Social Winter of Code](https://www.swoc.in/) Season 7** (winter 2026–27, `#SWoC27`). SWoC runs the project list, registration, leaderboard and certificates. **Before you count on points, check that RepoPilot is in the [project directory](https://www.swoc.in/projects).** Contributions are welcome here either way.

New to the project? Read [CONTRIBUTING.md](../CONTRIBUTING.md) too: it covers running the code, conventions and pull requests.

## Key dates

From [swoc.in](https://www.swoc.in/):

| Date | What happens |
|---|---|
| 31 Dec 2026 | Registrations close |
| 1 Jan 2027 | Coding period starts |
| 5 Jan 2027 | SWoC leaderboard opens |
| 30 Mar 2027 | Coding period ends |

SWoC's certificate rule counts pull requests merged during the coding period. You can start reading the code and asking questions now.

## Points

SWoC scores each merged pull request by difficulty (from swoc.in):

| Label here | SWoC trail | Points |
|---|---|---|
| `Easy` | Base Camp: for absolute beginners | +20 |
| `Medium` | The Ascent: for the steady climber | +30 |
| `Hard` | Summit Push: for seasoned contributors | +40 |

Two merged pull requests during the coding period earn the SWoC certificate.

## Labels

| Label | Meaning |
|---|---|
| [`SWoC27`](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3ASWoC27) | Prepared for SWoC Season 7 contributors |
| `Easy`, `Medium`, `Hard` | SWoC difficulty (points above). Issues also carry our own `difficulty: …` label |
| `good first issue` | A good first contribution to RepoPilot |
| `area: …` | The part of the code it touches |

These are our label names. If SWoC announces official ones, we'll rename them and update this page.

## How to contribute

1. **Register** for SWoC at [swoc.in](https://www.swoc.in/) with your GitHub username. We don't handle registration.
2. **Pick an issue** that has the [`SWoC27`](https://github.com/Srusti118/RepoPilot/issues?q=is%3Aissue+is%3Aopen+label%3ASWoC27+no%3Aassignee) label and no assignee. Start with `Easy` if this is your first contribution here.
3. **Comment `/assign`.** The [contributor bot](Bot.md) gives you the issue if it's free: first come, first served. You can hold 2 open issues at a time.
4. **Open a pull request within 7 days** (a draft is fine). After 7 quiet days the bot reminds you, and after 10 it frees the issue.
5. **Link the issue** with `Closes #123`. One issue per pull request.
6. **Make the checks pass:** `npm run check` runs the same checks as CI.
7. **Respond to review.** A maintainer reviews and merges.

Please don't ask for labels on your pull request or issue: maintainers add them.

## Fair play

- Don't open pull requests for issues assigned to someone else.
- Pull requests that split one change into many to collect points, copy another contributor's work, or change only whitespace are closed.
- AI tools are fine, but you're responsible for every line: understand it, test it, and explain it in the pull request.
- Be kind and patient. Our [Code of Conduct](../CODE_OF_CONDUCT.md) applies everywhere in this project.

## Where to ask

- **An issue or your pull request:** comment on it here.
- **SWoC itself** (registration, points, leaderboard, certificates): the SWoC [Discord](https://discord.gg/eHkSQYnamb).

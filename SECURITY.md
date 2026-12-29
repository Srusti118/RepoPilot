# Security policy

RepoPilot reads untrusted text (issues, comments, diffs) and holds GitHub App credentials, so security reports are especially welcome.

## Reporting a vulnerability

**Please don't report security problems in public issues, pull requests or discussions.** Report them privately through GitHub:

1. Open the repository's **[Security](https://github.com/Srusti118/RepoPilot/security)** tab.
2. Click **Report a vulnerability** ([direct link](https://github.com/Srusti118/RepoPilot/security/advisories/new)).
3. Describe the problem. Only the maintainers can see the report.

If the button isn't there, open a public issue that says only "I'd like to report a security problem privately", with no details, and a maintainer will contact you.

A useful report includes what is affected, steps to reproduce or a small proof of concept, what an attacker could do with it, and any idea you have for a fix. Please give us a reasonable chance to fix the issue before telling anyone else about it.

## Scope

In scope:

- webhook and intake handling (`src/server.ts`, `src/intake/`), including authentication and the repository allowlist;
- permission checks on slash commands (`src/app.ts`);
- prompt injection that changes what RepoPilot *does*, for example getting past the output schema or the path checks (`src/ai/`, `src/intelligence/`, `src/pr/`);
- fork pull requests reaching repository secrets without a maintainer's `/repopilot qa`;
- the workflow template in `templates/` and this repository's own workflows in `.github/`.

Out of scope:

- vulnerabilities in GitHub, Anthropic or other third-party services (report those to them);
- an AI comment that is merely wrong or odd, since a person makes every final decision;
- denial of service through sheer traffic volume, and scanner output without a demonstrated impact;
- installations misconfigured against [docs/Setup.md](docs/Setup.md), such as a leaked `.env`.

## Supported versions

Only the latest commit on `main` gets security fixes.

## Running RepoPilot safely

- Keep `.env`, the App's private key and `REPOPILOT_INTAKE_TOKEN` out of git and out of browser code.
- Set `REPOPILOT_INTAKE_REPOS` whenever intake is on.
- Leave `qa.autoRunForForks` off: it lets fork code run with your repository's secrets.
- With a Claude key set, issue text, pull request diffs and the source files relevant to an issue are sent to Anthropic's API. Set `REPOPILOT_AI=off` if a repository's code must not leave your infrastructure.

# Decisions

Why RepoPilot works the way it does. If you want to change one of these, open an issue first.

| Decision | Why | What it costs |
|---|---|---|
| **It comments and reports checks; it never approves or merges** | A wrong suggestion is cheap, a wrong merge isn't. Maintainers keep responsibility | A person has to act on every result |
| **No database** | Self-hosting is one process with no migrations or backups. Issues, comments, labels and check runs already hold the state | History and counters are hard. Finding old state means searching GitHub |
| **AI is optional** | Contributors can run everything without a key, and an AI outage doesn't stop the workflow | Each AI step needs a second, rule-based path with its own tests |
| **AI answers must match a Zod schema** | Code reads typed fields instead of parsing prose. An answer that doesn't fit is dropped | Adding a field means changing the schema, prompt and renderer together |
| **Text from GitHub is never treated as instructions** | Anyone can open an issue, so it can contain a prompt injection. It's fenced, and model output is never executed | Prompts are longer |
| **QA runs in the repository's own workflow** | Projects keep their runners, secrets and test commands, and RepoPilot never runs their code | Each repository adds a workflow file |
| **QA on fork pull requests waits for a maintainer** | That workflow runs with the repository's secrets | One manual step for outside contributions |
| **One comment per stage, updated in place** | Ten pushes shouldn't mean ten comments | Earlier results are only in the comment's edit history |
| **`src/` is organised by workflow stage** | Work on QA or review stays in one folder, so contributors rarely collide | Code used by several stages needs a neutral home: `github/`, `render/` or `ai/` |

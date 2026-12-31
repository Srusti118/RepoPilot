# HTTP API

| Method and path | Purpose |
|---|---|
| `GET /health` | Returns `{"ok":true,"ai":true}`; `ai` says whether AI analysis is on |
| `POST /api/feedback/:owner/:repo` | Turn user feedback into an issue |
| `POST /api/errors/:owner/:repo` | Turn a runtime error into an issue, or count it on the existing one |
| `POST /api/sentry/:owner/:repo` | Turn a Sentry issue alert into an issue. Signed by Sentry, not by the intake token |
| `POST /api/github/webhooks` | GitHub's webhooks, verified with `WEBHOOK_SECRET` |

## Authentication

The two intake endpoints need `Authorization: Bearer <REPOPILOT_INTAKE_TOKEN>`. Call them **from your backend**: the token is a server secret. Set `REPOPILOT_INTAKE_REPOS` to limit which repositories they accept.

**Issues are public on public repositories.** Don't send names, emails or other personal data.

## `POST /api/feedback/:owner/:repo`

| Field | Type | Required | Limit |
|---|---|---|---|
| `title` | string | yes | 3 to 200 characters |
| `description` | string | yes | 1 to 20,000 characters |
| `url` | string | no | 2,000 |
| `appVersion` | string | no | 100 |
| `environment` | string | no | 200 |
| `metadata` | object of strings, numbers and booleans | no | |

```bash
curl -X POST https://repopilot.example.com/api/feedback/acme/shop \
  -H "Authorization: Bearer $REPOPILOT_INTAKE_TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"Checkout button does nothing","description":"Clicked Pay twice, nothing happened.","url":"/cart","appVersion":"2.4.1"}'
```

Returns `201` with `{"number": 12, "url": "https://github.com/acme/shop/issues/12"}`. The issue gets the `user-feedback` label.

## `POST /api/errors/:owner/:repo`

| Field | Type | Required | Limit |
|---|---|---|---|
| `message` | string | yes | 5,000 characters |
| `name` | string | no, default `Error` | 200 |
| `stack` | string | no | 20,000 |
| `url` | string | no | 2,000 |
| `release` | string | no | 100 |
| `environment` | string | no | 100 |
| `count` | integer: occurrences in this report | no, default `1` | 1,000,000 |

```bash
curl -X POST https://repopilot.example.com/api/errors/acme/shop \
  -H "Authorization: Bearer $REPOPILOT_INTAKE_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"TypeError","message":"items.reduce is not a function","stack":"...","release":"2.4.1","environment":"production"}'
```

Errors are grouped by a fingerprint of the name, the message without its ids, numbers and quoted values, and the first stack frame in your own code. A new error returns `201` with `"created": true`, and the issue gets the `automated-report` and `type:bug` labels. A known error with an open issue returns `200` with `"created": false` and adds a comment there.

## `POST /api/sentry/:owner/:repo`

Turns [Sentry issue alerts](https://docs.sentry.io/organization/integrations/integration-platform/) into issues, grouped the same way as `/api/errors`.

1. In Sentry, create an **internal integration** and turn on its **Alert Rule Action**.
2. Set its webhook URL to `https://your-repopilot.example.com/api/sentry/OWNER/REPO`.
3. Put the integration's **client secret** in `REPOPILOT_SENTRY_SECRET`.
4. Add the integration as an action of an issue alert rule.

Every request is checked against its `Sentry-Hook-Signature` header; a missing or wrong one gets `401`. Only `event_alert` requests create anything; other kinds get `202` and are ignored. `REPOPILOT_INTAKE_REPOS` applies here too.

The issue gets the error type, message, your own code's stack frames, release, environment and a link to the event in Sentry. User, request, breadcrumb, tag and local-variable data are never read, and emails, IP addresses, tokens and URL query strings are removed from messages. That removal is pattern-based, so it cannot catch a name or other free text inside an error message.

The 64 KB body limit applies. A very large event is refused with `400` and creates nothing.

## Errors

Error responses are JSON with an `error` field.

| Status | Meaning |
|---|---|
| `400` | The body isn't JSON, or is over 64 KB |
| `401` | Missing or wrong token |
| `403` | The repository isn't in `REPOPILOT_INTAKE_REPOS` |
| `404` | Unknown path, or RepoPilot isn't installed on that repository |
| `405` | Not a `POST` |
| `422` | Invalid fields, listed in `issues` as `{"path","message"}` |
| `503` | Intake is off because `REPOPILOT_INTAKE_TOKEN` isn't set |

## Known gap

Issues created through intake aren't triaged automatically yet: RepoPilot opens them itself, and its issue handler ignores bots. A maintainer can comment `/repopilot analyze` on one to run triage and Developer Mode.

# Examples

What RepoPilot posts at each stage, produced by the functions in [`src/render/markdown.ts`](../src/render/markdown.ts). The repository, people and code in the examples are fictional. Links inside the examples are placeholders.

---

## Issue analysis

Posted when an issue opens. A bug report may include Developer Mode. Contributor suggestions appear when assignment is enabled and the ranking finds candidates.

<!-- repopilot:issue-analysis -->

## 🧭 RepoPilot Issue Analysis



| Type | Severity |
|---|---|
| `bug` | 🟠 **high** |

**Summary:** Opening the checkout page with an empty cart crashes instead of showing a total of zero.

<sub>Severity rationale: It blocks the checkout page for every visitor with an empty cart.</sub>

### Reproduction steps

1. Open the shop in a new browser session.
2. Go straight to `/checkout` without adding anything.

**Expected:** The page shows a total of 0.

**Actual:** The page is blank and the console shows `TypeError: Cannot read properties of undefined`.

### ❓ Information needed from the reporter

- Which browser and version showed the error?

<details open>
<summary><h3>👩‍💻 Developer Mode</h3></summary>



`total()` in `src/cart/total.js` assumes the cart always has an `items` array. A new session has none.

#### 📂 Affected files

| File | Symbols | Why |
|---|---|---|
| `src/cart/total.js` | `total` | Reads `cart.items` without checking it exists. |

#### 🔍 Likely root cause _(confidence: high)_

`cart.items.reduce(...)` runs while `cart.items` is still `undefined`.

#### 🛠️ Suggested fix

1. Default `cart.items` to an empty array.
2. Add a test for a cart with no items.

#### ✅ Test cases

- **[unit] Empty cart** — Call `total({})` and assert it returns 0.

#### ⚠️ Risks

- Other code that reads `cart.items` may need the same default.

<sub>Difficulty: `good-first-issue`</sub>

</details>

### 👥 Suggested contributors

- @marlo-quince-example — 3 recent commits to `src/cart/total.js`; code owner

<sub>Based on recent commits to the affected files and CODEOWNERS. A maintainer can assign with `/repopilot assign @user`.</sub>

<sub>🤖 RepoPilot · reply `/repopilot help` for commands</sub>

---

## Review summary

Posted on a pull request when RepoPilot reviews it, once it is no longer a draft.

<!-- repopilot:review -->

## 🔎 RepoPilot Review



Defaults the cart's items to an empty list so `total()` returns 0 for a new session.

**Risk:** `medium` · **Findings:** 🟠 1 high · 🔵 1 low · **Files reviewed:** 2

**Addresses linked issue:** partially

> [!CAUTION]
> 1 blocking finding — the **RepoPilot Review** check will fail until resolved.

### Findings outside the diff

- 🔵 `src/cart/badge.js:12` **Same assumption in the cart badge** — The badge also reads `cart.items.length` directly.

### 🧪 Test gaps

- No test covers a `null` cart.

<details><summary>Files not reviewed (1)</summary>

- `package-lock.json`
</details>

<sub>RepoPilot comments only — it never approves or merges. A maintainer makes the final call.</sub>

<sub>🤖 RepoPilot · reply `/repopilot help` for commands</sub>

---

## Inline comment

RepoPilot posts findings on changed lines up to `review.maxComments`. Additional findings appear in the review summary.

🟠 **Still crashes when the cart is missing** _(high · bug)_

`cart.items` is now defaulted, but `cart` itself can be `null` before the session loads.

```suggestion
  const items = cart?.items ?? [];
```

---

## QA plan

Posted on a pull request when RepoPilot decides what QA the change needs.

<!-- repopilot:qa -->

## 🎯 Targeted QA

- Change is scoped — running only the relevant suites.
- `core`: 1 file
- `tests`: 1 file

**Suites:** `unit` `integration`

<details><summary>Change classification (2 files, 12 lines)</summary>

**core**
- `src/cart/total.js`

**tests**
- `test/cart/total.test.js`
</details>

<sub>Override with the `qa:full` / `qa:targeted` / `qa:skip` labels or `/repopilot qa full`.</sub>

---

## QA failure

Replaces the QA plan comment when the QA run fails or times out; the live comment starts with a mention of the pull request author.

<!-- repopilot:qa -->

## ❌ Adaptive QA failed

The QA run for this pull request failed. Suites: `unit` `integration`.

[Open the failing run](https://github.com/lanternfish-example-labs/parcel-shop/actions/runs/1000000001) to see which tests broke, push a fix, and RepoPilot will re-run QA automatically.

<sub>🤖 RepoPilot · reply `/repopilot help` for commands</sub>

---

## Verification report

Posted on a merged pull request after the configured health checks run; this one shows a failure.

<!-- repopilot:verification -->

## 🚨 Verification failed on `production`

| Check | Result | Status | Time |
|---|---|---|---|
| home | ✅ pass | 200 | 84 ms |
| checkout | ❌ Expected HTTP 200, got 500 | 500 | 212 ms |

A regression issue has been opened and the configured owners alerted.

<sub>🤖 RepoPilot · reply `/repopilot help` for commands</sub>

---

## Regression issue

Opened as a new issue when a post-merge health check fails.

**Issue title:** Regression after #42: checkout failing on production

## 🚨 Post-merge regression detected

Health checks failed on **production** after #42 (_Show a zero total for an empty cart_) was merged at `4f9c2a1`.

| Check | Result | Status | Time |
|---|---|---|---|
| home | ✅ pass | 200 | 84 ms |
| checkout | ❌ Expected HTTP 200, got 500 | 500 | 212 ms |

### Next steps

- Check whether #42 is the cause (author: @pebblewick-dev-example, merged by @marlo-quince-example).
- If so, revert or fix forward, then comment `/repopilot verify` on the PR to re-run verification.

cc @marlo-quince-example

<sub>🤖 RepoPilot · reply `/repopilot help` for commands</sub>

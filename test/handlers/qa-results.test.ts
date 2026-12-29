import { describe, expect, it } from "vitest";
import { parseQaRunTitle } from "../../src/handlers/qa-results.js";
import { fakeGitHub, probotWith } from "../support/github.js";

describe("parseQaRunTitle", () => {
  it("reads PR number, sha and suites from the workflow run-name", () => {
    expect(parseQaRunTitle("RepoPilot QA #42 @abc1234def (targeted: unit,e2e)")).toEqual({ prNumber: 42, sha: "abc1234def", suites: ["unit", "e2e"] });
    expect(parseQaRunTitle("RepoPilot QA #7 @abcdef0")).toEqual({ prNumber: 7, sha: "abcdef0", suites: [] });
    expect(parseQaRunTitle("CI")).toBeNull();
  });
});

describe("workflow_run.completed", () => {
  const HEAD = "abc1234def5678";
  const repository = { id: 1, name: "shop", full_name: "acme/shop", default_branch: "main", owner: { login: "acme" } };

  /** A pull request whose comments persist between runs, starting with RepoPilot's QA plan. */
  function shop() {
    const comments = [{ id: 1, user: { type: "Bot" }, body: "<!-- repopilot:qa -->\n\n## 🎯 Targeted QA" }];
    const gh = fakeGitHub({
      "GET /repos/acme/shop/pulls/12": { number: 12, head: { sha: HEAD }, user: { login: "alice" } },
      [`GET /repos/acme/shop/commits/${HEAD}/check-runs`]: { total_count: 1, check_runs: [{ id: 200 }] },
      "PATCH /repos/acme/shop/check-runs/200": {},
      "GET /repos/acme/shop/issues/12/comments": () => comments,
      "PATCH /repos/acme/shop/issues/comments/1": (body: any) => Object.assign(comments[0]!, body),
      "POST /repos/acme/shop/issues/12/comments": (body: any) => comments.push({ id: comments.length + 1, user: { type: "Bot" }, ...body }),
    });
    const finish = (conclusion: string, sha = HEAD) =>
      probotWith(gh.fetchImpl as typeof fetch).receive({
        id: "1",
        name: "workflow_run",
        payload: {
          action: "completed",
          repository,
          installation: { id: 1 },
          sender: { login: "maintainer", type: "User" },
          workflow_run: {
            path: ".github/workflows/repopilot-qa.yml",
            event: "workflow_dispatch",
            display_title: `RepoPilot QA #12 @${sha} (targeted: unit,e2e)`,
            conclusion,
            html_url: "https://github.com/acme/shop/actions/runs/9",
          },
        } as any,
      });
    return { calls: gh.calls, comments, finish };
  }

  it("replaces the failure comment when a re-run passes", async () => {
    const { comments, finish } = shop();
    await finish("failure");
    expect(comments[0]!.body).toContain("❌ Adaptive QA failed");
    expect(comments[0]!.body).toContain("@alice");

    await finish("success");
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain("✅ Adaptive QA passed");
    expect(comments[0]!.body).toContain("https://github.com/acme/shop/actions/runs/9");
    expect(comments[0]!.body).not.toContain("failed");
    expect(comments[0]!.body).not.toContain("@alice");
  });

  it("updates the plan comment on a first-time success", async () => {
    const { comments, finish } = shop();
    await finish("success");
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain("✅ Adaptive QA passed");
  });

  it("ignores runs for an older commit", async () => {
    const { calls, comments, finish } = shop();
    await finish("success", "0000000aaaa");
    expect(comments[0]!.body).toContain("🎯 Targeted QA");
    expect(calls.some((c) => c.method !== "GET")).toBe(false);
  });
});

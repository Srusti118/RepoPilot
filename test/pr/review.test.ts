import { describe, expect, it } from "vitest";
import type { AiProvider } from "../../src/ai/client.js";
import { disabledAi } from "../../src/ai/client.js";
import { DEFAULT_CONFIG } from "../../src/config.js";
import { linkedIssueNumbers, reviewPullRequest } from "../../src/pr/review.js";
import { PATCH } from "../support/fixtures.js";

describe("linkedIssueNumbers", () => {
  it("finds linked issues in a PR body", () => {
    expect(linkedIssueNumbers("Fixes #12, closes #3 and resolves: #4. See #99.")).toEqual([12, 3, 4]);
    expect(linkedIssueNumbers(null)).toEqual([]);
  });
});

describe("reviewPullRequest", () => {
  const files = [
    { filename: "src/total.js", status: "modified", additions: 3, deletions: 1, patch: PATCH },
    { filename: "package-lock.json", status: "modified", additions: 900, deletions: 800, patch: "@@ -1 +1 @@\n-a\n+b" },
  ];

  it("falls back to static checks and skips ignored files without AI", async () => {
    const result = await reviewPullRequest(disabledAi, { title: "Fix total", body: "", files, linkedIssues: [], config: DEFAULT_CONFIG.review });
    expect(result.source).toBe("heuristic");
    expect(result.inline).toHaveLength(2);
    expect(result.skippedFiles).toEqual(["package-lock.json"]);
    expect(result.testGaps).toHaveLength(1);
  });

  it("reports over-budget findings inline while keeping ignored files out of static checks", async () => {
    let prompt = "";
    const fakeAi: AiProvider = {
      enabled: true,
      async structured(request) {
        prompt = request.prompt;
        return null;
      },
    };
    const largeLine = "x".repeat(150_001);
    const result = await reviewPullRequest(fakeAi, {
      title: "Update scripts",
      body: "",
      files: [
        { filename: "src/large.js", status: "added", additions: 2, deletions: 0, patch: `@@ -0,0 +1,2 @@\n+${largeLine}\n+debugger;` },
        { filename: "dist/ignored.js", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+debugger;" },
        { filename: "src/small.js", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+const ok = true;" },
      ],
      linkedIssues: [],
      config: DEFAULT_CONFIG.review,
    });

    expect(result.inline).toMatchObject([{ path: "src/large.js", line: 2, title: "`debugger` statement" }]);
    expect(result.general).toEqual([]);
    expect(result.reviewedFiles).toBe(1);
    expect(result.skippedFiles).toContain("src/large.js");
    expect(prompt).toContain("+const ok = true;");
    expect(prompt).not.toContain(largeLine);
    expect(prompt).not.toContain("debugger;");
  });

  it("merges AI findings and moves out-of-diff lines to general findings", async () => {
    const fakeAi: AiProvider = {
      enabled: true,
      async structured() {
        return {
          summary: "Changes total() to sum prices.",
          risk: "medium",
          findings: [
            { path: "src/total.js", line: 11, severity: "high", category: "bug", title: "Crashes on null items", body: "i may be null", suggestion: "" },
            { path: "src/total.js", line: 99, severity: "low", category: "maintainability", title: "Far away", body: "x", suggestion: "" },
          ],
          testGaps: [],
          addressesLinkedIssue: "no-linked-issue",
        } as never;
      },
    };
    const result = await reviewPullRequest(fakeAi, { title: "Fix total", body: "", files, linkedIssues: [], config: DEFAULT_CONFIG.review });
    expect(result.source).toBe("ai");
    expect(result.inline.map((f) => f.line)).toEqual([11, 13, 12]);
    expect(result.general.map((f) => f.line)).toEqual([99]);
  });
});

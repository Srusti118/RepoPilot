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

  it("ignores PR template comments without losing visible links", () => {
    expect(linkedIssueNumbers("<!-- e.g. Closes #123 -->")).toEqual([]);
    expect(linkedIssueNumbers("Closes #12\n<!-- e.g. Fixes #123\nresolves #9 -->\nFixes #12, resolves #4")).toEqual([12, 4]);
    expect(linkedIssueNumbers("Closes <!-- example --> #9")).toEqual([]);
    expect(linkedIssueNumbers("Closes #12\n<!-- Fixes #9")).toEqual([12]);
  });

  it("ignores fenced blocks with backticks and tildes, including longer fences", () => {
    expect(linkedIssueNumbers("```md\nFixes #9\n```\nCloses #12")).toEqual([12]);
    expect(linkedIssueNumbers("  ~~~~md\r\nFixes #9\r\n~~~\r\nCloses #5\r\n~~~~~\r\nCloses #12")).toEqual([12]);
    expect(linkedIssueNumbers("Closes #12\n```\n<!-- Fixes #9\n```\nResolves #4")).toEqual([12, 4]);
    expect(linkedIssueNumbers("Closes #12\n~~~\nFixes #9")).toEqual([12]);
  });

  it("ignores inline code without hiding actual closing references", () => {
    expect(linkedIssueNumbers("`Fixes #9` and Closes #12")).toEqual([12]);
    expect(linkedIssueNumbers("``Fixes #9 and `Resolves #5` `` Closes #12")).toEqual([12]);
    expect(linkedIssueNumbers("```Fixes #9```\nCloses #12")).toEqual([12]);
    expect(linkedIssueNumbers("`<!-- Fixes #9` Closes #12")).toEqual([12]);
    expect(linkedIssueNumbers("`Fixes\n#9` Closes #12")).toEqual([12]);
    expect(linkedIssueNumbers("` unmatched Closes #12")).toEqual([12]);
    expect(linkedIssueNumbers("\\`literal Closes #12")).toEqual([12]);
  });

  it("preserves the scope and order of genuine same-repository references", () => {
    expect(linkedIssueNumbers("Closes owner/repo#3, resolves #4 and Fixes #4. Closing #9.")).toEqual([4]);
    expect(linkedIssueNumbers("`unmatched\n\nCloses #12\n`Fixes #9`")).toEqual([12]);
    expect(linkedIssueNumbers("Closes `example` #9. Resolves #4")).toEqual([4]);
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

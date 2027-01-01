import { describe, expect, it } from "vitest";
import type { AiProvider } from "../../src/ai/client.js";
import { disabledAi } from "../../src/ai/client.js";
import { DEFAULT_CONFIG } from "../../src/config.js";
import { AiReviewSchema, linkedIssueNumbers, reviewPullRequest } from "../../src/pr/review.js";
import { renderReviewBody } from "../../src/render/markdown.js";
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
    expect(result.addressesLinkedIssue).toBe("no-linked-issue");
  });

  it.each([false, true])("does not assess linked issues when AI returns no review (enabled: %s)", async (enabled) => {
    const ai: AiProvider = { ...disabledAi, enabled };
    const result = await reviewPullRequest(ai, {
      title: "Fix total", body: "Closes #12", files,
      linkedIssues: [{ number: 12, title: "Wrong total", body: "Totals are incorrect." }],
      config: DEFAULT_CONFIG.review,
    });
    expect(result.source).toBe("heuristic");
    expect(result.addressesLinkedIssue).toBe("not-checked");
    expect(renderReviewBody(result, [])).not.toContain("**Addresses linked issue:**");
  });

  it.each(["yes", "partially", "no"] as const)("preserves the AI linked-issue assessment: %s", async (assessment) => {
    const review = {
      summary: "Reviews total changes.", risk: "low", findings: [], testGaps: [],
      addressesLinkedIssue: assessment,
    };
    const ai: AiProvider = { enabled: true, async structured() { return review as never; } };
    const result = await reviewPullRequest(ai, {
      title: "Fix total", body: "Closes #12", files,
      linkedIssues: [{ number: 12, title: "Wrong total", body: "Totals are incorrect." }],
      config: DEFAULT_CONFIG.review,
    });
    expect(result.source).toBe("ai");
    expect(renderReviewBody(result, [])).toContain(`**Addresses linked issue:** ${assessment}`);
    expect(AiReviewSchema.safeParse({ ...review, addressesLinkedIssue: "not-checked" }).success).toBe(false);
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

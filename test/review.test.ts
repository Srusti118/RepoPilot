import { describe, expect, it } from "vitest";
import type { AiProvider } from "../src/ai/client.js";
import { disabledAi } from "../src/ai/client.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { parsePatch } from "../src/pr/diff.js";
import { missingTests, severityAtLeast, staticFindings } from "../src/pr/findings.js";
import { linkedIssueNumbers, reviewPullRequest } from "../src/pr/review.js";

const PATCH = `@@ -10,4 +10,6 @@ export function total(items) {
   let sum = 0;
-  for (const i of items) sum += i;
+  for (const i of items) sum += i.price;
+  console.log("total", sum);
+  debugger;
   return sum;
 }
\\ No newline at end of file`;

describe("parsePatch", () => {
  it("maps added and context lines to new-side line numbers", () => {
    const { commentable, added } = parsePatch(PATCH);
    expect([...commentable]).toEqual([10, 11, 12, 13, 14, 15]);
    expect(added.map((a) => a.line)).toEqual([11, 12, 13]);
  });

  it("handles multiple hunks", () => {
    const { added } = parsePatch("@@ -1,1 +1,1 @@\n-a\n+b\n@@ -20,0 +20,2 @@\n+c\n+d");
    expect(added).toEqual([
      { line: 1, text: "b" },
      { line: 20, text: "c" },
      { line: 21, text: "d" },
    ]);
  });
});

describe("staticFindings", () => {
  it("flags debug statements in source files", () => {
    const findings = staticFindings([{ filename: "src/total.js", status: "modified", additions: 3, deletions: 1, patch: PATCH }]);
    expect(findings.map((f) => [f.line, f.title])).toEqual([
      [12, "Leftover console logging"],
      [13, "`debugger` statement"],
    ]);
  });

  it("flags secrets anywhere and .only in tests", () => {
    const findings = staticFindings([
      { filename: "config/keys.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const key = 'AKIAABCDEFGHIJKLMNOP';" },
      { filename: "src/a.test.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1,2 @@\n+it.only('works', () => {});\n+console.log('x');" },
    ]);
    expect(findings.map((f) => [f.path, f.severity, f.title])).toEqual([
      ["config/keys.ts", "critical", "Possible secret committed"],
      ["src/a.test.ts", "high", "Focused test left in"],
    ]);
  });
});

describe("helpers", () => {
  it("detects missing tests", () => {
    expect(missingTests([{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }])).toBe(true);
    expect(
      missingTests([
        { filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 },
        { filename: "src/a.test.ts", status: "modified", additions: 1, deletions: 0 },
      ]),
    ).toBe(false);
    expect(missingTests([{ filename: "README.md", status: "modified", additions: 1, deletions: 0 }])).toBe(false);
  });

  it("compares severities against a threshold", () => {
    expect(severityAtLeast("critical", "high")).toBe(true);
    expect(severityAtLeast("medium", "high")).toBe(false);
    expect(severityAtLeast("critical", "never")).toBe(false);
  });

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

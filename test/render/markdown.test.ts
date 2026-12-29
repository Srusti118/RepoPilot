import { describe, expect, it } from "vitest";
import { classifyFiles } from "../../src/qa/classify.js";
import { renderQaPlan, renderRegressionIssue, renderReviewBody } from "../../src/render/markdown.js";

describe("renderers", () => {
  it("renders a QA plan with its classification", () => {
    const md = renderQaPlan(
      { mode: "targeted", suites: ["unit", "e2e"], reasons: ["Change is scoped."] },
      classifyFiles([{ filename: "src/components/A.tsx" }]),
    );
    expect(md).toContain("<!-- repopilot:qa -->");
    expect(md).toContain("🎯 Targeted QA");
    expect(md).toContain("`unit` `e2e`");
  });

  it("renders a regression issue naming the PR and the failing check", () => {
    const { title, body } = renderRegressionIssue({
      prNumber: 12,
      prTitle: "Speed up checkout",
      prAuthor: "alice",
      mergedBy: "bob",
      target: "production",
      sha: "abcdef1234567",
      results: [
        { name: "home", url: "https://x", ok: true, status: 200, durationMs: 20 },
        { name: "checkout", url: "https://x/checkout", ok: false, status: 502, durationMs: 40, problem: "Expected HTTP 200, got 502" },
      ],
      alert: ["@org/oncall"],
    });
    expect(title).toBe("Regression after #12: checkout failing on production");
    expect(body).toContain("@alice");
    expect(body).toContain("cc @org/oncall");
    expect(body).toContain("abcdef1");
  });
});

describe("large pull requests", () => {
  const COMMENT_LIMIT = 65_000;
  const longPath = (name: string) => `packages/${"nested-directory/".repeat(12)}${name}`;
  const plan = { mode: "full" as const, suites: ["unit"], reasons: ["Broad change."] };

  it("keeps a QA plan for thousands of files under GitHub's limit, with exact totals", () => {
    const names = ["a.md", "a.test.ts", "package.json", "a.sql", "Dockerfile", "a.ini", "a.css", "a.proto", "a.go"];
    const files = Array.from({ length: 3000 }, (_, i) => ({ filename: longPath(`${i}/${names[i % names.length]}`), additions: 1, deletions: 0 }));
    const classification = classifyFiles(files);
    expect(classification.categories).toHaveLength(9);

    const md = renderQaPlan(plan, classification);
    expect(md.length).toBeLessThan(COMMENT_LIMIT);
    expect(md).toContain("Change classification (3000 files, 3000 lines)");
    const shown = md.match(/^- `packages/gm)!.length;
    const hidden = [...md.matchAll(/…and ([\d,]+) more/g)].reduce((sum, m) => sum + Number(m[1]!.replace(",", "")), 0);
    expect(shown + hidden).toBe(3000);
    expect(md).toContain("</details>");
  });

  it("limits the skipped files in a review comment", () => {
    const md = renderReviewBody(
      {
        summary: "s",
        risk: "low",
        inline: [],
        general: [],
        testGaps: [],
        addressesLinkedIssue: "no-linked-issue",
        source: "ai",
        reviewedFiles: 1,
        skippedFiles: Array.from({ length: 3000 }, (_, i) => longPath(`${i}.ts`)),
      },
      [],
    );
    expect(md.length).toBeLessThan(COMMENT_LIMIT);
    expect(md).toContain("Files not reviewed (3000)");
    expect(md).toContain("- …and 2,950 more\n</details>");
  });

  it("lists every file of a small pull request", () => {
    const files = Array.from({ length: 50 }, (_, i) => ({ filename: `src/${i}.go` }));
    const md = renderQaPlan(plan, classifyFiles(files));
    expect(md).toContain(`**core**\n${files.map((f) => `- \`${f.filename}\``).join("\n")}\n</details>`);
    expect(md).not.toContain("more");
  });
});

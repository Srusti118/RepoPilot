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

  it("caps file lists in large QA plans under GitHub's comment limit", () => {
    const files = Array.from({ length: 3000 }, (_, i) => ({
      filename: `packages/service-${i}/src/components/VeryLongComponentName_${i}.tsx`,
    }));
    const md = renderQaPlan(
      { mode: "full", suites: ["unit"], reasons: ["Large monorepo change."] },
      classifyFiles(files),
    );
    expect(md.length).toBeLessThan(65_000);
    expect(md).toContain("3000 files");
    expect(md).toContain("…and 2,950 more");
  });

  it("caps skipped files in large review bodies under GitHub's comment limit", () => {
    const skippedFiles = Array.from(
      { length: 3000 },
      (_, i) => `packages/service-${i}/src/generated/LongGeneratedFile_${i}.ts`,
    );
    const md = renderReviewBody(
      {
        source: "heuristic",
        summary: "Reviewed core files.",
        risk: "low",
        inline: [],
        general: [],
        testGaps: [],
        skippedFiles,
        reviewedFiles: 10,
        addressesLinkedIssue: "no-linked-issue",
      },
      [],
    );
    expect(md.length).toBeLessThan(65_000);
    expect(md).toContain("Files not reviewed (3000)");
    expect(md).toContain("…and 2,950 more");
  });
});

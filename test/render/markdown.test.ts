import { describe, expect, it } from "vitest";
import { classifyFiles } from "../../src/qa/classify.js";
import { renderQaPlan, renderRegressionIssue } from "../../src/render/markdown.js";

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
        { name: "home", url: "https://x", ok: true, status: 200, durationMs: 20, attempts: 1 },
        { name: "checkout", url: "https://x/checkout", ok: false, status: 502, durationMs: 40, attempts: 3, problem: "Expected HTTP 200, got 502" },
      ],
      alert: ["@org/oncall"],
    });
    expect(title).toBe("Regression after #12: checkout failing on production");
    expect(body).toContain("@alice");
    expect(body).toContain("cc @org/oncall");
    expect(body).toContain("abcdef1");
    expect(body).toContain("| Check | Result | Status | Attempts | Time |");
    expect(body).toContain("| checkout | ❌ Expected HTTP 200, got 502 | 502 | 3 | 40 ms |");
  });
});

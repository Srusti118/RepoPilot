import { describe, expect, it } from "vitest";
import { classifyFiles } from "../../src/qa/classify.js";
import { renderInlineComment, renderQaPlan, renderRegressionIssue } from "../../src/render/markdown.js";

describe("renderInlineComment", () => {
  const finding = {
    path: "README.md",
    line: 5,
    severity: "low",
    category: "style",
    title: "Clarify the example",
    body: "Show the expected output.",
  } as const;
  const comment = "🔵 **Clarify the example** _(low · style)_\n\nShow the expected output.";

  it("keeps a fenced code block and the text after it inside the suggestion", () => {
    const suggestion = "```js\nconsole.log(42);\n```\nThis prints 42.";
    const md = renderInlineComment({ ...finding, suggestion });
    expect(md).toBe([comment, "", "````suggestion", suggestion, "````"].join("\n"));
  });

  it("uses one more backtick than the longest run in the suggestion", () => {
    const suggestion = "Use `code` inside ````` or ``` fences.";
    const md = renderInlineComment({ ...finding, suggestion });
    expect(md).toBe([comment, "", "``````suggestion", suggestion, "``````"].join("\n"));
  });

  it("keeps the original formatting for an ordinary suggestion", () => {
    const md = renderInlineComment({ ...finding, suggestion: "This prints 42.\n" });
    expect(md).toBe([comment, "", "```suggestion", "This prints 42.", "```"].join("\n"));
  });
});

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

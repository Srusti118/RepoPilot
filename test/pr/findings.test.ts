import { describe, expect, it } from "vitest";
import { missingTests, severityAtLeast, staticFindings } from "../../src/pr/findings.js";
import { PATCH } from "../support/fixtures.js";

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
});

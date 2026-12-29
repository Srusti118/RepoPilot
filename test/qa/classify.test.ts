import { describe, expect, it } from "vitest";
import { classifyFiles } from "../../src/qa/classify.js";

const files = (...names: string[]) => names.map((filename) => ({ filename, additions: 5, deletions: 1 }));

describe("classifyFiles", () => {
  it("sorts files into categories with tests winning over ui", () => {
    const c = classifyFiles(files("src/components/Button.tsx", "src/components/Button.test.tsx", "README.md", "src/api/users.ts", "src/lib/math.ts"));
    expect(c.byCategory).toEqual({
      ui: ["src/components/Button.tsx"],
      tests: ["src/components/Button.test.tsx"],
      docs: ["README.md"],
      api: ["src/api/users.ts"],
      core: ["src/lib/math.ts"],
    });
    expect(c.totalFiles).toBe(5);
    expect(c.totalLines).toBe(30);
  });

  it("detects dependency, database and infrastructure changes", () => {
    const c = classifyFiles(files("package.json", "db/migrations/001_init.sql", ".github/workflows/ci.yml"));
    expect(c.categories).toEqual(["database", "dependencies", "infrastructure"]);
  });

  it("lets custom categories take precedence", () => {
    const c = classifyFiles(files("src/payments/charge.ts"), { payments: ["src/payments/**"] });
    expect(c.byCategory).toEqual({ payments: ["src/payments/charge.ts"] });
  });
});

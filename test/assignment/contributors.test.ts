import { describe, expect, it } from "vitest";
import { ownersFor, parseCodeowners, scoreContributors } from "../../src/assignment/contributors.js";

describe("contributors", () => {
  const codeowners = parseCodeowners(`
# Default owner
*            @lead
/src/api/    @api-dev @org/backend
*.css        @designer
`);

  it("resolves CODEOWNERS with last-match-wins", () => {
    expect(ownersFor("src/api/users.ts", codeowners)).toEqual(["@api-dev", "@org/backend"]);
    expect(ownersFor("web/styles/app.css", codeowners)).toEqual(["@designer"]);
    expect(ownersFor("README.md", codeowners)).toEqual(["@lead"]);
  });

  it("weights recent commits and code ownership, ignoring bots and teams", () => {
    const now = new Date("2026-12-01T00:00:00Z");
    const suggestions = scoreContributors({
      now,
      codeowners,
      exclude: ["lead"],
      commitsByFile: {
        "src/api/users.ts": [
          { login: "alice", date: "2026-11-25T00:00:00Z" },
          { login: "alice", date: "2026-11-01T00:00:00Z" },
          { login: "bob", date: "2023-01-01T00:00:00Z" },
          { login: "bob", date: "2023-01-02T00:00:00Z" },
          { login: "bob", date: "2023-01-03T00:00:00Z" },
          { login: "dependabot[bot]", date: "2026-11-30T00:00:00Z" },
        ],
      },
    });
    expect(suggestions.map((s) => s.login)).toEqual(["api-dev", "alice", "bob"]);
    expect(suggestions[0]!.reasons[0]).toContain("CODEOWNER");
    expect(suggestions[1]!.reasons[0]).toBe("2 commits to `src/api/users.ts`");
  });
});

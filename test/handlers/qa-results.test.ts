import { describe, expect, it } from "vitest";
import { parseQaRunTitle } from "../../src/handlers/qa-results.js";

describe("parseQaRunTitle", () => {
  it("reads PR number, sha and suites from the workflow run-name", () => {
    expect(parseQaRunTitle("RepoPilot QA #42 @abc1234def (targeted: unit,e2e)")).toEqual({ prNumber: 42, sha: "abc1234def", suites: ["unit", "e2e"] });
    expect(parseQaRunTitle("RepoPilot QA #7 @abcdef0")).toEqual({ prNumber: 7, sha: "abcdef0", suites: [] });
    expect(parseQaRunTitle("CI")).toBeNull();
  });
});

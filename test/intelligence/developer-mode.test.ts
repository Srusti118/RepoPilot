import { describe, expect, it } from "vitest";
import { disabledAi } from "../../src/ai/client.js";
import { analyzeForDeveloper } from "../../src/intelligence/developer-mode.js";
import { heuristicTriage } from "../../src/intelligence/triage.js";
import { BUG } from "../support/fixtures.js";

describe("Developer Mode", () => {
  it("returns a keyword-based starting point without AI", async () => {
    const triage = heuristicTriage(BUG);
    const dev = await analyzeForDeveloper(disabledAi, {
      issue: BUG,
      triage,
      filePaths: ["src/components/CheckoutForm.tsx"],
      files: [],
      rankedPaths: ["src/components/CheckoutForm.tsx"],
    }, { owner: "acme", repo: "shop" });
    expect(dev.source).toBe("heuristic");
    expect(dev.confidence).toBe("low");
    expect(dev.affectedFiles.map((f) => f.path)).toEqual(["src/components/CheckoutForm.tsx"]);
    expect(dev.testCases).toHaveLength(1);
  });

  it("drops AI-cited paths that don't exist", async () => {
    const ai = {
      enabled: true,
      async structured() {
        return {
          overview: "o",
          affectedFiles: [
            { path: "src/components/CheckoutForm.tsx", symbols: ["handlePay"], reason: "r" },
            { path: "src/imaginary.ts", symbols: [], reason: "r" },
          ],
          rootCause: "c",
          confidence: "high",
          suggestedFix: [],
          testCases: [],
          risks: [],
          difficulty: "good-first-issue",
        } as never;
      },
    };
    const dev = await analyzeForDeveloper(ai, {
      issue: BUG,
      triage: heuristicTriage(BUG),
      filePaths: ["src/components/CheckoutForm.tsx"],
      files: [],
      rankedPaths: [],
    }, { owner: "acme", repo: "shop" });
    expect(dev.affectedFiles.map((f) => f.path)).toEqual(["src/components/CheckoutForm.tsx"]);
  });
});

import { describe, expect, it } from "vitest";
import { disabledAi } from "../../src/ai/client.js";
import { extractKeywords, heuristicTriage, triageIssue } from "../../src/intelligence/triage.js";
import { BUG } from "../support/fixtures.js";

describe("heuristic triage", () => {
  it("classifies a crash report as a high-severity bug with steps", () => {
    const t = heuristicTriage(BUG);
    expect(t.type).toBe("bug");
    expect(t.severity).toBe("high");
    expect(t.reproductionSteps).toEqual(["Open /cart", "Remove all items", "Click Pay"]);
    expect(t.expectedBehavior).toContain("cart is empty");
    expect(t.actualBehavior).toContain("White screen");
    expect(t.source).toBe("heuristic");
  });
    it("treats unexpected behaviour as actual behaviour", () => {
    const t = heuristicTriage({
      title: "Bug report",
      body: "### Unexpected behaviour\nIt exploded",
    });

    expect(t.actualBehavior).toBe("It exploded");
    expect(t.expectedBehavior).toBe("");
  });

  it.each(["Expected behavior", "Expected behaviour"])(
    "recognizes the %s heading",
    (heading) => {
      const t = heuristicTriage({
        title: "Bug report",
        body: `### ${heading}\nIt should work`,
      });

      expect(t.expectedBehavior).toBe("It should work");
      expect(t.actualBehavior).toBe("");
    },
  );
  it("rates security problems critical", () => {
    expect(heuristicTriage({ title: "Bug: XSS in comment rendering", body: "script tags execute" }).severity).toBe("critical");
  });

  it("treats feature requests as low severity", () => {
    const t = heuristicTriage({ title: "Feature request: dark mode", body: "It would be nice to have a dark theme." });
    expect(t.type).toBe("feature");
    expect(t.severity).toBe("low");
  });

  it("asks for reproduction steps when a bug report has none", () => {
    expect(heuristicTriage({ title: "Login is broken", body: "It fails." }).missingInformation).toEqual(["Steps to reproduce"]);
  });

  it("uses the heuristic path when AI is disabled", async () => {
    expect((await triageIssue(disabledAi, BUG)).source).toBe("heuristic");
  });

  it("extracts code-like keywords", () => {
    expect(extractKeywords(BUG.body)).toEqual(expect.arrayContaining(["TypeError: items.reduce is not a function", "CheckoutForm.tsx"]));
  });
});

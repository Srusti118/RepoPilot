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

  it("doesn't mistake other lists for reproduction steps", () => {
    const t = heuristicTriage({ title: "App crashes", body: "It crashed.\n\n### Environment\n- macOS 15\n- Node 22\n\n### Logs\n1. boot\n2. panic" });
    expect(t.reproductionSteps).toEqual([]);
    expect(t.missingInformation).toEqual(["Steps to reproduce"]);
    expect(heuristicTriage({ title: "App crashes", body: "It crashed.\n- macOS 15" }).reproductionSteps).toEqual([]);
  });

  it("reads a numbered list without headings, and bullets under a steps heading", () => {
    const steps = ["Open the app", "Click Save"];
    expect(heuristicTriage({ title: "App crashes", body: "It crashed.\n\n1. Open the app\n2) Click Save" }).reproductionSteps).toEqual(steps);
    expect(heuristicTriage({ title: "App crashes", body: "### Steps to reproduce\n- Open the app\n* Click Save" }).reproductionSteps).toEqual(steps);
  });

  it("uses the heuristic path when AI is disabled", async () => {
    expect((await triageIssue(disabledAi, BUG)).source).toBe("heuristic");
  });

  it("extracts code-like keywords", () => {
    expect(extractKeywords(BUG.body)).toEqual(expect.arrayContaining(["TypeError: items.reduce is not a function", "CheckoutForm.tsx"]));
  });
});

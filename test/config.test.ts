import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, parseConfig } from "../src/config.js";

describe("config", () => {
  it("fills every default from an empty file", () => {
    expect(DEFAULT_CONFIG.features.adaptiveQa).toBe(true);
    expect(DEFAULT_CONFIG.qa.workflow).toBe("repopilot-qa.yml");
    expect(DEFAULT_CONFIG.review.blockingSeverity).toBe("critical");
    expect(DEFAULT_CONFIG.assignment.suggestOnly).toBe(true);
    expect(DEFAULT_CONFIG.verification).toMatchObject({ retries: 2, retryDelayMs: 5000 });
  });

  it("keeps defaults for fields not set in a partial section", () => {
    const config = parseConfig({ qa: { mode: "full" }, verification: { healthChecks: [{ name: "home", url: "https://example.com" }] } });
    expect(config.qa.workflow).toBe("repopilot-qa.yml");
    expect(config.verification.healthChecks[0]).toMatchObject({ expectStatus: 200, timeoutMs: 10_000 });
  });

  it("supports disabling retries and a zero delay", () => {
    expect(parseConfig({ verification: { retries: 0, retryDelayMs: 0 } }).verification)
      .toMatchObject({ retries: 0, retryDelayMs: 0 });
  });

  it.each([
    { retries: -1 }, { retries: 6 }, { retries: 1.5 },
    { retryDelayMs: -1 }, { retryDelayMs: 30_001 }, { retryDelayMs: 1.5 },
  ])("rejects invalid retry settings: %j", (verification) => {
    expect(() => parseConfig({ verification })).toThrow();
  });

  it("rejects invalid values", () => {
    expect(() => parseConfig({ qa: { mode: "sometimes" } })).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { parseCommand } from "../src/handlers/commands.js";
import { parseQaRunTitle } from "../src/handlers/qa-results.js";
import { fingerprint } from "../src/intake/intake.js";
import { renderQaPlan, renderRegressionIssue } from "../src/render/markdown.js";
import { classifyFiles } from "../src/qa/classify.js";
import { runHealthChecks } from "../src/verify/health.js";

describe("parseCommand", () => {
  it("parses commands and arguments", () => {
    expect(parseCommand("/repopilot qa full")).toEqual({ name: "qa", mode: "full" });
    expect(parseCommand("/repopilot qa")).toEqual({ name: "qa" });
    expect(parseCommand("Thanks!\n/repopilot assign @octo-cat")).toEqual({ name: "assign", login: "octo-cat" });
    expect(parseCommand("/repopilot")).toEqual({ name: "help" });
    expect(parseCommand("/repopilot triage")).toEqual({ name: "analyze" });
  });

  it("rejects malformed input and ignores ordinary comments", () => {
    expect(parseCommand("/repopilot qa sometimes")).toEqual({ name: "unknown", raw: "/repopilot qa sometimes" });
    expect(parseCommand("/repopilot assign")).toMatchObject({ name: "unknown" });
    expect(parseCommand("/repopilot deploy")).toMatchObject({ name: "unknown" });
    expect(parseCommand("looks good to me")).toBeNull();
    expect(parseCommand("I ran /repopilot qa yesterday")).toBeNull();
  });
});

describe("parseQaRunTitle", () => {
  it("reads PR number, sha and suites from the workflow run-name", () => {
    expect(parseQaRunTitle("RepoPilot QA #42 @abc1234def (targeted: unit,e2e)")).toEqual({ prNumber: 42, sha: "abc1234def", suites: ["unit", "e2e"] });
    expect(parseQaRunTitle("RepoPilot QA #7 @abcdef0")).toEqual({ prNumber: 7, sha: "abcdef0", suites: [] });
    expect(parseQaRunTitle("CI")).toBeNull();
  });
});

describe("runHealthChecks", () => {
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("down")) throw new TypeError("fetch failed");
    if (u.includes("500")) return new Response("boom", { status: 500 });
    return new Response("<title>Shop</title> status: ok", { status: 200 });
  }) as typeof fetch;

  it("reports status, body and network failures", async () => {
    const results = await runHealthChecks(
      [
        { name: "home", url: "https://app.test/", expectStatus: 200, expectBodyContains: "status: ok", timeoutMs: 1000 },
        { name: "api", url: "https://app.test/500", expectStatus: 200, timeoutMs: 1000 },
        { name: "body", url: "https://app.test/", expectStatus: 200, expectBodyContains: "missing", timeoutMs: 1000 },
        { name: "dns", url: "https://down.test/", expectStatus: 200, timeoutMs: 1000 },
      ],
      fakeFetch,
    );
    expect(results.map((r) => r.ok)).toEqual([true, false, false, false]);
    expect(results[1]!.problem).toBe("Expected HTTP 200, got 500");
    expect(results[2]!.problem).toContain("does not contain");
    expect(results[3]!.problem).toContain("fetch failed");
  });
});

describe("fingerprint", () => {
  it("groups errors that differ only in ids and numbers", () => {
    const stack = "TypeError: x\n    at render (webpack:///src/Cart.tsx:10:5)\n    at node_modules/react/index.js:1:1";
    const a = fingerprint({ name: "TypeError", message: "Cannot read 'id' of order 123", stack });
    const b = fingerprint({ name: "TypeError", message: "Cannot read 'sku' of order 987", stack: stack.replace("10:5", "11:9") });
    const c = fingerprint({ name: "TypeError", message: "Cannot read 'id' of order 123", stack: stack.replace("render", "submit") });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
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

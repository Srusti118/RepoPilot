import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runHealthChecks } from "../../src/verify/health.js";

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

  it("sends the package.json version in the user agent", async () => {
    const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    const userAgents: (string | null)[] = [];
    const recordingFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      userAgents.push(new Headers(init?.headers).get("user-agent"));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    await runHealthChecks([{ name: "home", url: "https://app.test/", expectStatus: 200, timeoutMs: 1000 }], recordingFetch);
    expect(userAgents).toEqual([`RepoPilot-Verification/${version}`]);
  });
});

import { describe, expect, it, vi } from "vitest";
import { ProbotOctokit } from "probot";
import { parseConfig } from "../../src/config.js";
import { verifyDeployment } from "../../src/handlers/verification.js";
import { fakeGitHub } from "../support/github.js";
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
      { retries: 0, retryDelayMs: 0 },
    );
    expect(results.map((r) => r.ok)).toEqual([true, false, false, false]);
    expect(results.every((r) => r.attempts === 1)).toBe(true);
    expect(results[1]!.problem).toBe("Expected HTTP 200, got 500");
    expect(results[2]!.problem).toContain("does not contain");
    expect(results[3]!.problem).toContain("fetch failed");
  });

  const checks = [
    { name: "healthy", url: "https://app.test/healthy", expectStatus: 200, timeoutMs: 1000 },
    { name: "recover", url: "https://app.test/recover", expectStatus: 200, timeoutMs: 1000 },
    { name: "down", url: "https://app.test/down", expectStatus: 200, timeoutMs: 1000 },
  ];

  it("retries only failed checks, stops after success, and reports exhausted attempts", async () => {
    const counts = new Map<string, number>();
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const key = String(url);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return new Response("", { status: key.endsWith("healthy") || (key.endsWith("recover") && count === 2) ? 200 : 503 });
    });
    const wait = vi.fn(async (_ms: number) => {});
    const results = await runHealthChecks(checks, fetchImpl, undefined, wait);
    expect(results.map(({ ok, status, attempts }) => ({ ok, status, attempts }))).toEqual([
      { ok: true, status: 200, attempts: 1 },
      { ok: true, status: 200, attempts: 2 },
      { ok: false, status: 503, attempts: 3 },
    ]);
    expect(results[1]!.problem).toBeUndefined();
    expect(results[2]!.problem).toContain("got 503");
    expect([...counts.values()]).toEqual([1, 2, 3]);
    expect(wait.mock.calls).toEqual([[5000], [5000], [5000]]);
  });

  it("recovers from a network error and a body mismatch with fresh timeouts", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("temporary failure"))
      .mockResolvedValueOnce(new Response("not ready", { status: 200 }))
      .mockResolvedValueOnce(new Response("status: ok", { status: 200 }));
    const wait = vi.fn(async (_ms: number) => {});
    const result = await runHealthChecks([{ ...checks[0]!, expectBodyContains: "status: ok" }], fetchImpl,
      { retries: 2, retryDelayMs: 25 }, wait);
    expect(result[0]).toMatchObject({ ok: true, attempts: 3, status: 200 });
    expect(result[0]!.problem).toBeUndefined();
    expect(wait.mock.calls).toEqual([[25], [25]]);
    const signals = fetchImpl.mock.calls.map(([, init]) => init?.signal);
    expect(new Set(signals).size).toBe(3);
  });

  it("does not wait or retry with retries set to zero", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));
    const wait = vi.fn(async (_ms: number) => {});
    const results = await runHealthChecks([checks[0]!], fetchImpl, { retries: 0, retryDelayMs: 5000 }, wait);
    expect(results[0]).toMatchObject({ ok: false, attempts: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe("verifyDeployment with retries", () => {
  const repo = { owner: "acme", repo: "shop" };
  const prs = [{ number: 12, title: "Fix checkout", body: "Closes #7", author: "alice", mergeSha: "abcdef123" }];
  const config = parseConfig({
    verification: { retries: 1, retryDelayMs: 0, healthChecks: [{ name: "home", url: "https://app.test/" }] },
  });

  it.each([true, false])("reports the final outcome after retry (recovers: %s)", async (recovers) => {
    const gh = fakeGitHub({
      "GET /repos/acme/shop/issues/12/comments": [],
      "POST /repos/acme/shop/issues/12/comments": { id: 1 },
      "POST /repos/acme/shop/labels": {},
      "POST /repos/acme/shop/issues/7/labels": [],
      "POST /repos/acme/shop/issues/7/comments": { id: 2 },
      "POST /repos/acme/shop/issues": { number: 88 },
    });
    const octokit = new ProbotOctokit({
      auth: "test",
      request: { fetch: gh.fetchImpl },
      retry: { enabled: false },
      throttle: { enabled: false },
    });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: recovers ? 200 : 503 }));
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await expect(verifyDeployment({ octokit, repo, log, config, fetchImpl }, prs, "production"))
      .resolves.toBe(recovers ? "healthy" : "regression");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const comment = gh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues/12/comments");
    expect(comment?.body.body).toContain(recovers ? "| 200 | 2 |" : "| 503 | 2 |");
    const regressions = gh.calls.filter((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues");
    expect(regressions).toHaveLength(recovers ? 0 : 1);
    if (!recovers) expect(regressions[0]?.body.body).toContain("| 503 | 2 |");
  });
});

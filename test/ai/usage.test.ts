import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ClaudeProvider, createAiProvider, disabledAi } from "../../src/ai/client.js";
import { UsageTracker } from "../../src/ai/usage.js";
import { triageIssue } from "../../src/intelligence/triage.js";
import { analyzeForDeveloper } from "../../src/intelligence/developer-mode.js";
import { reviewPullRequest } from "../../src/pr/review.js";
import { DEFAULT_CONFIG } from "../../src/config.js";

const repo = { owner: "Acme", repo: "Shop" };
const schema = z.object({ answer: z.string() });
const request = { repo, task: "triage" as const, schema, system: "private system", prompt: "private prompt" };
const tokens = { input_tokens: 2, output_tokens: 3, cache_creation_input_tokens: 5, cache_read_input_tokens: 7 };

type Response = { usage?: typeof tokens; stop_reason: string; parsed_output: unknown };
function deferred() {
  let resolve!: (value: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup(limit?: number) {
  const pending: ReturnType<typeof deferred>[] = [];
  const stream = vi.fn(() => {
    const call = deferred();
    pending.push(call);
    return { on: vi.fn(), finalMessage: () => call.promise };
  });
  const client = { beta: { messages: { stream } } } as unknown as Anthropic;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { ai: new ClaudeProvider(log, "test-model", client, limit), pending, stream, log };
}
const response = (stop_reason = "end_turn", usage: Response["usage"] = tokens, parsed_output: unknown = { answer: "ok" }): Response => ({ stop_reason, usage, parsed_output });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-30T23:59:59Z")); });
afterEach(() => { vi.useRealTimers(); });

describe("token usage and limits", () => {
  it("accumulates all four categories, blocks at the limit and isolates repositories", async () => {
    const { ai, pending, stream, log } = setup(34);
    for (let i = 0; i < 2; i++) {
      const result = ai.structured(request);
      pending[i]!.resolve(response());
      expect(await result).toEqual({ answer: "ok" });
    }
    expect(log.info.mock.calls[1]?.[0]).toMatchObject({ repository: "acme/shop", task: "triage", model: "test-model", inputTokens: 2, outputTokens: 3, cacheCreationTokens: 5, cacheReadTokens: 7, totalTokens: 17, dailyConsumption: 34, limit: 34, outcome: "success" });
    expect(await ai.structured(request)).toBeNull();
    expect(stream).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: "blocked", dailyConsumption: 34 }), expect.stringContaining("limit"));
    const other = ai.structured({ ...request, repo: { owner: "other", repo: "shop" } });
    pending[2]!.resolve(response());
    expect(await other).toEqual({ answer: "ok" });
  });

  it("allows unlimited requests and handles absent cache fields", async () => {
    const { ai, pending, log } = setup();
    const result = ai.structured(request);
    pending[0]!.resolve(response("end_turn", { input_tokens: 2, output_tokens: 3 } as typeof tokens));
    await result;
    expect(log.info.mock.calls[0]?.[0]).toMatchObject({ totalTokens: 5, cacheCreationTokens: 0, cacheReadTokens: 0, dailyConsumption: 5 });
    const next = ai.structured(request);
    pending[1]!.resolve(response());
    expect(await next).toEqual({ answer: "ok" });
  });

  it.each(["refusal", "max_tokens"])("charges %s even when its response crosses midnight", async (reason) => {
    const { ai, pending, log } = setup(10);
    const old = ai.structured({ ...request, task: "review" });
    const other = ai.structured({ ...request, repo: { owner: "other", repo: "shop" } });
    vi.setSystemTime(new Date("2026-12-31T00:00:01Z"));
    const current = ai.structured(request);
    pending[2]!.resolve(response("end_turn", { ...tokens, input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }));
    await current;
    pending[1]!.resolve(response());
    await other;
    pending[0]!.resolve(response(reason));
    expect(await old).toBeNull();
    expect(log.warn.mock.calls[0]?.[0]).toMatchObject({ repository: "acme/shop", day: "2026-12-30", dailyConsumption: 17, outcome: reason === "refusal" ? "refused" : "truncated" });
    const next = ai.structured(request);
    pending[3]!.resolve(response());
    await next;
    expect(log.info.mock.calls.at(-1)?.[0]).toMatchObject({ day: "2026-12-31", dailyConsumption: 17 });
  });

  it("keeps overlapping request-day counters until out-of-order calls complete", async () => {
    const { ai, pending, log } = setup(10);
    const first = ai.structured(request);
    const second = ai.structured(request);
    vi.setSystemTime(new Date("2026-12-31T00:00:01Z"));
    const today = ai.structured(request);
    pending[1]!.resolve(response());
    await second;
    pending[2]!.resolve(response());
    await today;
    pending[0]!.resolve(response());
    await first;
    expect(log.info.mock.calls.map((c) => [c[0].day, c[0].dailyConsumption])).toEqual([["2026-12-30", 17], ["2026-12-31", 17], ["2026-12-30", 34]]);
    expect(await ai.structured(request)).toBeNull();
  });

  it("cleans expired entries only after outstanding requests finish", () => {
    const tracker = new UsageTracker();
    const first = tracker.start("acme/shop").entry;
    const second = tracker.start("acme/shop").entry;
    vi.setSystemTime(new Date("2026-12-31T00:00:01Z"));
    tracker.start("acme/shop");
    expect(tracker.finish(second, { inputTokens: 1, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 })).toBe(1);
    expect(tracker.finish(first, { inputTokens: 2, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 })).toBe(3);
    expect((tracker as unknown as { entries: Map<string, unknown> }).entries.size).toBe(1);
  });

  it("logs provider failures without inventing usage or exposing private content", async () => {
    const { ai, pending, log } = setup();
    const result = ai.structured(request);
    pending[0]!.reject(new Error("secret-key private prompt private response"));
    expect(await result).toBeNull();
    const fields = log.warn.mock.calls[0]![0];
    expect(fields).toMatchObject({ outcome: "failure", repository: "acme/shop", task: "triage", model: "test-model" });
    expect(fields).not.toHaveProperty("totalTokens");
    expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/secret-key|private prompt|private response/);
  });

  it("uses heuristics without another provider call after a low limit is exceeded", async () => {
    const { ai, pending, stream } = setup(1);
    const first = triageIssue(ai, { title: "Bug", body: "fictional" }, repo);
    pending[0]!.resolve(response("end_turn", tokens, { type: "bug", severity: "low", summary: "Bug", reproductionSteps: [], expectedBehavior: "", actualBehavior: "", missingInformation: [], keywords: [], severityRationale: "low" }));
    expect((await first).source).toBe("ai");
    expect((await triageIssue(ai, { title: "Bug", body: "fictional" }, repo)).source).toBe("heuristic");
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it("passes repository and task through all workflows", async () => {
    const { ai, pending, log } = setup();
    const issue = { title: "Bug", body: "fictional" };
    const triagePromise = triageIssue(ai, issue, repo);
    pending[0]!.resolve(response("end_turn", tokens, { type: "bug", severity: "low", summary: "Bug", reproductionSteps: [], expectedBehavior: "", actualBehavior: "", missingInformation: [], keywords: [], severityRationale: "low" }));
    const triage = await triagePromise;
    const dev = analyzeForDeveloper(ai, { issue, triage, filePaths: [], files: [], rankedPaths: [] }, repo);
    pending[1]!.resolve(response("end_turn", tokens, { overview: "ok", affectedFiles: [], rootCause: "", confidence: "low", suggestedFix: [], testCases: [], risks: [], difficulty: "moderate" }));
    expect((await dev).source).toBe("ai");
    const review = reviewPullRequest(ai, { title: "PR", body: "", files: [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@\n-old\n+new" }], linkedIssues: [], config: DEFAULT_CONFIG.review }, repo);
    pending[2]!.resolve(response("end_turn", tokens, { summary: "ok", risk: "low", findings: [], testGaps: [], addressesLinkedIssue: "no-linked-issue" }));
    expect((await review).source).toBe("ai");
    expect(log.info.mock.calls.map((c) => [c[0].repository, c[0].task])).toEqual([["acme/shop", "triage"], ["acme/shop", "developer-mode"], ["acme/shop", "review"]]);
  });
});

describe("limit configuration", () => {
  it.each(["-1", "1.5", "abc", "9007199254740992", " ", "+1"])("disables AI for invalid value %s", (value) => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    expect(createAiProvider(log, { REPOPILOT_DAILY_TOKEN_LIMIT: value })).toBe(disabledAi);
    expect(log.error).toHaveBeenCalledOnce();
  });

  it("keeps disabled AI disabled regardless of the limit", async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const ai = createAiProvider(log, { REPOPILOT_AI: "off", REPOPILOT_DAILY_TOKEN_LIMIT: "bad" });
    expect(ai).toBe(disabledAi);
    expect(await ai.structured(request)).toBeNull();
  });

  it("accepts zero and blocks before sending, while empty means unlimited", async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    try {
      const ai = createAiProvider(log, { ANTHROPIC_API_KEY: "test-key", REPOPILOT_DAILY_TOKEN_LIMIT: "0" });
      expect(await ai.structured(request)).toBeNull();
      expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: "blocked", limit: 0, dailyConsumption: 0 }), expect.any(String));
      expect(createAiProvider(log, { ANTHROPIC_API_KEY: "test-key", REPOPILOT_DAILY_TOKEN_LIMIT: "" })).toBeInstanceOf(ClaudeProvider);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

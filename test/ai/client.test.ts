import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ClaudeProvider } from "../../src/ai/client.js";

const schema = z.object({ answer: z.string() });

/** A Claude client whose network layer replies with one streamed message. */
function fakeClient(text: string, stopReason = "end_turn") {
  const events = [
    {
      type: "message_start",
      message: { id: "msg_1", type: "message", role: "assistant", model: "test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const fetch = vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
  return { fetch, client: new Anthropic({ apiKey: "test", maxRetries: 0, fetch }) };
}

function provider(client: Anthropic) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { log, ai: new ClaudeProvider(log, "test-model", client) };
}

const request = { schema, system: "s", prompt: "p", maxTokens: 32_000, repo: { owner: "acme", repo: "shop" }, task: "triage" as const };

describe("ClaudeProvider", () => {
  it("sends requests as large as the PR review's and returns the parsed output", async () => {
    const { client, fetch } = fakeClient('{"answer":"ok"}');
    const { ai, log } = provider(client);
    expect(await ai.structured(request)).toEqual({ answer: "ok" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(log.error).not.toHaveBeenCalled();
  });

  it.each(["refusal", "max_tokens"])("returns null when Claude stops with %s", async (stopReason) => {
    const { client } = fakeClient('{"answer":"ok"}', stopReason);
    const { ai, log } = provider(client);
    expect(await ai.structured(request)).toBeNull();
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it("returns null when the output is cut off or doesn't match the schema", async () => {
    for (const text of ['{"answer":', '{"other":1}']) {
      const { ai, log } = provider(fakeClient(text).client);
      expect(await ai.structured(request)).toBeNull();
      expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: "invalid_output", inputTokens: 1, outputTokens: 5, totalTokens: 6, dailyConsumption: 6 }), expect.any(String));
    }
  });

  it.each(["refusal", "max_tokens"])("counts usage when %s has invalid output", async (reason) => {
    const { ai, log } = provider(fakeClient('{"answer":', reason).client);
    expect(await ai.structured(request)).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: reason === "refusal" ? "refused" : "truncated", totalTokens: 6 }), expect.any(String));
  });

  it("does not expose provider errors, credentials, or prompts in logs", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { type: "authentication_error", message: "private-prompt secret-key" } }), { status: 401, headers: { "content-type": "application/json" } }));
    const { ai, log } = provider(new Anthropic({ apiKey: "secret-key", maxRetries: 0, fetch }));
    expect(await ai.structured({ ...request, prompt: "private-prompt" })).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: "provider_failure", status: 401 }), expect.any(String));
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])).not.toMatch(/private-prompt|secret-key/);
  });

  it("counts usage for an unsuccessful completion reason", async () => {
    const { ai, log } = provider(fakeClient('{"answer":"ok"}', "tool_use").client);
    expect(await ai.structured(request)).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: "incomplete", totalTokens: 6 }), expect.any(String));
  });
});

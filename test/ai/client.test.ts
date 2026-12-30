import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ClaudeProvider, createAiProvider, disabledAi } from "../../src/ai/client.js";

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
  const log = { warn: vi.fn(), error: vi.fn() };
  return { log, ai: new ClaudeProvider(log, "test-model", client) };
}

const request = { schema, system: "s", prompt: "p", maxTokens: 32_000 };

describe("ClaudeProvider", () => {
  it("keeps Anthropic as the default and respects the AI off switch", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    try {
      expect(createAiProvider({ warn: vi.fn(), error: vi.fn() }, { ANTHROPIC_API_KEY: "test-key" })).toBeInstanceOf(ClaudeProvider);
      expect(createAiProvider({ warn: vi.fn(), error: vi.fn() }, { ANTHROPIC_API_KEY: "test-key", REPOPILOT_AI: "off" })).toBe(disabledAi);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not log private content from API errors", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { type: "api_error", message: "private-prompt secret-key" } }), { status: 500, headers: { "content-type": "application/json" } }));
    const { ai, log } = provider(new Anthropic({ apiKey: "secret-key", maxRetries: 0, fetch }));
    expect(await ai.structured({ ...request, prompt: "private-prompt" })).toBeNull();
    expect(JSON.stringify([log.warn.mock.calls, log.error.mock.calls])).not.toMatch(/private-prompt|secret-key/);
  });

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
      const { ai } = provider(fakeClient(text).client);
      expect(await ai.structured(request)).toBeNull();
    }
  });
});

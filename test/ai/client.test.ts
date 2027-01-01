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
  const log = { warn: vi.fn(), error: vi.fn() };
  return { log, ai: new ClaudeProvider(log, "test-model", client) };
}

const request = { schema, system: "s", prompt: "p", maxTokens: 32_000 };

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
      const { ai } = provider(fakeClient(text).client);
      expect(await ai.structured(request)).toBeNull();
    }
  });
});

import { createAiProvider, disabledAi } from "../../src/ai/client.js";

describe("createAiProvider", () => {
  it.each(["off", "OFF", "false", "FALSE", "0", "no", " NO "])(
    "disables AI when REPOPILOT_AI is %s",
    (value) => {
      const log = { warn: vi.fn(), error: vi.fn() };

      const ai = createAiProvider(log, {
        REPOPILOT_AI: value,
        ANTHROPIC_API_KEY: "test-key",
      });

      expect(ai).toBe(disabledAi);
      expect(log.warn).not.toHaveBeenCalled();
    },
  );
});

describe("REPOPILOT_AI configuration", () => {
  it.each(["on", "TRUE", "1", " yes ", "", undefined])(
    "allows AI with credentials for %s",
    (value) => {
      const log = { warn: vi.fn(), error: vi.fn() };
      const ai = createAiProvider(log, {
        REPOPILOT_AI: value,
        ANTHROPIC_API_KEY: "test-key",
      });

      expect(ai.enabled).toBe(true);
      expect(log.warn).not.toHaveBeenCalled();
    },
  );

  it("warns for an unknown AI setting", () => {
    const log = { warn: vi.fn(), error: vi.fn() };
    const ai = createAiProvider(log, {
      REPOPILOT_AI: "invalid",
      ANTHROPIC_API_KEY: "test-key",
    });

    expect(ai.enabled).toBe(true);
    expect(log.warn).toHaveBeenCalledOnce();
  });
});

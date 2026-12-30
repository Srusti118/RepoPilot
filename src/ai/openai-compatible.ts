import { z } from "zod";
import type { AiProvider, Logger, StructuredRequest } from "./client.js";

const TIMEOUT_MS = 60_000;
const Envelope = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullable().optional(),
    message: z.object({ content: z.string().nullable(), refusal: z.string().nullable().optional() }),
  })).min(1),
});

function rejectsStructuredOutput(body: unknown): boolean {
  const error = z.object({
    error: z.object({
      param: z.string().nullish(),
      code: z.string().nullish(),
      message: z.string().nullish(),
    }),
  }).safeParse(body);
  if (!error.success) return false;
  const { param, code, message } = error.data.error;
  const detail = `${code ?? ""} ${message ?? ""}`;
  const unsupported = /(?:unsupported|not supported|does not support|not available|unknown|unrecognized)/i;
  if (param && /^response_format(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(param)) {
    return unsupported.test(detail) || /\binvalid (?:parameter|param)\b/i.test(detail);
  }
  return /(?:response[_ -]?format|json[_ -]?schema|structured[_ -]?output)/i.test(detail)
    && unsupported.test(detail)
    && !param;
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly enabled = true;
  private readonly endpoint: string;

  constructor(
    private readonly log: Logger,
    baseUrl: string,
    private readonly model: string,
    private readonly apiKey?: string,
    private readonly timeoutMs = TIMEOUT_MS,
  ) {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("Invalid base URL");
    }
    this.endpoint = `${url.toString().replace(/\/+$/, "")}/chat/completions`;
  }

  async structured<S extends z.ZodType>(request: StructuredRequest<S>): Promise<z.infer<S> | null> {
    try {
      const schema = z.toJSONSchema(request.schema);
      const messages = [
        { role: "system", content: request.system },
        { role: "user", content: request.prompt },
      ];
      const send = async (fallback: boolean) => {
        const response = await fetch(this.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}) },
          body: JSON.stringify({
            model: this.model,
            messages: fallback ? [
              messages[0],
              { role: "system", content: `Return only a JSON object matching this JSON Schema: ${JSON.stringify(schema)}` },
              messages[1],
            ] : messages,
            max_tokens: request.maxTokens ?? 16000,
            ...(!fallback ? { response_format: { type: "json_schema", json_schema: { name: "repopilot_response", strict: true, schema } } } : {}),
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: "error",
        });
        if (!response.ok) {
          if (!fallback && (response.status === 400 || response.status === 422)) {
            try {
              if (rejectsStructuredOutput(await response.json())) return { unsupported: true as const };
            } catch (error) {
              if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw error;
            }
          }
          this.log.warn({ status: response.status }, "OpenAI-compatible API HTTP error");
          return { failed: true as const };
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch (error) {
          if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) throw error;
          return { invalid: true as const };
        }
        const envelope = Envelope.safeParse(body);
        if (!envelope.success) return { invalid: true as const };
        const choice = envelope.data.choices[0]!;
        if (choice.message.refusal || (choice.finish_reason && choice.finish_reason !== "stop")) {
          this.log.warn({}, "OpenAI-compatible response was refused or incomplete");
          return { failed: true as const };
        }
        try {
          const parsed = request.schema.safeParse(JSON.parse(choice.message.content ?? ""));
          return parsed.success ? { value: parsed.data } : { invalid: true as const };
        } catch {
          return { invalid: true as const };
        }
      };

      const initial = await send(false);
      if ("value" in initial) return initial.value ?? null;
      if ("failed" in initial) return null;
      if ("unsupported" in initial) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await send(true);
          if ("value" in result) return result.value ?? null;
          if (!("invalid" in result)) return null;
        }
      }
      this.log.warn({}, "OpenAI-compatible response was invalid or incomplete");
      return null;
    } catch (error) {
      const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      this.log.warn({}, timeout ? "OpenAI-compatible request timed out" : "OpenAI-compatible request failed or returned malformed JSON");
      return null;
    }
  }
}

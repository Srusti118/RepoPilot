import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const DEFAULT_MODEL = "claude-opus-5-5";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface StructuredRequest<S extends z.ZodType> {
  schema: S;
  system: string;
  prompt: string;
  effort?: Effort;
  maxTokens?: number;
}

/**
 * The slice of the AI layer the rest of RepoPilot depends on. Handlers receive
 * an `AiProvider` so tests can swap in a fake and so the app keeps working
 * (with heuristics only) when no API key is configured.
 */
export interface AiProvider {
  readonly enabled: boolean;
  structured<S extends z.ZodType>(request: StructuredRequest<S>): Promise<z.infer<S> | null>;
}

/** Used when no Claude credentials are configured: every call returns null and callers fall back to heuristics. */
export const disabledAi: AiProvider = {
  enabled: false,
  async structured() {
    return null;
  },
};

interface Logger {
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export class ClaudeProvider implements AiProvider {
  readonly enabled = true;
  private readonly client: Anthropic;

  constructor(
    private readonly log: Logger,
    private readonly model: string = DEFAULT_MODEL,
    client?: Anthropic,
  ) {
    this.client = client ?? new Anthropic();
  }

  async structured<S extends z.ZodType>(request: StructuredRequest<S>): Promise<z.infer<S> | null> {
    try {
      // Streamed because the SDK refuses large max_tokens (the PR review asks for 32k) on plain requests.
      const stream = this.client.beta.messages.stream({
        model: this.model,
        max_tokens: request.maxTokens ?? 16000,
        // On a safety-classifier decline the API retries on a fallback model inside the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: {
          effort: request.effort ?? "medium",
          format: betaZodOutputFormat(request.schema),
        },
        system: request.system,
        messages: [{ role: "user", content: request.prompt }],
      });
      const response = await stream.finalMessage();

      if (response.stop_reason === "refusal") {
        this.log.warn({ stop_details: response.stop_details }, "Claude declined the request");
        return null;
      }
      if (response.stop_reason === "max_tokens") {
        this.log.warn({ maxTokens: request.maxTokens }, "Claude response truncated at max_tokens");
        return null;
      }
      return response.parsed_output ?? null;
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError) {
        this.log.warn({ status: error.status }, "Claude rate limit hit — falling back to heuristics");
      } else if (error instanceof Anthropic.AuthenticationError) {
        this.log.error({ status: error.status }, "Claude authentication failed — check ANTHROPIC_API_KEY");
      } else if (error instanceof Anthropic.APIError) {
        this.log.error({ status: error.status, message: error.message }, "Claude API error");
      } else {
        this.log.error({ err: error }, "Unexpected error calling Claude");
      }
      return null;
    }
  }
}

/** Build the provider from the environment. AI features turn off cleanly if no credentials are present. */
export function createAiProvider(log: Logger, env: NodeJS.ProcessEnv = process.env): AiProvider {
  const mode = (env.REPOPILOT_AI ?? "").trim().toLowerCase();

  if (["off", "false", "0", "no"].includes(mode)) {
    return disabledAi;
  }

  if (mode && !["on", "true", "1", "yes"].includes(mode)) {
    log.warn({}, "Unrecognized REPOPILOT_AI value, using default behaviour");
  }
  if (!env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_PROFILE) {
    log.warn({}, "No Anthropic credentials found — AI features disabled, heuristics only");
    return disabledAi;
  }
  return new ClaudeProvider(log, env.REPOPILOT_MODEL || DEFAULT_MODEL);
}

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { RepoRef } from "../github/types.js";
import { UsageTracker, type TokenUsage } from "./usage.js";

export const DEFAULT_MODEL = "claude-opus-5-5";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface StructuredRequest<S extends z.ZodType> {
  repo: RepoRef;
  task: "triage" | "developer-mode" | "review";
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
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export class ClaudeProvider implements AiProvider {
  readonly enabled = true;
  private readonly client: Anthropic;
  private readonly usage = new UsageTracker();

  constructor(
    private readonly log: Logger,
    private readonly model: string = DEFAULT_MODEL,
    client?: Anthropic,
    private readonly dailyLimit?: number,
  ) {
    this.client = client ?? new Anthropic();
  }

  async structured<S extends z.ZodType>(request: StructuredRequest<S>): Promise<z.infer<S> | null> {
    const repository = `${request.repo.owner}/${request.repo.repo}`.toLowerCase();
    const { entry, allowed } = this.usage.start(repository, this.dailyLimit);
    const context = { repository, task: request.task, model: this.model, day: entry.day, ...(this.dailyLimit !== undefined ? { limit: this.dailyLimit } : {}) };
    if (!allowed) {
      this.log.warn({ ...context, dailyConsumption: entry.total, outcome: "blocked" }, "AI daily token limit reached; using heuristics");
      return null;
    }
    let usage: TokenUsage | undefined;
    let outcome = "failure";
    let receivedCompletion = false;
    let status: number | undefined;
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
      stream.on("streamEvent", (event, snapshot) => {
        if (event.type === "message_start" && snapshot.usage) usage = tokenUsage(snapshot.usage);
        if (event.type === "message_delta") {
          receivedCompletion = true;
          if (snapshot.usage) usage = tokenUsage(snapshot.usage);
          if (snapshot.stop_reason === "refusal") outcome = "refused";
          if (snapshot.stop_reason === "max_tokens") outcome = "truncated";
        }
      });
      const response = await stream.finalMessage();
      if (response.usage) usage = tokenUsage(response.usage);

      if (response.stop_reason === "refusal") {
        outcome = "refused";
        return null;
      }
      if (response.stop_reason === "max_tokens") {
        outcome = "truncated";
        return null;
      }
      if (response.stop_reason !== "end_turn" && response.stop_reason !== "stop_sequence") {
        outcome = "incomplete";
        return null;
      }
      outcome = response.parsed_output == null ? "invalid_output" : "success";
      return response.parsed_output ?? null;
    } catch (error) {
      if (error instanceof Anthropic.APIError) {
        outcome = "provider_failure";
        status = error.status;
      }
      else if (outcome === "failure" && receivedCompletion) outcome = "invalid_output";
      return null;
    } finally {
      const dailyConsumption = this.usage.finish(entry, usage);
      const fields = { ...context, outcome, dailyConsumption, ...(status !== undefined ? { status } : {}), ...(usage ? { ...usage, totalTokens: usage.inputTokens + usage.outputTokens + usage.cacheCreationTokens + usage.cacheReadTokens } : {}) };
      if (outcome === "success") this.log.info(fields, "AI request completed");
      else this.log.warn(fields, "AI request did not produce a result; using heuristics");
    }
  }
}

function tokenUsage(usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }): TokenUsage {
  return { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheCreationTokens: usage.cache_creation_input_tokens ?? 0, cacheReadTokens: usage.cache_read_input_tokens ?? 0 };
}

/** Build the provider from the environment. AI features turn off cleanly if no credentials are present. */
export function createAiProvider(log: Logger, env: NodeJS.ProcessEnv = process.env): AiProvider {
  if (env.REPOPILOT_AI === "off") return disabledAi;
  const rawLimit = env.REPOPILOT_DAILY_TOKEN_LIMIT;
  const limit = rawLimit === undefined || rawLimit === "" ? undefined : Number(rawLimit);
  if (rawLimit !== undefined && rawLimit !== "" && (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(limit))) {
    log.error({}, "Invalid REPOPILOT_DAILY_TOKEN_LIMIT; AI features disabled");
    return disabledAi;
  }
  if (!env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_PROFILE) {
    log.warn({}, "No Anthropic credentials found — AI features disabled, heuristics only");
    return disabledAi;
  }
  return new ClaudeProvider(log, env.REPOPILOT_MODEL || DEFAULT_MODEL, undefined, limit);
}

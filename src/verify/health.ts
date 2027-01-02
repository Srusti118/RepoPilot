import { DEFAULT_CONFIG, type RepoPilotConfig } from "../config.js";

export type HealthCheck = RepoPilotConfig["verification"]["healthChecks"][number];

export interface HealthResult {
  name: string;
  url: string;
  ok: boolean;
  status?: number;
  durationMs: number;
  attempts: number;
  problem?: string;
}

type RetryOptions = Pick<RepoPilotConfig["verification"], "retries" | "retryDelayMs">;
type Wait = (ms: number) => Promise<void>;
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Probe endpoints in parallel, retrying only failed checks. */
export async function runHealthChecks(
  checks: HealthCheck[],
  fetchImpl: typeof fetch = fetch,
  options: RetryOptions = DEFAULT_CONFIG.verification,
  wait: Wait = sleep,
): Promise<HealthResult[]> {
  return Promise.all(checks.map(async (check) => {
    const started = Date.now();
    let attempts = 1;
    let result = await probe(check, fetchImpl);
    while (!result.ok && attempts <= options.retries) {
      if (options.retryDelayMs > 0) await wait(options.retryDelayMs);
      attempts++;
      result = await probe(check, fetchImpl);
    }
    return { ...result, attempts, durationMs: Date.now() - started };
  }));
}

async function probe(check: HealthCheck, fetchImpl: typeof fetch): Promise<Omit<HealthResult, "attempts">> {
  const started = Date.now();
  const base = { name: check.name, url: check.url };
  try {
    const response = await fetchImpl(check.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(check.timeoutMs),
      headers: { "user-agent": "RepoPilot-Verification/0.1" },
    });
    const durationMs = Date.now() - started;
    if (response.status !== check.expectStatus) {
      return { ...base, ok: false, status: response.status, durationMs, problem: `Expected HTTP ${check.expectStatus}, got ${response.status}` };
    }
    if (check.expectBodyContains) {
      const body = await response.text();
      if (!body.includes(check.expectBodyContains)) {
        return { ...base, ok: false, status: response.status, durationMs, problem: `Response body does not contain "${check.expectBodyContains}"` };
      }
    }
    return { ...base, ok: true, status: response.status, durationMs };
  } catch (error) {
    const durationMs = Date.now() - started;
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ...base,
      ok: false,
      durationMs,
      problem: timedOut ? `No response within ${check.timeoutMs} ms` : `Request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

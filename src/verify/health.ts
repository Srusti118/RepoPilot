import type { RepoPilotConfig } from "../config.js";
import { VERSION } from "../version.js";

export type HealthCheck = RepoPilotConfig["verification"]["healthChecks"][number];

export interface HealthResult {
  name: string;
  url: string;
  ok: boolean;
  status?: number;
  durationMs: number;
  problem?: string;
}

/** Probe each endpoint once, in parallel. `fetchImpl` is injectable for tests. */
export async function runHealthChecks(checks: HealthCheck[], fetchImpl: typeof fetch = fetch): Promise<HealthResult[]> {
  return Promise.all(checks.map((check) => probe(check, fetchImpl)));
}

async function probe(check: HealthCheck, fetchImpl: typeof fetch): Promise<HealthResult> {
  const started = Date.now();
  const base = { name: check.name, url: check.url };
  try {
    const response = await fetchImpl(check.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(check.timeoutMs),
      headers: { "user-agent": `RepoPilot-Verification/${VERSION}` },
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

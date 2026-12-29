import { Probot, ProbotOctokit } from "probot";
import { disabledAi } from "../../src/ai/client.js";
import { createApp } from "../../src/app.js";

export interface Call {
  method: string;
  path: string;
  body: any;
}

/**
 * A tiny fake of the GitHub REST API. Routes are matched on "METHOD /path";
 * anything unmatched returns 404, which is also how a missing config file looks.
 */
export function fakeGitHub(routes: Record<string, unknown | ((body: any) => unknown)>) {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = decodeURIComponent(url.pathname);
    calls.push({ method, path, body });
    const route = routes[`${method} ${path}`];
    if (route === undefined) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404, headers: { "content-type": "application/json" } });
    const data = typeof route === "function" ? (route as (b: any) => unknown)(body) : route;
    return new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetchImpl };
}

/** RepoPilot loaded into a Probot whose GitHub API is `fetchImpl`, with AI off. */
export function probotWith(fetchImpl: typeof fetch) {
  const probot = new Probot({
    githubToken: "test",
    Octokit: ProbotOctokit.defaults({ request: { fetch: fetchImpl }, retry: { enabled: false }, throttle: { enabled: false } }),
    logLevel: "fatal",
  });
  probot.load(createApp(disabledAi));
  return probot;
}

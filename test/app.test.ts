import { Probot, ProbotOctokit } from "probot";
import { beforeEach, describe, expect, it } from "vitest";
import { disabledAi } from "../src/ai/client.js";
import { createApp } from "../src/app.js";

interface Call {
  method: string;
  path: string;
  body: any;
}

/**
 * A tiny fake of the GitHub REST API. Routes are matched on "METHOD /path";
 * anything unmatched returns 404, which is also how a missing config file looks.
 */
function fakeGitHub(routes: Record<string, unknown | ((body: any) => unknown)>) {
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

function probotWith(fetchImpl: typeof fetch) {
  const probot = new Probot({
    githubToken: "test",
    Octokit: ProbotOctokit.defaults({ request: { fetch: fetchImpl }, retry: { enabled: false }, throttle: { enabled: false } }),
    logLevel: "fatal",
  });
  probot.load(createApp(disabledAi));
  return probot;
}

const repository = { id: 1, name: "shop", full_name: "acme/shop", default_branch: "main", owner: { login: "acme" } };

describe("issues.opened", () => {
  let gh: ReturnType<typeof fakeGitHub>;

  beforeEach(() => {
    gh = fakeGitHub({
      "GET /repos/acme/shop/git/trees/main": {
        tree: [
          { path: "src/components/CheckoutForm.tsx", type: "blob", size: 100 },
          { path: "src/auth/login.ts", type: "blob", size: 100 },
          { path: "node_modules/x/index.js", type: "blob", size: 100 },
        ],
      },
      "GET /repos/acme/shop/commits": [
        { author: { login: "alice", type: "User" }, commit: { author: { date: new Date().toISOString() } } },
        { author: { login: "renovate[bot]", type: "Bot" }, commit: { author: { date: new Date().toISOString() } } },
      ],
      "GET /repos/acme/shop/issues/7/comments": [],
      "POST /repos/acme/shop/issues/7/comments": { id: 1 },
      "POST /repos/acme/shop/labels": {},
      "POST /repos/acme/shop/issues/7/labels": [],
    });
  });

  it("triages, runs Developer Mode, suggests contributors and posts one comment", async () => {
    const probot = probotWith(gh.fetchImpl as typeof fetch);
    await probot.receive({
      id: "1",
      name: "issues",
      payload: {
        action: "opened",
        repository,
        installation: { id: 1 },
        sender: { login: "reporter", type: "User" },
        issue: {
          number: 7,
          title: "Checkout crashes when the cart is empty",
          body: "Steps to reproduce\n1. Empty cart\n2. Click pay\n\nError in `CheckoutForm.tsx`",
          labels: [],
          user: { login: "reporter" },
        },
      } as any,
    });

    const labelCall = gh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues/7/labels");
    expect(labelCall?.body.labels).toEqual(["type:bug", "severity:high"]);

    const comment = gh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues/7/comments");
    expect(comment?.body.body).toContain("RepoPilot Issue Analysis");
    expect(comment?.body.body).toContain("Developer Mode");
    expect(comment?.body.body).toContain("`src/components/CheckoutForm.tsx`");
    expect(comment?.body.body).toContain("@alice");
    expect(comment?.body.body).not.toContain("renovate");
    // Suggest-only by default: nobody gets assigned.
    expect(gh.calls.some((c) => c.path.endsWith("/assignees"))).toBe(false);
  });
});

describe("pull_request.opened", () => {
  const pull_request = {
    number: 12,
    title: "Fix empty cart crash",
    body: "Fixes #7",
    draft: false,
    labels: [],
    head: { sha: "abc1234def5678", repo: { full_name: "acme/shop" } },
    base: { ref: "main" },
    user: { login: "alice" },
  };

  function prRoutes(extra: Record<string, unknown> = {}) {
    return fakeGitHub({
      "GET /repos/acme/shop/pulls/12/files": [
        {
          filename: "src/components/CheckoutForm.tsx",
          status: "modified",
          additions: 2,
          deletions: 1,
          patch: "@@ -1,2 +1,3 @@\n const a = 1;\n-const b = items.reduce(f);\n+const b = (items ?? []).reduce(f, 0);\n+debugger;",
        },
      ],
      "GET /repos/acme/shop/issues/7": { title: "Checkout crashes", body: "..." },
      "POST /repos/acme/shop/check-runs": (body: any) => ({ id: body.name === "RepoPilot Review" ? 100 : 200 }),
      "PATCH /repos/acme/shop/check-runs/100": {},
      "PATCH /repos/acme/shop/check-runs/200": {},
      "GET /repos/acme/shop/pulls/12/comments": [],
      "POST /repos/acme/shop/pulls/12/reviews": {},
      "GET /repos/acme/shop/issues/12/comments": [],
      "POST /repos/acme/shop/issues/12/comments": {},
      ...extra,
    });
  }

  it("reviews, plans targeted QA and dispatches the QA workflow", async () => {
    const gh = prRoutes({ "POST /repos/acme/shop/actions/workflows/repopilot-qa.yml/dispatches": {} });
    await probotWith(gh.fetchImpl as typeof fetch).receive({
      id: "2",
      name: "pull_request",
      payload: { action: "opened", repository, installation: { id: 1 }, sender: { login: "alice", type: "User" }, pull_request } as any,
    });

    const review = gh.calls.find((c) => c.path === "/repos/acme/shop/pulls/12/reviews");
    expect(review?.body.event).toBe("COMMENT");
    expect(review?.body.comments).toEqual([expect.objectContaining({ path: "src/components/CheckoutForm.tsx", line: 3, side: "RIGHT" })]);

    const reviewCheck = gh.calls.find((c) => c.method === "PATCH" && c.path.endsWith("/check-runs/100"));
    expect(reviewCheck?.body.conclusion).toBe("success"); // a `debugger` is medium, below the default critical threshold

    const dispatch = gh.calls.find((c) => c.path.endsWith("/dispatches"));
    expect(dispatch?.body).toEqual({
      ref: "main",
      inputs: { pr_number: "12", head_sha: "abc1234def5678", mode: "targeted", suites: "unit,e2e" },
    });
  });

  it("waits for a maintainer before running QA on a fork PR", async () => {
    const gh = prRoutes();
    const forked = { ...pull_request, head: { ...pull_request.head, repo: { full_name: "mallory/shop" } } };
    await probotWith(gh.fetchImpl as typeof fetch).receive({
      id: "3",
      name: "pull_request",
      payload: { action: "opened", repository, installation: { id: 1 }, sender: { login: "mallory", type: "User" }, pull_request: forked } as any,
    });

    expect(gh.calls.some((c) => c.path.endsWith("/dispatches"))).toBe(false);
    const qaCheck = gh.calls.find((c) => c.method === "POST" && c.path.endsWith("/check-runs") && c.body.name === "RepoPilot Adaptive QA");
    expect(qaCheck?.body.status).toBe("queued");
  });
});

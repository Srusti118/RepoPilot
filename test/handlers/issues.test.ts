import { ProbotOctokit } from "probot";
import { describe, expect, it, vi } from "vitest";
import { disabledAi } from "../../src/ai/client.js";
import { DEFAULT_CONFIG } from "../../src/config.js";
import { analyzeIssue } from "../../src/handlers/issues.js";
import { fakeGitHub } from "../support/github.js";

const issue = { number: 7, title: "Checkout crashes in cart.ts", body: "Also seen in login.ts", labels: [], author: "reporter" };
const commit = (login: string) => ({ author: { login, type: "User" }, commit: { author: { date: new Date().toISOString() } } });

/** Analyse the issue on a GitHub where requests whose URL contains a key of `failures` get that status. */
async function analyzeWith(failures: Record<string, number>) {
  const gh = fakeGitHub({
    "GET /repos/acme/shop/git/trees/main": {
      tree: [
        { path: "src/cart.ts", type: "blob", size: 100 },
        { path: "src/login.ts", type: "blob", size: 100 },
      ],
    },
    "GET /repos/acme/shop/commits": [commit("alice")],
    "GET /repos/acme/shop/issues/7/comments": [],
    "POST /repos/acme/shop/issues/7/comments": { id: 1 },
    "POST /repos/acme/shop/labels": {},
    "POST /repos/acme/shop/issues/7/labels": [],
  });
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(input instanceof Request ? input.url : String(input));
    const status = Object.entries(failures).find(([part]) => url.includes(part))?.[1];
    return status ? new Response("{}", { status, headers: { "content-type": "application/json" } }) : gh.fetchImpl(input, init);
  };
  const octokit = new ProbotOctokit({ auth: { token: "test" }, request: { fetch: fetchImpl }, retry: { enabled: false }, throttle: { enabled: false } });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  await analyzeIssue({ octokit, repo: { owner: "acme", repo: "shop" }, log, ai: disabledAi, config: DEFAULT_CONFIG, defaultBranch: "main" }, issue);

  const posted = (path: string) => gh.calls.find((c) => c.method === "POST" && c.path === `/repos/acme/shop/issues/7/${path}`)?.body;
  return { comment: posted("comments")?.body as string, labels: posted("labels")?.labels, log };
}

describe("analyzeIssue", () => {
  it("posts triage and labels without Developer Mode when the file tree can't be read", async () => {
    const { comment, labels, log } = await analyzeWith({ "/git/trees/": 409 });
    expect(comment).toContain("RepoPilot Issue Analysis");
    expect(comment).not.toContain("Developer Mode");
    expect(labels).toEqual(["type:bug", "severity:high"]);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ issue: 7 }), expect.stringContaining("Developer Mode"));
  });

  it("suggests contributors from the other files when one file's commits can't be read", async () => {
    const { comment, log } = await analyzeWith({ "path=src/cart.ts": 500 });
    expect(comment).toContain("@alice — 1 commit to `src/login.ts`");
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ issue: 7, path: "src/cart.ts" }), expect.any(String));
  });
});

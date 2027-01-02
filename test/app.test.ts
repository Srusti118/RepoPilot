import { beforeEach, describe, expect, it } from "vitest";
import { fakeGitHub, probotWith } from "./support/github.js";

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

  it("lists possibly related open issues in the analysis comment and excludes self and PRs", async () => {
    const searchGh = fakeGitHub({
      "GET /repos/acme/shop/git/trees/main": {
        tree: [{ path: "src/components/CheckoutForm.tsx", type: "blob", size: 100 }],
      },
      "GET /repos/acme/shop/commits": [
        { author: { login: "alice", type: "User" }, commit: { author: { date: new Date().toISOString() } } },
      ],
      "GET /search/issues": {
        items: [
          { number: 7, title: "Checkout crashes when the cart is empty", body: "Self" },
          { number: 3, title: "Checkout crashes when cart is empty PR", body: "PR", pull_request: {} },
          { number: 42, title: "Checkout crashes when cart is empty", body: "Error in `CheckoutForm.tsx`" },
          { number: 43, title: "Empty cart checkout crash", body: "Error in `CheckoutForm.tsx`" },
          { number: 44, title: "Checkout page crashes on empty cart", body: "Error in `CheckoutForm.tsx`" },
          { number: 45, title: "Checkout crashes with empty cart", body: "Error in `CheckoutForm.tsx`" },
        ],
      },
      "GET /repos/acme/shop/issues/7/comments": [],
      "POST /repos/acme/shop/issues/7/comments": { id: 1 },
      "POST /repos/acme/shop/labels": {},
      "POST /repos/acme/shop/issues/7/labels": [],
    });

    await probotWith(searchGh.fetchImpl as typeof fetch).receive({
      id: "1b",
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

    const comment = searchGh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues/7/comments");
    const body: string = comment?.body.body ?? "";
    expect(body).toContain("Possibly related");
    expect(body).toContain("#42");
    expect(body).not.toContain("#3 —");
    expect(body).not.toContain("#7 —");
    // At most 3 related issue suggestions
    const relatedLines = body.split("### 🔗 Possibly related")[1]?.split("\n").filter((l) => l.startsWith("- #")) ?? [];
    expect(relatedLines.length).toBeLessThanOrEqual(3);
    // No duplicate label is added and issue is never closed
    const labelCall = searchGh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues/7/labels");
    expect(labelCall?.body.labels).toEqual(["type:bug", "severity:high"]);
    expect(searchGh.calls.some((c) => c.method === "PATCH" && c.path === "/repos/acme/shop/issues/7")).toBe(false);
    // At most one search request
    expect(searchGh.calls.filter((c) => c.path === "/search/issues")).toHaveLength(1);
  });

  it("still posts the analysis comment if duplicate search fails", async () => {
    const failingSearchGh = fakeGitHub({
      "GET /repos/acme/shop/git/trees/main": {
        tree: [{ path: "src/components/CheckoutForm.tsx", type: "blob", size: 100 }],
      },
      "GET /repos/acme/shop/commits": [],
      "GET /repos/acme/shop/issues/7/comments": [],
      "POST /repos/acme/shop/issues/7/comments": { id: 1 },
      "POST /repos/acme/shop/labels": {},
      "POST /repos/acme/shop/issues/7/labels": [],
    });

    await probotWith(failingSearchGh.fetchImpl as typeof fetch).receive({
      id: "1c",
      name: "issues",
      payload: {
        action: "opened",
        repository,
        installation: { id: 1 },
        sender: { login: "reporter", type: "User" },
        issue: {
          number: 7,
          title: "Checkout crashes when the cart is empty",
          body: "Error in `CheckoutForm.tsx`",
          labels: [],
          user: { login: "reporter" },
        },
      } as any,
    });

    const comment = failingSearchGh.calls.find((c) => c.method === "POST" && c.path === "/repos/acme/shop/issues/7/comments");
    expect(comment?.body.body).toContain("RepoPilot Issue Analysis");
    expect(comment?.body.body).not.toContain("Possibly related");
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

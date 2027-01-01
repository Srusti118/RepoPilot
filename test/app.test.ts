import type { Context } from "probot";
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

describe("issue_comment.created", () => {
  type Payload = Context<"issue_comment.created">["payload"];
  const issuePath = "/repos/acme/shop/issues/7";
  const permissionPath = (login: string) => `/repos/acme/shop/collaborators/${login}/permission`;

  async function comment(body: string, login = "reader", onPr = false) {
    const gh = fakeGitHub({
      [`GET ${permissionPath("maintainer")}`]: { role_name: "maintain" },
      [`GET ${permissionPath("reader")}`]: { permission: "read" },
      // An unlisted login gets the fake API's 404 on permission lookup.
      "GET /repos/acme/shop/assignees/alice": {},
      [`POST ${issuePath}/assignees`]: {},
      "POST /repos/acme/shop/issues/comments/42/reactions": {},
      [`POST ${issuePath}/comments`]: { id: 1 },
      [`GET ${issuePath}/comments`]: [],
      "GET /repos/acme/shop/git/trees/main": { tree: [] },
      "GET /repos/acme/shop/commits": [],
      "POST /repos/acme/shop/labels": {},
      [`POST ${issuePath}/labels`]: [],
    });
    const sender = { login, type: login.endsWith("[bot]") ? "Bot" : "User" };
    const probot = probotWith(gh.fetchImpl as typeof fetch);
    await probot.receive({
      id: "comment-42",
      name: "issue_comment",
      // Only include the webhook fields used by Probot and this handler.
      payload: {
        action: "created",
        repository,
        installation: { id: 1 },
        sender,
        comment: { id: 42, body, user: sender },
        issue: {
          number: 7,
          title: "Checkout crashes",
          body: "The cart is empty",
          user: { login: "reporter" },
          labels: [],
          ...(onPr ? { pull_request: { url: "https://api.github.com/repos/acme/shop/pulls/7" } } : {}),
        },
      } as unknown as Payload,
    });

    const writes = gh.calls.filter((c) => c.method !== "GET");
    const replies = writes.filter((c) => c.path === `${issuePath}/comments`).map((c) => c.body.body);
    return { calls: gh.calls, writes, replies };
  }

  it("shows help without checking write access", async () => {
    const { calls, replies } = await comment("/repopilot help");
    expect(replies).toEqual([expect.stringContaining("RepoPilot commands")]);
    expect(calls.some((c) => c.path.endsWith("/permission"))).toBe(false);
  });

  it("lets a maintainer assign the requested contributor", async () => {
    const { writes, replies } = await comment("/repopilot assign @alice", "maintainer");
    expect(writes).toContainEqual({ method: "POST", path: `${issuePath}/assignees`, body: { assignees: ["alice"] } });
    expect(replies).toEqual(["Assigned @alice."]);
  });

  it.each(["reader", "lookup-error"])("refuses assignment for %s and only posts a denial", async (login) => {
    const { calls, writes, replies } = await comment("/repopilot assign @alice", login);
    expect(calls.some((c) => c.path === permissionPath(login))).toBe(true);
    expect(writes).toHaveLength(1);
    expect(replies).toEqual([expect.stringContaining("needs write access")]);
  });

  it("lets the issue author analyze without a permission lookup", async () => {
    const { calls, replies } = await comment("/repopilot analyze", "reporter");
    expect(calls.some((c) => c.path.endsWith("/permission"))).toBe(false);
    expect(replies).toEqual([expect.stringContaining("RepoPilot Issue Analysis")]);
  });

  it("does not start analysis for another reader", async () => {
    const { writes, replies } = await comment("/repopilot analyze");
    expect(writes).toHaveLength(1);
    expect(replies).toEqual([expect.stringContaining("needs write access")]);
  });

  it.each([
    { command: "review", onPr: false, scope: "pull requests" },
    { command: "analyze", onPr: true, scope: "issues" },
  ])("checks the scope of $command before permissions", async ({ command, onPr, scope }) => {
    const { calls, replies } = await comment(`/repopilot ${command}`, "reader", onPr);
    expect(replies).toEqual([expect.stringContaining(`only works on ${scope}`)]);
    expect(calls.some((c) => c.path.endsWith("/permission"))).toBe(false);
  });

  it.each([
    ["helper[bot]", "/repopilot help"],
    ["reader", "Thanks for the update!"],
  ])("makes no requests for an ignored comment from %s", async (login, body) => {
    const { calls } = await comment(body, login);
    expect(calls).toEqual([]);
  });
});

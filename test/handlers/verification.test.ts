import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../../src/config.js";
import { mergedPrsForDeployment, verifyDeployment, type MergedPr } from "../../src/handlers/verification.js";
import type { Logger, Octokit } from "../../src/github/types.js";
import { fakeGitHub, probotWith } from "../support/github.js";

const repo = { owner: "acme", repo: "shop" };

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } satisfies Logger;
}

function makePr(number: number, sha: string, overrides: Record<string, unknown> = {}) {
  return {
    number,
    title: `PR #${number}`,
    body: `Fixes #${number + 100}`,
    merged_at: "2027-01-01T00:00:00Z",
    merge_commit_sha: sha,
    user: { login: `dev${number}` },
    ...overrides,
  };
}

interface FakeOctokitOptions {
  deployments?: Array<{ id: number; sha: string }>;
  statuses?: Record<number, Array<{ state: string }>>;
  compare?: (params: { basehead: string; per_page?: number; page?: number }) => {
    status: "ahead" | "behind" | "identical" | "diverged";
    total_commits: number;
    commits: Array<{ sha: string }>;
  };
  prsByCommit?: Record<string, Array<ReturnType<typeof makePr>>>;
}

function fakeOctokit(opts: FakeOctokitOptions) {
  const calls = {
    listDeployments: 0,
    listDeploymentStatuses: 0,
    compareCommitsWithBasehead: 0,
    listPullRequestsAssociatedWithCommit: [] as string[],
  };
  const octokit = {
    rest: {
      repos: {
        listDeployments: vi.fn(async () => {
          calls.listDeployments++;
          return { data: opts.deployments ?? [] };
        }),
        listDeploymentStatuses: vi.fn(async ({ deployment_id }: { deployment_id: number }) => {
          calls.listDeploymentStatuses++;
          return { data: opts.statuses?.[deployment_id] ?? [] };
        }),
        compareCommitsWithBasehead: vi.fn(async (params: { basehead: string; per_page?: number; page?: number }) => {
          calls.compareCommitsWithBasehead++;
          if (!opts.compare) throw new Error("compare not configured");
          return { data: opts.compare(params) };
        }),
        listPullRequestsAssociatedWithCommit: vi.fn(async ({ commit_sha }: { commit_sha: string }) => {
          calls.listPullRequestsAssociatedWithCommit.push(commit_sha);
          return { data: opts.prsByCommit?.[commit_sha] ?? [] };
        }),
      },
    },
  } as unknown as Octokit;
  return { octokit, calls };
}

describe("mergedPrsForDeployment", () => {
  it("collects PRs from squash, rebase, and merge commits without duplicates", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 20, sha: "c_merge" },
        { id: 10, sha: "base_sha" },
      ],
      statuses: {
        10: [{ state: "inactive" }, { state: "success" }],
      },
      compare: () => ({
        status: "ahead",
        total_commits: 5,
        commits: [
          { sha: "c_squash" },
          { sha: "c_rebase_1" },
          { sha: "c_rebase_2" },
          { sha: "c_branch" },
          { sha: "c_merge" },
        ],
      }),
      prsByCommit: {
        c_squash: [makePr(1, "c_squash")],
        c_rebase_1: [makePr(2, "c_rebase_1")],
        c_rebase_2: [makePr(2, "c_rebase_2")], // same rebased PR
        c_branch: [makePr(3, "c_merge")], // branch commit of merged PR
        c_merge: [makePr(3, "c_merge"), makePr(4, "c_merge", { merged_at: null })], // unmerged PR ignored
      },
    });
    const log = makeLogger();

    const prs = await mergedPrsForDeployment(octokit, repo, { id: 20, environment: "production", sha: "c_merge" }, log);
    expect(prs.map((p) => p.number)).toEqual([1, 2, 3]);
    expect(prs[2]?.mergeSha).toBe("c_merge");
    expect(calls.listDeployments).toBe(1);
    expect(calls.listDeploymentStatuses).toBe(1);
    expect(calls.compareCommitsWithBasehead).toBe(1);
    expect(calls.listPullRequestsAssociatedWithCommit).toHaveLength(5);
  });

  it("skips prior failed deployments to find the last successful one", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 30, sha: "sha_new" },
        { id: 29, sha: "sha_failed" },
        { id: 28, sha: "sha_pending" },
        { id: 27, sha: "sha_ok" },
      ],
      statuses: {
        29: [{ state: "failure" }],
        28: [{ state: "in_progress" }],
        27: [{ state: "success" }],
      },
      compare: ({ basehead }) => {
        expect(basehead).toBe("sha_ok...sha_new");
        return { status: "ahead", total_commits: 1, commits: [{ sha: "sha_new" }] };
      },
      prsByCommit: {
        sha_new: [makePr(9, "sha_new")],
      },
    });
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 30, environment: "production", sha: "sha_new" }, makeLogger());
    expect(prs.map((p) => p.number)).toEqual([9]);
    expect(calls.listDeploymentStatuses).toBe(3);
  });

  it("falls back to single-commit lookup on the first deployment", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [{ id: 1, sha: "first_sha" }],
      prsByCommit: { first_sha: [makePr(1, "first_sha")] },
    });
    const log = makeLogger();
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 1, environment: "production", sha: "first_sha" }, log);
    expect(prs.map((p) => p.number)).toEqual([1]);
    expect(calls.compareCommitsWithBasehead).toBe(0);
    expect(log.info).toHaveBeenCalled();
  });

  it("returns empty on redeploy of the same commit", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 2, sha: "same_sha" },
        { id: 1, sha: "same_sha" },
      ],
      statuses: { 1: [{ state: "success" }] },
    });
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 2, environment: "production", sha: "same_sha" }, makeLogger());
    expect(prs).toEqual([]);
    expect(calls.compareCommitsWithBasehead).toBe(0);
    expect(calls.listPullRequestsAssociatedWithCommit).toHaveLength(0);
  });

  it("returns empty when compare reports identical", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 2, sha: "sha_b" },
        { id: 1, sha: "sha_a" },
      ],
      statuses: { 1: [{ state: "success" }] },
      compare: () => ({ status: "identical", total_commits: 0, commits: [] }),
    });
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 2, environment: "production", sha: "sha_b" }, makeLogger());
    expect(prs).toEqual([]);
    expect(calls.listPullRequestsAssociatedWithCommit).toHaveLength(0);
  });

  it("returns empty on rollback (status behind)", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 3, sha: "old_sha" },
        { id: 2, sha: "new_sha" },
      ],
      statuses: { 2: [{ state: "success" }] },
      compare: () => ({ status: "behind", total_commits: 0, commits: [] }),
    });
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 3, environment: "production", sha: "old_sha" }, makeLogger());
    expect(prs).toEqual([]);
    expect(calls.listPullRequestsAssociatedWithCommit).toHaveLength(0);
  });

  it("paginates when compare returns more commits than one page", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 2, sha: "c4" },
        { id: 1, sha: "c0" },
      ],
      statuses: { 1: [{ state: "success" }] },
      compare: ({ page = 1 }) => {
        if (page === 1) return { status: "ahead", total_commits: 4, commits: [{ sha: "c1" }, { sha: "c2" }] };
        return { status: "ahead", total_commits: 4, commits: [{ sha: "c3" }, { sha: "c4" }] };
      },
      prsByCommit: {
        c1: [makePr(11, "c1")],
        c2: [makePr(12, "c2")],
        c3: [makePr(12, "c2")],
        c4: [makePr(13, "c4")],
      },
    });
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 2, environment: "production", sha: "c4" }, makeLogger());
    expect(prs.map((p) => p.number)).toEqual([11, 12, 13]);
    expect(calls.compareCommitsWithBasehead).toBe(2);
  });

  it("falls back with a warning log when commit count exceeds the limit", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 2, sha: "head_sha" },
        { id: 1, sha: "base_sha" },
      ],
      statuses: { 1: [{ state: "success" }] },
      compare: () => ({ status: "ahead", total_commits: 51, commits: [{ sha: "c1" }] }),
      prsByCommit: { head_sha: [makePr(51, "head_sha")] },
    });
    const log = makeLogger();
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 2, environment: "production", sha: "head_sha" }, log, {
      maxCommitLookups: 50,
    });
    expect(prs.map((p) => p.number)).toEqual([51]);
    expect(calls.compareCommitsWithBasehead).toBe(1);
    expect(calls.listPullRequestsAssociatedWithCommit).toEqual(["head_sha"]);
    expect(log.warn).toHaveBeenCalled();
  });

  it("falls back with a warning log when compare pagination exceeds page limit", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 2, sha: "head_sha" },
        { id: 1, sha: "base_sha" },
      ],
      statuses: { 1: [{ state: "success" }] },
      compare: ({ page = 1 }) => ({
        status: "ahead",
        total_commits: 6,
        commits: [{ sha: `c${page}` }],
      }),
      prsByCommit: { head_sha: [makePr(99, "head_sha")] },
    });
    const log = makeLogger();
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 2, environment: "production", sha: "head_sha" }, log, {
      maxComparePages: 2,
      maxCommitLookups: 50,
    });
    expect(prs.map((p) => p.number)).toEqual([99]);
    expect(calls.compareCommitsWithBasehead).toBe(2);
    expect(calls.listPullRequestsAssociatedWithCommit).toEqual(["head_sha"]);
    expect(log.warn).toHaveBeenCalled();
  });

  it("falls back with a warning log when deployment lookup limit is reached", async () => {
    const { octokit, calls } = fakeOctokit({
      deployments: [
        { id: 10, sha: "head_sha" },
        { id: 9, sha: "f9" },
        { id: 8, sha: "f8" },
        { id: 7, sha: "old_ok" },
      ],
      statuses: {
        9: [{ state: "failure" }],
        8: [{ state: "failure" }],
        7: [{ state: "success" }],
      },
      prsByCommit: { head_sha: [makePr(7, "head_sha")] },
    });
    const log = makeLogger();
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 10, environment: "production", sha: "head_sha" }, log, {
      maxDeploymentLookups: 2,
    });
    expect(prs.map((p) => p.number)).toEqual([7]);
    expect(calls.listDeploymentStatuses).toBe(2);
    expect(calls.compareCommitsWithBasehead).toBe(0);
    expect(log.warn).toHaveBeenCalled();
  });

  it("falls back with a warning log when history diverged", async () => {
    const { octokit } = fakeOctokit({
      deployments: [
        { id: 2, sha: "head_sha" },
        { id: 1, sha: "base_sha" },
      ],
      statuses: { 1: [{ state: "success" }] },
      compare: () => ({ status: "diverged", total_commits: 3, commits: [{ sha: "x" }] }),
      prsByCommit: { head_sha: [makePr(42, "head_sha")] },
    });
    const log = makeLogger();
    const prs = await mergedPrsForDeployment(octokit, repo, { id: 2, environment: "production", sha: "head_sha" }, log);
    expect(prs.map((p) => p.number)).toEqual([42]);
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("verifyDeployment", () => {
  const prs: MergedPr[] = [
    { number: 1, title: "First", body: "Fixes #101", author: "dev1", mergeSha: "sha1" },
    { number: 2, title: "Second", body: "Fixes #102", author: "dev2", mergeSha: "sha2" },
    { number: 3, title: "Third", body: "Fixes #103", author: "dev3", mergeSha: "sha3" },
  ];

  const config = parseConfig({
    verification: {
      trigger: "deployment",
      environments: ["production"],
      healthChecks: [{ name: "API", url: "https://example.test/health", expectStatus: 200 }],
    },
  });

  it("verifies all three PRs and labels their linked issues when healthy", async () => {
    const gh = fakeGitHub({
      "GET /repos/acme/shop/issues/1/comments": [],
      "GET /repos/acme/shop/issues/2/comments": [],
      "GET /repos/acme/shop/issues/3/comments": [],
      "POST /repos/acme/shop/issues/1/comments": { id: 1 },
      "POST /repos/acme/shop/issues/2/comments": { id: 2 },
      "POST /repos/acme/shop/issues/3/comments": { id: 3 },
      "POST /repos/acme/shop/labels": {},
      "POST /repos/acme/shop/issues/101/labels": [],
      "POST /repos/acme/shop/issues/102/labels": [],
      "POST /repos/acme/shop/issues/103/labels": [],
      "POST /repos/acme/shop/issues/101/comments": { id: 11 },
      "POST /repos/acme/shop/issues/102/comments": { id: 12 },
      "POST /repos/acme/shop/issues/103/comments": { id: 13 },
    });
    const octokit = {
      paginate: async () => [],
      rest: {
        issues: {
          listComments: async ({ issue_number }: { issue_number: number }) => ({ data: [] }),
          createComment: async ({ issue_number, body }: { issue_number: number; body: string }) => {
            gh.calls.push({ method: "POST", path: `/repos/acme/shop/issues/${issue_number}/comments`, body: { body } });
            return { data: { id: issue_number } };
          },
          updateComment: async () => ({ data: {} }),
          addLabels: async ({ issue_number, labels }: { issue_number: number; labels: string[] }) => {
            gh.calls.push({ method: "POST", path: `/repos/acme/shop/issues/${issue_number}/labels`, body: { labels } });
            return { data: [] };
          },
          createLabel: async () => ({ data: {} }),
        },
      },
    } as unknown as Octokit;

    const okFetch = async () => new Response("ok", { status: 200 });
    const outcome = await verifyDeployment({ octokit, repo, log: makeLogger(), config, fetchImpl: okFetch }, prs, "production");

    expect(outcome).toBe("healthy");
    for (const pr of [1, 2, 3]) {
      expect(gh.calls.some((c) => c.path === `/repos/acme/shop/issues/${pr}/comments`)).toBe(true);
    }
    for (const issue of [101, 102, 103]) {
      const labelCall = gh.calls.find((c) => c.path === `/repos/acme/shop/issues/${issue}/labels`);
      expect(labelCall?.body.labels).toEqual(["repopilot:verified"]);
      expect(gh.calls.some((c) => c.path === `/repos/acme/shop/issues/${issue}/comments`)).toBe(true);
    }
  });

  it("lists all three PRs as candidates in the regression issue", async () => {
    const created: Array<{ title: string; body: string; labels: string[] }> = [];
    const octokit = {
      paginate: async () => [],
      rest: {
        issues: {
          listComments: async () => ({ data: [] }),
          createComment: async () => ({ data: { id: 1 } }),
          updateComment: async () => ({ data: {} }),
          createLabel: async () => ({ data: {} }),
          create: async (params: { title: string; body: string; labels: string[] }) => {
            created.push(params);
            return { data: { number: 500 } };
          },
        },
      },
    } as unknown as Octokit;

    const failFetch = async () => new Response("error", { status: 500 });
    const outcome = await verifyDeployment({ octokit, repo, log: makeLogger(), config, fetchImpl: failFetch }, prs, "production");

    expect(outcome).toBe("regression");
    expect(created).toHaveLength(1);
    expect(created[0]?.title).toContain("#1");
    expect(created[0]?.body).toContain("#1");
    expect(created[0]?.body).toContain("Other PRs in this deployment: #2, #3");
  });
});

describe("deployment_status.created", () => {
  const repository = { id: 1, name: "shop", full_name: "acme/shop", default_branch: "main", owner: { login: "acme" } };

  it("verifies all PRs between the previous successful deployment and the current one", async () => {
    const configYaml = [
      "verification:",
      "  trigger: deployment",
      "  environments:",
      "    - production",
      "  healthChecks:",
      "    - name: API",
      "      url: https://example.test/health",
      "      expectStatus: 200",
    ].join("\n");

    const gh = fakeGitHub({
      "GET /repos/acme/shop/deployments": [
        { id: 2, sha: "sha3" },
        { id: 1, sha: "sha0" },
      ],
      "GET /repos/acme/shop/deployments/1/statuses": [{ state: "success" }],
      "GET /repos/acme/shop/compare/sha0...sha3": {
        status: "ahead",
        total_commits: 3,
        commits: [{ sha: "sha1" }, { sha: "sha2" }, { sha: "sha3" }],
      },
      "GET /repos/acme/shop/commits/sha1/pulls": [makePr(1, "sha1")],
      "GET /repos/acme/shop/commits/sha2/pulls": [makePr(2, "sha2")],
      "GET /repos/acme/shop/commits/sha3/pulls": [makePr(3, "sha3")],
      "GET /repos/acme/shop/issues/1/comments": [],
      "GET /repos/acme/shop/issues/2/comments": [],
      "GET /repos/acme/shop/issues/3/comments": [],
      "POST /repos/acme/shop/issues/1/comments": { id: 1 },
      "POST /repos/acme/shop/issues/2/comments": { id: 2 },
      "POST /repos/acme/shop/issues/3/comments": { id: 3 },
      "POST /repos/acme/shop/labels": {},
      "POST /repos/acme/shop/issues/101/labels": [],
      "POST /repos/acme/shop/issues/102/labels": [],
      "POST /repos/acme/shop/issues/103/labels": [],
      "POST /repos/acme/shop/issues/101/comments": { id: 11 },
      "POST /repos/acme/shop/issues/102/comments": { id: 12 },
      "POST /repos/acme/shop/issues/103/comments": { id: 13 },
    });

    const fetchWithRawConfig: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (decodeURIComponent(url.pathname) === "/repos/acme/shop/contents/.github/repopilot.yml") {
        return new Response(configYaml, { status: 200, headers: { "content-type": "text/plain" } });
      }
      return gh.fetchImpl(input, init);
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("ok", { status: 200 })) as typeof fetch;
    try {
      await probotWith(fetchWithRawConfig).receive({
        id: "10",
        name: "deployment_status",
        payload: {
          action: "created",
          repository,
          installation: { id: 1 },
          sender: { login: "github-actions[bot]", type: "Bot" },
          deployment: { id: 2, sha: "sha3", environment: "production" },
          deployment_status: { state: "success" },
        } as any,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    for (const issue of [101, 102, 103]) {
      const labelCall = gh.calls.find((c) => c.method === "POST" && c.path === `/repos/acme/shop/issues/${issue}/labels`);
      expect(labelCall?.body.labels).toEqual(["repopilot:verified"]);
    }
  });
});

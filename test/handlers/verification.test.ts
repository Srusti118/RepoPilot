import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../../src/config.js";
import type { Octokit } from "../../src/github/types.js";
import { verifyDeployment, type MergedPr } from "../../src/handlers/verification.js";

interface FakeIssue {
  number: number;
  state: "open" | "closed";
  body: string;
  labels: string[];
  user: { type: string };
}

/** Remembers issues and comments between calls, as GitHub does. */
function fakeOctokit() {
  const issues: FakeIssue[] = [];
  const comments: Array<{ issue_number: number; body: string }> = [];
  const listForRepo = ({ state, labels }: { state: string; labels: string }) =>
    issues.filter((i) => i.state === state && i.labels.includes(labels));
  const octokit = {
    paginate: async (method: (params: unknown) => unknown, params: unknown) => method(params),
    rest: {
      issues: {
        listForRepo,
        listComments: () => [],
        getLabel: async () => ({}),
        createComment: async (comment: { issue_number: number; body: string }) => void comments.push(comment),
        create: async ({ body, labels }: { body: string; labels: string[] }) => {
          const issue: FakeIssue = { number: 100 + issues.length, state: "open", body, labels, user: { type: "Bot" } };
          issues.push(issue);
          return { data: issue };
        },
      },
    },
  };
  return { octokit: octokit as unknown as Octokit, issues, comments };
}

const log = { info() {}, warn() {}, error() {} };
const config = parseConfig({ verification: { alert: ["@acme/oncall"], healthChecks: [{ name: "home", url: "https://app.test/" }] } });
const pr = (number: number): MergedPr => ({ number, title: "Speed up checkout", body: null, author: "alice", mergeSha: "abcdef1234567" });

describe("verifyDeployment regression issues", () => {
  let gh: ReturnType<typeof fakeOctokit>;
  const fail = (prNumber: number, target: string) =>
    verifyDeployment(
      { octokit: gh.octokit, repo: { owner: "acme", repo: "shop" }, log, config, fetchImpl: (async () => new Response("", { status: 500 })) as typeof fetch },
      [pr(prNumber)],
      target,
    );

  beforeEach(() => {
    gh = fakeOctokit();
  });

  it("comments on the open issue when the same PR and target fail again, without alerting twice", async () => {
    expect(await fail(12, "production")).toBe("regression");
    expect(await fail(12, "production")).toBe("regression");

    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]!.body).toContain("@acme/oncall");
    const followUps = gh.comments.filter((c) => c.issue_number === gh.issues[0]!.number);
    expect(followUps).toHaveLength(1);
    expect(followUps[0]!.body).toContain("Expected HTTP 200, got 500");
    expect(followUps[0]!.body).not.toContain("@acme/oncall");
  });

  it("opens a separate issue for another target or PR", async () => {
    await fail(12, "production");
    await fail(12, "staging");
    await fail(1, "production");
    expect(gh.issues).toHaveLength(3);
  });

  it("doesn't reuse a closed issue", async () => {
    await fail(12, "production");
    gh.issues[0]!.state = "closed";
    await fail(12, "production");
    expect(gh.issues).toHaveLength(2);
  });
});

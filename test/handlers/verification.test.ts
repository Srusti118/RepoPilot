import { expect, it } from "vitest";
import { parseConfig } from "../../src/config.js";
import { verifyDeployment, type VerifyContext } from "../../src/handlers/verification.js";

function fixture() {
  const rows: { number: number; body: string; state: string; pull_request?: object }[] = [];
  const comments: { issue_number: number; body: string }[] = [];
  const issues = {
    getLabel: async () => ({}),
    listComments: async () => [],
    listForRepo: async () => rows,
    create: async ({ body }: { body: string }) => {
      const issue = { number: rows.length + 100, body, state: "open" };
      rows.push(issue);
      return { data: issue };
    },
    createComment: async (comment: (typeof comments)[number]) => comments.push(comment),
  };
  const ctx: VerifyContext = {
    repo: { owner: "owner", repo: "app" },
    log: { info() {}, warn() {}, error() {} },
    fetchImpl: async () => new Response("", { status: 500 }),
    config: parseConfig({ verification: { healthChecks: [{ name: "api", url: "https://example.org/" }], alert: ["@team"] } }),
    octokit: {
      rest: { issues },
      paginate: async (method: () => Promise<unknown>, options: object) => {
        if (method === issues.listForRepo) {
          expect(options).toMatchObject({ state: "open", labels: "repopilot:regression" });
          return rows.filter((row) => row.state === "open");
        }
        return method();
      },
    } as unknown as VerifyContext["octokit"],
  };
  const fail = (number: number, target: string) =>
    verifyDeployment(ctx, [{ number, title: "Fix", author: "user", body: null, mergeSha: "abcdef1" }], target);
  return { fail, rows, comments };
}

it("adds one follow-up to the open regression without alerting owners again", async () => {
  const { fail, rows, comments } = fixture();
  await fail(1, "preview/a");
  await fail(1, "preview/a");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.body).toContain("@team");
  const replies = comments.filter((c) => c.issue_number === 100);
  expect(replies).toHaveLength(1);
  expect(replies[0]!.body).toContain("500");
  expect(replies[0]!.body).not.toContain("@team");
});

it("keeps different PRs and targets separate", async () => {
  const { fail, rows } = fixture();
  await fail(1, "prod");
  await fail(1, "prod-canary");
  await fail(11, "prod");
  expect(rows).toHaveLength(3);
});

it("ignores closed regressions and pull requests returned by the issues API", async () => {
  const { fail, rows } = fixture();
  await fail(1, "prod");
  rows[0]!.state = "closed";
  rows.push({ ...rows[0]!, number: 101, state: "open", pull_request: {} });
  await fail(1, "prod");
  expect(rows).toHaveLength(3);
});

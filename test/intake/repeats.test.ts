import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Octokit } from "../../src/github/types.js";
import { ErrorReportSchema, recordErrorReport } from "../../src/intake/intake.js";
import { FLUSH_MS, flushAll, resetRepeats } from "../../src/intake/repeats.js";

const repo = { owner: "acme", repo: "shop" };
const report = (extra: object = {}) => ErrorReportSchema.parse({ name: "TypeError", message: "boom", ...extra });

/** A fake GitHub whose search never sees the new issue, like the real one just after creation. */
function fakeOctokit() {
  const issues: Array<{ number: number; html_url: string; body: string; state: string }> = [];
  const comments: Array<{ id: number; body: string; user: { type: string } }> = [];
  const calls = { failNext: 0 };
  const later = async <T>(value: T) => {
    await Promise.resolve();
    if (calls.failNext > 0) {
      calls.failNext--;
      throw new Error("GitHub is down");
    }
    return { data: value };
  };
  const rest = {
    search: { issuesAndPullRequests: () => later({ items: [] as unknown[] }) },
    issues: {
      getLabel: () => later({}),
      createLabel: () => later({}),
      create: (p: { body: string }) => {
        const issue = { number: issues.length + 1, html_url: `u/${issues.length + 1}`, body: p.body, state: "open" };
        return later(issue).then((r) => (issues.push(issue), r));
      },
      get: (p: { issue_number: number }) => later(issues[p.issue_number - 1]!),
      listComments: () => {},
      createComment: (p: { body: string }) => (comments.push({ id: comments.length + 1, body: p.body, user: { type: "Bot" } }), later({})),
      updateComment: (p: { comment_id: number; body: string }) => ((comments[p.comment_id - 1]!.body = p.body), later({})),
    },
  };
  const octokit = { rest, paginate: async () => comments } as unknown as Octokit;
  return { octokit, issues, comments, calls };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  resetRepeats();
});
afterEach(() => vi.useRealTimers());

describe("bursts of one error", () => {
  it("opens one issue for 50 simultaneous reports and keeps one comment with the total", async () => {
    const gh = fakeOctokit();
    const results = await Promise.all(Array.from({ length: 50 }, () => recordErrorReport(gh.octokit, repo, report())));
    expect(gh.issues).toHaveLength(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(gh.comments).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("**50** occurrences in total");

    await recordErrorReport(gh.octokit, repo, report({ count: 5, release: "2.0" }));
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("**55** occurrences");
    expect(gh.comments[0]!.body).toContain("`2.0`");
  });

  it("does not let a failed call block the next report", async () => {
    const gh = fakeOctokit();
    gh.calls.failNext = 1;
    const [first, second] = await Promise.allSettled([
      recordErrorReport(gh.octokit, repo, report()),
      recordErrorReport(gh.octokit, repo, report()),
    ]);
    expect(first.status).toBe("rejected");
    expect(second.status).toBe("fulfilled");
    expect(gh.issues).toHaveLength(1);
  });

  it("keeps the count when writing it fails, and writes it on the next try", async () => {
    const gh = fakeOctokit();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await recordErrorReport(gh.octokit, repo, report());
    await recordErrorReport(gh.octokit, repo, report({ count: 3 }));
    gh.calls.failNext = 1;
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(gh.comments).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(gh.comments[0]!.body).toContain("**4** occurrences");
  });

  it("writes waiting counts on shutdown", async () => {
    const gh = fakeOctokit();
    await recordErrorReport(gh.octokit, repo, report());
    await recordErrorReport(gh.octokit, repo, report());
    const done = flushAll();
    await vi.runAllTimersAsync();
    await done;
    expect(gh.comments[0]!.body).toContain("**2** occurrences");
  });

  it("opens a new issue after the old one is closed", async () => {
    const gh = fakeOctokit();
    await recordErrorReport(gh.octokit, repo, report());
    await recordErrorReport(gh.octokit, repo, report());
    gh.issues[0]!.state = "closed";
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    const next = await recordErrorReport(gh.octokit, repo, report());
    expect(next.created).toBe(true);
    expect(gh.issues).toHaveLength(2);
  });
});

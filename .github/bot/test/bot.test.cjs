const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../lib.cjs");
const commands = require("../commands.cjs");
const assignments = require("../assignments.cjs");

const core = { info() {}, warning() {} };
const repo = { owner: "acme", repo: "app" };

function fakeGithub({ issue = {}, open = [], prs = [], events = [], comments = [] } = {}) {
  const calls = { said: [], assigned: [], removed: [] };
  const state = { number: 5, state: "open", assignees: [], labels: [], ...issue };
  const issues = {
    get: async () => ({ data: state }),
    listForRepo: () => open,
    listEvents: () => events,
    listComments: () => comments,
    createComment: async ({ body }) => calls.said.push(body),
    addAssignees: async ({ assignees }) => {
      calls.assigned.push(...assignees);
      return { data: { assignees: assignees.map((login) => ({ login })) } };
    },
    removeAssignees: async ({ assignees }) => calls.removed.push(...assignees),
  };
  return { calls, rest: { issues, pulls: { list: () => prs } }, paginate: async (fn, args) => fn(args) };
}

const run = async (body, setup) => {
  const github = fakeGithub(setup);
  const context = { repo, payload: { comment: { body, user: { login: "ana", type: "User" } }, issue: { number: 5 } } };
  await commands({ github, context, core });
  return github.calls;
};

test("parseCommand accepts only a command alone on its line", () => {
  assert.equal(L.parseCommand("/assign"), "assign");
  assert.equal(L.parseCommand("Hi!\r\n  /Assign \r\nThanks"), "assign");
  assert.equal(L.parseCommand("/unassign"), "unassign");
  for (const body of ["/repopilot assign @ana", "/repopilot help", "use /assign to take it", "/assign @bob", "/assignment", "", null]) {
    assert.equal(L.parseCommand(body), null, String(body));
  }
});

test("mentionsIssue matches whole numbers and ignores HTML comments", () => {
  assert.equal(L.mentionsIssue("Closes #12", 12), true);
  assert.equal(L.mentionsIssue("Closes #123", 12), false);
  assert.equal(L.mentionsIssue("<!-- Closes #12 -->", 12), false);
});

test("nextStep reminds at 7 days and unassigns at 10, never within 2 days of the reminder", () => {
  const at = (since, now, remindedAt) => L.nextStep({ since: `2027-01-${since}`, now: `2027-01-${now}`, remindedAt: remindedAt && `2027-01-${remindedAt}` });
  assert.equal(at("01", "07"), null);
  assert.equal(at("01", "08"), "remind");
  assert.equal(at("01", "09", "08"), null);
  assert.equal(at("01", "11", "08"), "unassign");
  assert.equal(at("01", "20"), "remind");
  assert.equal(at("01", "21", "20"), null);
});

test("/assign assigns a free issue", async () => {
  const calls = await run("/assign");
  assert.deepEqual(calls.assigned, ["ana"]);
  assert.match(calls.said[0], /Closes #5/);
});

test("/assign refuses taken, closed and unready issues", async () => {
  for (const issue of [{ assignees: [{ login: "bob" }] }, { state: "closed" }, { labels: [{ name: "needs info" }] }]) {
    const calls = await run("/assign", { issue });
    assert.deepEqual(calls.assigned, []);
    assert.equal(calls.said.length, 1);
  }
});

test("/assign stops at two open issues, not counting pull requests", async () => {
  const blocked = await run("/assign", { open: [{ number: 1 }, { number: 2 }] });
  assert.deepEqual(blocked.assigned, []);
  assert.match(blocked.said[0], /#1, #2/);
  const allowed = await run("/assign", { open: [{ number: 1 }, { number: 2, pull_request: {} }] });
  assert.deepEqual(allowed.assigned, ["ana"]);
});

test("/unassign only removes the commenter", async () => {
  assert.deepEqual((await run("/unassign", { issue: { assignees: [{ login: "ana" }] } })).removed, ["ana"]);
  const other = await run("/unassign", { issue: { assignees: [{ login: "bob" }] } });
  assert.deepEqual([other.removed, other.said], [[], []]);
});

test("RepoPilot's own commands are ignored", async () => {
  const calls = await run("/repopilot assign @ana");
  assert.deepEqual(calls, { said: [], assigned: [], removed: [] });
});

test("housekeeping reminds, then unassigns, and trusts only its own markers", async () => {
  const open = [{ number: 5, assignees: [{ login: "ana" }] }];
  const events = [{ event: "assigned", assignee: { login: "ana" }, created_at: "2027-01-01T00:00:00Z" }];
  const reminder = (login) => ({ user: { login }, body: L.marker("reminder", "ana"), created_at: "2027-01-08T00:00:00Z" });
  const sweep = async (setup) => {
    const github = fakeGithub({ open, events, ...setup });
    await assignments({ github, context: { repo }, core }, L.config, new Date("2027-01-12T00:00:00Z"));
    return github.calls;
  };

  assert.match((await sweep({})).said[0], /contributor-bot:reminder user=ana/);
  assert.deepEqual((await sweep({ comments: [reminder(L.BOT_LOGIN)] })).removed, ["ana"]);
  assert.deepEqual((await sweep({ comments: [reminder("mallory")] })).removed, []);
  const withPr = await sweep({ prs: [{ user: { login: "ana" }, title: "fix: x", body: "Closes #5" }] });
  assert.deepEqual([withPr.said, withPr.removed], [[], []]);
});

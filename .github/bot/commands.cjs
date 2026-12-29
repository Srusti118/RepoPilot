// "/assign" and "/unassign" on issues, for everyone.
const L = require("./lib.cjs");

module.exports = async ({ github, context, core }, config = L.config) => {
  const { comment, issue: eventIssue } = context.payload;
  if (eventIssue.pull_request || comment.user.type === "Bot") return;
  const command = L.parseCommand(comment.body);
  if (!command) return;

  const repo = context.repo;
  const login = comment.user.login;
  const issue_number = eventIssue.number;
  const say = (body) => github.rest.issues.createComment({ ...repo, issue_number, body });

  // Read the issue again: someone else may have taken it since the event was sent.
  const { data: issue } = await github.rest.issues.get({ ...repo, issue_number });
  const assignees = (issue.assignees || []).map((a) => a.login);

  if (command === "unassign") {
    if (!assignees.includes(login)) return;
    await github.rest.issues.removeAssignees({ ...repo, issue_number, assignees: [login] });
    await say(`Unassigned @${login}. Thanks for letting us know! Anyone can now comment \`/assign\` to take this issue.`);
    return;
  }

  if (issue.state !== "open") {
    await say(`@${login} this issue is closed, so it can't be assigned.`);
    return;
  }
  if (assignees.includes(login)) {
    await say(`@${login} this issue is already assigned to you. Go for it!`);
    return;
  }
  const search = `https://github.com/${repo.owner}/${repo.repo}/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee`;
  if (assignees.length) {
    await say(`Thanks for your interest, @${login}! This issue is already assigned to ${assignees.join(", ")}. Here are the [issues that are still free](${search}).`);
    return;
  }
  const labels = issue.labels.map((l) => (typeof l === "string" ? l : l.name));
  const blocker = labels.find((l) => config.notReadyLabels.includes(l));
  if (blocker) {
    await say(`@${login} this issue is labelled \`${blocker}\`, so it isn't ready to be worked on. A maintainer will follow up.`);
    return;
  }

  const { maxOpenPerUser, reminderDays, unassignDays } = config.assignment;
  if (!config.maintainers.includes(login)) {
    const open = await github.paginate(github.rest.issues.listForRepo, { ...repo, state: "open", assignee: login, per_page: 100 });
    const mine = open.filter((i) => !i.pull_request);
    if (mine.length >= maxOpenPerUser) {
      await say(`@${login} you already have ${mine.length} open issues (${mine.map((i) => `#${i.number}`).join(", ")}), and the limit is ${maxOpenPerUser}. Please finish one, or comment \`/unassign\` on it, before taking another.`);
      return;
    }
  }

  // GitHub ignores users it can't assign instead of failing, so check the result.
  const { data: updated } = await github.rest.issues.addAssignees({ ...repo, issue_number, assignees: [login] });
  if (!(updated.assignees || []).some((a) => a.login === login)) {
    core.warning(`GitHub did not assign ${login} to #${issue_number}`);
    await say(`@${login} GitHub didn't let me assign you. A maintainer will do it by hand.`);
    return;
  }
  await say(
    [
      `Assigned to you, @${login}!`,
      "",
      `- Open a pull request (a draft is fine) within **${reminderDays} days**. After ${unassignDays} days without a pull request or an update here, the issue is freed for someone else.`,
      `- Write \`Closes #${issue_number}\` in the description, and run \`npm run check\` before you push.`,
      "- Stuck, or need more time? Comment here. Changed your mind? Comment `/unassign`.",
      "",
      `Setup and conventions: [CONTRIBUTING.md](https://github.com/${repo.owner}/${repo.repo}/blob/main/CONTRIBUTING.md).`,
    ].join("\n"),
  );
};

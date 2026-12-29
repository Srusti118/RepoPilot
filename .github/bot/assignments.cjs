// Daily: remind assignees who have no pull request after 7 days, and free the issue after 10.
// Any comment from the assignee on the issue resets the clock.
const L = require("./lib.cjs");

module.exports = async ({ github, context, core }, config = L.config, now = new Date()) => {
  const repo = context.repo;
  const { reminderDays, unassignDays } = config.assignment;

  const assigned = await github.paginate(github.rest.issues.listForRepo, { ...repo, state: "open", assignee: "*", per_page: 100 });
  const prs = await github.paginate(github.rest.pulls.list, { ...repo, state: "open", per_page: 100 });

  for (const issue of assigned.filter((i) => !i.pull_request)) {
    const ref = { ...repo, issue_number: issue.number };
    const events = await github.paginate(github.rest.issues.listEvents, { ...ref, per_page: 100 });
    const comments = await github.paginate(github.rest.issues.listComments, { ...ref, per_page: 100 });

    for (const { login } of issue.assignees) {
      if (config.maintainers.includes(login)) continue;
      if (prs.some((p) => p.user?.login === login && L.mentionsIssue(`${p.title}\n${p.body || ""}`, issue.number))) continue;

      const since = [
        ...events.filter((e) => e.event === "assigned" && e.assignee?.login === login),
        ...comments.filter((c) => c.user?.login === login),
      ]
        .map((x) => x.created_at)
        .sort()
        .pop();
      if (!since) continue;
      const remindedAt = comments.find((c) => c.created_at > since && L.hasMarker(c, "reminder", login))?.created_at;

      const step = L.nextStep({ since, remindedAt, now }, config.assignment);
      if (step === "remind") {
        await github.rest.issues.createComment({
          ...ref,
          body: `${L.marker("reminder", login)}\nHi @${login}, how's this going? If you're still on it, open a draft pull request or leave a quick update here. Without either, the issue will be freed in ${unassignDays - reminderDays} days so someone else can take it. Comment \`/unassign\` if you've moved on.`,
        });
      } else if (step === "unassign") {
        await github.rest.issues.removeAssignees({ ...ref, assignees: [login] });
        await github.rest.issues.createComment({
          ...ref,
          body: `Unassigned @${login} after ${unassignDays} days without a pull request or update. No worries, you're welcome to take it again later. This issue is free now: comment \`/assign\` to take it.`,
        });
      }
      if (step) core.info(`#${issue.number}: ${step} ${login}`);
    }
  }
};

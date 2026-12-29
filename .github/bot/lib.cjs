// Shared helpers for the contributor bot (.github/workflows/bot-*.yml). See docs/Bot.md.
// Scripts run through actions/github-script, which passes { github, context, core }.

const config = require("./config.json");

const BOT_LOGIN = "github-actions[bot]";

/** "/assign" or "/unassign" alone on a line. "/repopilot …" belongs to the RepoPilot app and never matches. */
function parseCommand(body) {
  const m = /^[ \t]*\/(assign|unassign)[ \t]*\r?$/im.exec(body || "");
  return m ? m[1].toLowerCase() : null;
}

/** Hidden markers let the bot find its own comments again: <!-- contributor-bot:reminder user=octocat --> */
function marker(kind, user) {
  return `<!-- contributor-bot:${kind} user=${user} -->`;
}

/** Markers count only in the bot's own comments: anyone can paste one into theirs. */
function hasMarker(comment, kind, user) {
  return comment.user?.login === BOT_LOGIN && (comment.body || "").includes(marker(kind, user));
}

function mentionsIssue(text, number) {
  // The PR template's hidden example is not a real link.
  return new RegExp(`#${number}(?!\\d)`).test((text || "").replace(/<!--[\s\S]*?-->/g, ""));
}

function daysBetween(a, b) {
  return (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
}

/**
 * What to do about one assignee without a pull request: "remind", "unassign" or null.
 * `since` is when they were assigned or last commented; `remindedAt` is the reminder sent after that, if any.
 */
function nextStep({ since, remindedAt, now }, { reminderDays, unassignDays } = config.assignment) {
  const idle = daysBetween(since, now);
  if (!remindedAt) return idle >= reminderDays ? "remind" : null;
  // Always leave two days after the reminder, even if the daily run was late.
  return idle >= unassignDays && daysBetween(remindedAt, now) >= 2 ? "unassign" : null;
}

module.exports = { config, BOT_LOGIN, parseCommand, marker, hasMarker, mentionsIssue, daysBetween, nextStep };

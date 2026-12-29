import type { RepoPilotConfig } from "../config.js";
import { upsertComment } from "../github/comments.js";
import type { Logger, Octokit, RepoRef } from "../github/types.js";
import { MARKERS, renderQaFailure, renderQaSuccess } from "../render/markdown.js";
import { CHECK_NAMES } from "./pull-requests.js";

export interface QaRun {
  /** e.g. `.github/workflows/repopilot-qa.yml` */
  path: string;
  event: string;
  displayTitle: string;
  conclusion: string | null;
  htmlUrl: string;
}

/**
 * The QA workflow sets `run-name: RepoPilot QA #<pr> @<sha> (<mode>: <suites>)`.
 * Parsing it back lets RepoPilot match a finished run to its PR without
 * storing any state.
 */
export function parseQaRunTitle(title: string): { prNumber: number; sha: string; suites: string[] } | null {
  const m = title.match(/RepoPilot QA #(\d+) @([0-9a-f]{7,40})(?: \((?:\w+)(?::\s*([^)]*))?\))?/i);
  if (!m) return null;
  return {
    prNumber: Number(m[1]),
    sha: m[2]!,
    suites: (m[3] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}

const CONCLUSIONS = new Set(["success", "failure", "cancelled", "timed_out", "neutral", "skipped", "action_required"]);

/** Workflow run finished → close the loop on the PR's QA check, and update the QA comment: a failure mentions the author, a success doesn't. */
export async function handleQaRunCompleted(
  ctx: { octokit: Octokit; repo: RepoRef; log: Logger; config: RepoPilotConfig },
  run: QaRun,
): Promise<void> {
  const { octokit, repo, log } = ctx;
  if (run.event !== "workflow_dispatch" || !run.path.endsWith(`/${ctx.config.qa.workflow}`)) return;

  const parsed = parseQaRunTitle(run.displayTitle);
  if (!parsed) {
    log.warn({ title: run.displayTitle }, "QA run title doesn't follow the RepoPilot run-name format");
    return;
  }

  const { data: pr } = await octokit.rest.pulls.get({ ...repo, pull_number: parsed.prNumber });
  if (!pr.head.sha.startsWith(parsed.sha)) {
    log.info({ pr: pr.number }, "QA run is for an older commit; ignoring");
    return;
  }

  const { data: checks } = await octokit.rest.checks.listForRef({ ...repo, ref: pr.head.sha, check_name: CHECK_NAMES.qa });
  const conclusion = (run.conclusion && CONCLUSIONS.has(run.conclusion) ? run.conclusion : "failure") as
    | "success"
    | "failure"
    | "cancelled"
    | "timed_out"
    | "neutral"
    | "skipped"
    | "action_required";

  const output = {
    title: conclusion === "success" ? "All selected QA suites passed" : `QA ${conclusion.replace("_", " ")}`,
    summary: `[QA workflow run](${run.htmlUrl}) finished with **${conclusion}**.`,
  };
  const existing = checks.check_runs[0];
  if (existing) {
    await octokit.rest.checks.update({ ...repo, check_run_id: Number(existing.id), status: "completed", conclusion, details_url: run.htmlUrl, output });
  } else {
    await octokit.rest.checks.create({ ...repo, name: CHECK_NAMES.qa, head_sha: pr.head.sha, status: "completed", conclusion, details_url: run.htmlUrl, output });
  }

  if (conclusion === "success") {
    await upsertComment(octokit, repo, pr.number, MARKERS.qa, renderQaSuccess(run.htmlUrl, parsed.suites));
  } else if (conclusion === "failure" || conclusion === "timed_out") {
    await upsertComment(
      octokit,
      repo,
      pr.number,
      MARKERS.qa,
      `@${pr.user.login}\n\n${renderQaFailure(run.htmlUrl, parsed.suites)}`,
    );
  }
}

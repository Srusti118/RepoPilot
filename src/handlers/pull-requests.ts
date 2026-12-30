import type { AiProvider } from "../ai/client.js";
import type { RepoPilotConfig } from "../config.js";
import { upsertComment } from "../github/comments.js";
import type { Logger, Octokit, RepoRef } from "../github/types.js";
import { severityAtLeast, type PrFile } from "../pr/findings.js";
import { linkedIssueNumbers, reviewPullRequest, type ReviewResult } from "../pr/review.js";
import { classifyFiles } from "../qa/classify.js";
import { planQa, type QaPlan } from "../qa/plan.js";
import { MARKERS, renderInlineComment, renderQaPlan, renderReviewBody } from "../render/markdown.js";

export const CHECK_NAMES = {
  review: "RepoPilot Review",
  qa: "RepoPilot Adaptive QA",
} as const;

export interface PrContext {
  octokit: Octokit;
  repo: RepoRef;
  log: Logger;
  ai: AiProvider;
  config: RepoPilotConfig;
  defaultBranch: string;
}

export interface PrData {
  number: number;
  title: string;
  body: string | null;
  headSha: string;
  labels: string[];
  draft: boolean;
  /** True when the head branch lives in a fork. */
  fromFork: boolean;
}

/** PR opened / updated → AI review → adaptive QA plan → QA dispatch. */
export async function processPullRequest(ctx: PrContext, pr: PrData): Promise<void> {
  if (pr.draft) {
    ctx.log.info({ pr: pr.number }, "Draft PR; waiting for ready_for_review");
    return;
  }
  const files = await listPrFiles(ctx, pr.number);

  let review: ReviewResult | null = null;
  if (ctx.config.features.prReview) review = await runReview(ctx, pr, files);
  if (ctx.config.features.adaptiveQa) await runAdaptiveQa(ctx, pr, files, { reviewRisk: review?.risk });
}

export async function listPrFiles(ctx: Pick<PrContext, "octokit" | "repo">, prNumber: number): Promise<PrFile[]> {
  const files = await ctx.octokit.paginate(ctx.octokit.rest.pulls.listFiles, { ...ctx.repo, pull_number: prNumber, per_page: 100 });
  return files.map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch }));
}

export async function runReview(ctx: PrContext, pr: PrData, files: PrFile[]): Promise<ReviewResult> {
  const { octokit, repo } = ctx;
  const check = await octokit.rest.checks.create({
    ...repo,
    name: CHECK_NAMES.review,
    head_sha: pr.headSha,
    status: "in_progress",
    output: { title: "Reviewing…", summary: "RepoPilot is reviewing this change." },
  });

  try {
    const linkedIssues = await Promise.all(
      linkedIssueNumbers(pr.body).slice(0, 3).map(async (number) => {
        try {
          const { data } = await octokit.rest.issues.get({ ...repo, issue_number: number });
          return { number, title: data.title, body: data.body ?? "" };
        } catch {
          return null;
        }
      }),
    );

    const result = await reviewPullRequest(ctx.ai, {
      title: pr.title,
      body: pr.body ?? "",
      files,
      linkedIssues: linkedIssues.filter((i) => i !== null),
      config: ctx.config.review,
    }, repo);

    const blocking = [...result.inline, ...result.general].filter((f) => severityAtLeast(f.severity, ctx.config.review.blockingSeverity));
    await postInlineComments(ctx, pr, result);
    await upsertComment(octokit, repo, pr.number, MARKERS.review, renderReviewBody(result, blocking));

    await octokit.rest.checks.update({
      ...repo,
      check_run_id: Number(check.data.id),
      status: "completed",
      conclusion: blocking.length ? "failure" : "success",
      output: {
        title: blocking.length
          ? `${blocking.length} blocking finding${blocking.length === 1 ? "" : "s"}`
          : `Risk: ${result.risk} · ${result.inline.length + result.general.length} finding(s)`,
        summary: result.summary,
      },
    });
    return result;
  } catch (error) {
    await octokit.rest.checks.update({
      ...repo,
      check_run_id: Number(check.data.id),
      status: "completed",
      conclusion: "neutral",
      output: { title: "Review could not run", summary: "RepoPilot hit an error while reviewing. See the app logs." },
    });
    throw error;
  }
}

/** Post inline findings as one review, skipping any RepoPilot already left on the same line in an earlier push. */
async function postInlineComments(ctx: PrContext, pr: PrData, result: ReviewResult): Promise<void> {
  if (!result.inline.length) return;
  const { octokit, repo } = ctx;
  const existing = await octokit.paginate(octokit.rest.pulls.listReviewComments, { ...repo, pull_number: pr.number, per_page: 100 });
  const seen = new Set(
    existing.filter((c) => c.user?.type === "Bot").map((c) => `${c.path}:${c.line ?? c.original_line}:${c.body.split("\n")[0]}`),
  );
  const comments = result.inline
    .map((f) => ({ path: f.path, line: f.line, side: "RIGHT" as const, body: renderInlineComment(f) }))
    .filter((c) => !seen.has(`${c.path}:${c.line}:${c.body.split("\n")[0]}`));
  if (!comments.length) return;

  await octokit.rest.pulls.createReview({
    ...repo,
    pull_number: pr.number,
    commit_id: pr.headSha,
    // COMMENT only: RepoPilot never approves or requests changes; the check run carries the verdict.
    event: "COMMENT",
    body: `RepoPilot left ${comments.length} comment${comments.length === 1 ? "" : "s"}. Summary in the RepoPilot Review comment below.`,
    comments,
  });
}

export async function runAdaptiveQa(
  ctx: PrContext,
  pr: PrData,
  files: PrFile[],
  options: { reviewRisk?: ReviewResult["risk"] | undefined; requestedMode?: "targeted" | "full"; approvedByMaintainer?: boolean } = {},
): Promise<QaPlan> {
  const { octokit, repo, config } = ctx;
  const classification = classifyFiles(files, config.qa.categories);
  const plan = planQa({
    classification,
    config: config.qa,
    labels: pr.labels,
    requestedMode: options.requestedMode,
    reviewRisk: options.reviewRisk,
  });

  const baseCheck = { ...repo, name: CHECK_NAMES.qa, head_sha: pr.headSha };
  const summary = renderQaPlan(plan, classification);

  if (plan.mode === "skip") {
    await octokit.rest.checks.create({
      ...baseCheck,
      status: "completed",
      conclusion: "skipped",
      output: { title: "QA skipped", summary },
    });
    await upsertComment(octokit, repo, pr.number, MARKERS.qa, summary);
    return plan;
  }

  if (pr.fromFork && !config.qa.autoRunForForks && !options.approvedByMaintainer) {
    // Left queued on purpose: a required check stays pending until a maintainer approves the run.
    await octokit.rest.checks.create({
      ...baseCheck,
      status: "queued",
      output: {
        title: "Waiting for maintainer approval",
        summary: `${summary}\n\nThis PR comes from a fork. A maintainer must comment \`/repopilot qa\` to run QA with repository secrets.`,
      },
    });
    await upsertComment(octokit, repo, pr.number, MARKERS.qa, `${summary}\n\n> ⏸️ Fork PR — waiting for a maintainer to comment \`/repopilot qa\`.`);
    return plan;
  }

  const check = await octokit.rest.checks.create({
    ...baseCheck,
    status: "in_progress",
    output: { title: `${plan.mode === "full" ? "Full" : "Targeted"} QA running`, summary },
  });

  try {
    await octokit.rest.actions.createWorkflowDispatch({
      ...repo,
      workflow_id: config.qa.workflow,
      ref: config.qa.workflowRef ?? ctx.defaultBranch,
      inputs: {
        pr_number: String(pr.number),
        head_sha: pr.headSha,
        mode: plan.mode,
        suites: plan.suites.join(","),
      },
    });
    await upsertComment(octokit, repo, pr.number, MARKERS.qa, summary);
  } catch (error) {
    ctx.log.warn({ err: error, workflow: config.qa.workflow }, "Could not dispatch QA workflow");
    await octokit.rest.checks.update({
      ...repo,
      check_run_id: Number(check.data.id),
      status: "completed",
      conclusion: "neutral",
      output: {
        title: "QA workflow not found",
        summary: `${summary}\n\nRepoPilot could not start \`.github/workflows/${config.qa.workflow}\` on \`${config.qa.workflowRef ?? ctx.defaultBranch}\`. Copy \`templates/repopilot-qa.yml\` from the RepoPilot repository into this repo to enable Adaptive QA.`,
      },
    });
  }
  return plan;
}

import type { RepoPilotConfig } from "../config.js";
import { ensureLabels, labelSpec, upsertComment } from "../github/comments.js";
import type { Logger, Octokit, RepoRef } from "../github/types.js";
import { linkedIssueNumbers } from "../pr/review.js";
import { MARKERS, regressionMarker, renderRegressionIssue, renderRegressionUpdate, renderVerification } from "../render/markdown.js";
import { runHealthChecks } from "../verify/health.js";

export interface VerifyContext {
  octokit: Octokit;
  repo: RepoRef;
  log: Logger;
  config: RepoPilotConfig;
  fetchImpl?: typeof fetch;
}

export interface MergedPr {
  number: number;
  title: string;
  body: string | null;
  author: string;
  mergedBy?: string | undefined;
  mergeSha: string;
}

/**
 * Merge (or deployment) → probe the running application → either mark the
 * linked issues verified, or open a regression issue and alert owners.
 */
export async function verifyDeployment(ctx: VerifyContext, prs: MergedPr[], target: string): Promise<"healthy" | "regression" | "skipped"> {
  const { octokit, repo, log, config } = ctx;
  const checks = config.verification.healthChecks;
  if (!config.features.postMergeVerification || checks.length === 0 || prs.length === 0) {
    log.info({ target, prs: prs.map((p) => p.number) }, "Verification skipped (disabled, no health checks, or no PRs)");
    return "skipped";
  }

  const results = await runHealthChecks(checks, ctx.fetchImpl);
  const healthy = results.every((r) => r.ok);
  const report = renderVerification(results, target);

  for (const pr of prs) await upsertComment(octokit, repo, pr.number, MARKERS.verification, report);

  if (healthy) {
    await ensureLabels(octokit, repo, [labelSpec("repopilot:verified")]);
    for (const pr of prs) {
      for (const issue of linkedIssueNumbers(pr.body)) {
        await octokit.rest.issues
          .addLabels({ ...repo, issue_number: issue, labels: ["repopilot:verified"] })
          .catch((err: unknown) => log.warn({ err, issue }, "Could not label linked issue"));
        await octokit.rest.issues.createComment({
          ...repo,
          issue_number: issue,
          body: `✅ **Verified resolution** — the fix from #${pr.number} is live on \`${target}\` and all health checks pass.`,
        });
      }
    }
    log.info({ target, prs: prs.map((p) => p.number) }, "Post-merge verification passed");
    return "healthy";
  }

  const primary = prs[0]!;
  const open = await findOpenRegression(octokit, repo, regressionMarker(primary.number, target));
  if (open) {
    await octokit.rest.issues.createComment({ ...repo, issue_number: open, body: renderRegressionUpdate(results, target, primary.mergeSha) });
    log.warn({ target, issue: open }, "Post-merge regression still failing");
    return "regression";
  }

  const { title, body } = renderRegressionIssue({
    prNumber: primary.number,
    prTitle: primary.title,
    prAuthor: primary.author,
    mergedBy: primary.mergedBy,
    target,
    sha: primary.mergeSha,
    results,
    alert: config.verification.alert,
  });
  const extra = prs.length > 1 ? `\n\nOther PRs in this deployment: ${prs.slice(1).map((p) => `#${p.number}`).join(", ")}` : "";
  await ensureLabels(octokit, repo, [labelSpec("repopilot:regression"), labelSpec("severity:high")]);
  const { data: issue } = await octokit.rest.issues.create({
    ...repo,
    title,
    body: body + extra,
    labels: ["repopilot:regression", "severity:high"],
  });
  log.warn({ target, issue: issue.number }, "Post-merge regression detected");
  return "regression";
}

/** Listed by label because GitHub's search index lags behind new issues. */
async function findOpenRegression(octokit: Octokit, repo: RepoRef, marker: string): Promise<number | undefined> {
  const issues = await octokit.paginate(octokit.rest.issues.listForRepo, {
    ...repo,
    state: "open",
    labels: "repopilot:regression",
    per_page: 100,
  });
  return issues.find((i) => i.user?.type === "Bot" && i.body?.includes(marker))?.number;
}

/** PRs merged into the commit a deployment shipped. */
export async function mergedPrsForCommit(octokit: Octokit, repo: RepoRef, sha: string): Promise<MergedPr[]> {
  const { data } = await octokit.rest.repos.listPullRequestsAssociatedWithCommit({ ...repo, commit_sha: sha });
  return data
    .filter((pr) => pr.merged_at)
    .map((pr) => ({
      number: pr.number,
      title: pr.title,
      body: pr.body,
      author: pr.user?.login ?? "unknown",
      mergeSha: pr.merge_commit_sha ?? sha,
    }));
}

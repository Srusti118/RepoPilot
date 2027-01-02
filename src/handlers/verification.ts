import type { RepoPilotConfig } from "../config.js";
import { ensureLabels, labelSpec, upsertComment } from "../github/comments.js";
import type { Logger, Octokit, RepoRef } from "../github/types.js";
import { linkedIssueNumbers } from "../pr/review.js";
import { MARKERS, renderRegressionIssue, renderVerification } from "../render/markdown.js";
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

export interface DeploymentRef {
  id: number | bigint;
  environment: string;
  sha: string;
}

export interface DeploymentLookupLimits {
  maxDeploymentLookups?: number;
  maxComparePages?: number;
  maxCommitLookups?: number;
}

export const DEPLOYMENT_LIMITS = {
  maxDeploymentLookups: 10,
  maxComparePages: 3,
  maxCommitLookups: 50,
} as const;

const COMPARE_PAGE_SIZE = 100;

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

/**
 * All merged PRs shipped in a deployment, by comparing against the previous
 * successful deployment to the same environment.
 *
 * Bounded API budget (default):
 * - 1 listDeployments + up to 10 listDeploymentStatuses
 * - up to 3 compareCommitsWithBasehead pages (per_page: 100)
 * - up to 50 listPullRequestsAssociatedWithCommit calls
 *
 * Falls back to `mergedPrsForCommit` for the deployment SHA when there is no
 * previous successful deployment, history diverged, a limit is hit, or an
 * API error occurs. Returns `[]` on redeploys and rollbacks.
 */
export async function mergedPrsForDeployment(
  octokit: Octokit,
  repo: RepoRef,
  deployment: DeploymentRef,
  log: Logger,
  limits: DeploymentLookupLimits = {},
): Promise<MergedPr[]> {
  const maxDeploymentLookups = limits.maxDeploymentLookups ?? DEPLOYMENT_LIMITS.maxDeploymentLookups;
  const maxComparePages = limits.maxComparePages ?? DEPLOYMENT_LIMITS.maxComparePages;
  const maxCommitLookups = limits.maxCommitLookups ?? DEPLOYMENT_LIMITS.maxCommitLookups;

  try {
    const previous = await findPreviousSuccessfulDeployment(octokit, repo, deployment, maxDeploymentLookups, log);
    if (!previous) {
      log.info(
        { environment: deployment.environment, sha: deployment.sha },
        "No previous successful deployment found; checking only the deployed commit",
      );
      return await mergedPrsForCommit(octokit, repo, deployment.sha);
    }

    if (previous.sha === deployment.sha) {
      log.info({ environment: deployment.environment, sha: deployment.sha }, "Redeploy of the same commit; skipping PR verification");
      return [];
    }

    const compared = await compareDeploymentCommits(octokit, repo, previous.sha, deployment.sha, maxComparePages, maxCommitLookups);
    if (compared.kind === "skip") {
      log.info(
        { environment: deployment.environment, previousSha: previous.sha, sha: deployment.sha, reason: compared.reason },
        "Deployment is not ahead of the previous successful deployment; skipping PR verification",
      );
      return [];
    }
    if (compared.kind === "fallback") {
      log.warn(
        { environment: deployment.environment, previousSha: previous.sha, sha: deployment.sha, reason: compared.reason },
        "Falling back to single-commit PR lookup",
      );
      return await mergedPrsForCommit(octokit, repo, deployment.sha);
    }

    // Deduplicate PRs across merge, rebase, and squash commits.
    const byNumber = new Map<number, MergedPr>();
    for (const sha of compared.commits) {
      const prs = await mergedPrsForCommit(octokit, repo, sha);
      for (const pr of prs) {
        const existing = byNumber.get(pr.number);
        if (!existing || pr.mergeSha === sha) {
          byNumber.set(pr.number, pr);
        }
      }
    }
    return [...byNumber.values()];
  } catch (err: unknown) {
    log.warn(
      { err, environment: deployment.environment, sha: deployment.sha },
      "Could not compare deployment commits; falling back to single-commit PR lookup",
    );
    return await mergedPrsForCommit(octokit, repo, deployment.sha);
  }
}

async function findPreviousSuccessfulDeployment(
  octokit: Octokit,
  repo: RepoRef,
  current: DeploymentRef,
  maxLookups: number,
  log: Logger,
): Promise<{ id: number | bigint; sha: string } | null> {
  const { data: deployments } = await octokit.rest.repos.listDeployments({
    ...repo,
    environment: current.environment,
    per_page: maxLookups + 1,
  });

  let checked = 0;
  for (const dep of deployments) {
    if (dep.id === current.id) continue;
    if (checked >= maxLookups) {
      log.warn(
        { environment: current.environment, checked, maxLookups },
        "Reached deployment lookup limit without finding a previous successful deployment",
      );
      return null;
    }
    checked++;
    const { data: statuses } = await octokit.rest.repos.listDeploymentStatuses({
      ...repo,
      deployment_id: Number(dep.id),
      per_page: 10,
    });
    // GitHub marks the previously active deployment `inactive` when a new one succeeds,
    // so check whether the deployment ever reached `success`.
    if (statuses.some((s) => s.state === "success")) {
      return { id: dep.id, sha: dep.sha };
    }
  }
  return null;
}

type CompareResult =
  | { kind: "commits"; commits: string[] }
  | { kind: "skip"; reason: "identical" | "behind" }
  | { kind: "fallback"; reason: string };

async function compareDeploymentCommits(
  octokit: Octokit,
  repo: RepoRef,
  previousSha: string,
  currentSha: string,
  maxComparePages: number,
  maxCommitLookups: number,
): Promise<CompareResult> {
  const basehead = `${previousSha}...${currentSha}`;
  const commits: string[] = [];
  let page = 1;

  while (page <= maxComparePages) {
    const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
      ...repo,
      basehead,
      per_page: COMPARE_PAGE_SIZE,
      page,
    });

    if (page === 1) {
      if (data.status === "identical") return { kind: "skip", reason: "identical" };
      if (data.status === "behind") return { kind: "skip", reason: "behind" };
      if (data.status === "diverged") return { kind: "fallback", reason: "history diverged between deployments" };
      if (data.total_commits > maxCommitLookups) {
        return { kind: "fallback", reason: `${data.total_commits} commits exceeds limit of ${maxCommitLookups}` };
      }
      if (data.total_commits > maxComparePages * COMPARE_PAGE_SIZE) {
        return { kind: "fallback", reason: `${data.total_commits} commits exceeds ${maxComparePages} compare pages` };
      }
    }

    if (data.commits.length === 0) break;
    for (const c of data.commits) commits.push(c.sha);

    if (commits.length >= data.total_commits) break;
    page++;
  }

  if (page > maxComparePages) {
    return { kind: "fallback", reason: `compare pagination exceeded ${maxComparePages} pages` };
  }
  if (commits.length > maxCommitLookups) {
    return { kind: "fallback", reason: `${commits.length} commits exceeds limit of ${maxCommitLookups}` };
  }
  if (commits.length === 0) {
    return { kind: "skip", reason: "identical" };
  }
  return { kind: "commits", commits };
}

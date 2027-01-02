import type { AiProvider } from "../ai/client.js";
import { recommendContributors, type ContributorSuggestion } from "../assignment/contributors.js";
import type { RepoPilotConfig } from "../config.js";
import { ensureLabels, labelSpec, upsertComment } from "../github/comments.js";
import { fetchFiles, listSourceFiles, rankPaths } from "../github/repo-context.js";
import type { Logger, Octokit, RepoRef } from "../github/types.js";
import { analyzeForDeveloper, type DeveloperMode } from "../intelligence/developer-mode.js";
import { buildDuplicateSearchQuery, detectDuplicates, type DuplicateCandidate, type RelatedIssue } from "../intelligence/duplicates.js";
import { triageIssue } from "../intelligence/triage.js";
import { MARKERS, renderIssueAnalysis } from "../render/markdown.js";

export interface IssueContext {
  octokit: Octokit;
  repo: RepoRef;
  log: Logger;
  ai: AiProvider;
  config: RepoPilotConfig;
  defaultBranch: string;
}

export interface IssueData {
  number: number;
  title: string;
  body: string | null;
  labels: string[];
  author: string;
}

/**
 * Issue → triage → Developer Mode → contributor suggestion, posted as a single
 * comment that is updated in place on re-runs.
 */
export async function analyzeIssue(ctx: IssueContext, issue: IssueData, options: { force?: boolean } = {}): Promise<void> {
  const { octokit, repo, log, ai, config } = ctx;
  const { features } = config;
  if (!features.triage && !options.force) return;

  const only = config.triage.onlyWithLabels;
  if (!options.force && only.length && !issue.labels.some((l) => only.includes(l))) {
    log.info({ issue: issue.number }, "Issue lacks a triage label filter match; skipping");
    return;
  }

  const input = { title: issue.title, body: issue.body ?? "", labels: issue.labels };
  const triage = await triageIssue(ai, input);

  let dev: DeveloperMode | null = null;
  let candidatePaths: string[] = [];
  if (features.developerMode && (triage.type === "bug" || options.force)) {
    const filePaths = await listSourceFiles(octokit, repo, ctx.defaultBranch);
    const rankedPaths = rankPaths(filePaths, `${issue.title}\n${issue.body ?? ""}`, triage.keywords);
    const files = ai.enabled ? await fetchFiles(octokit, repo, ctx.defaultBranch, rankedPaths) : [];
    dev = await analyzeForDeveloper(ai, { issue: input, triage, filePaths, files, rankedPaths });
    candidatePaths = dev.affectedFiles.map((f) => f.path);
    if (candidatePaths.length === 0) candidatePaths = rankedPaths.slice(0, 5);
  }

  let contributors: ContributorSuggestion[] | null = null;
  if (features.assignment && candidatePaths.length) {
    contributors = await recommendContributors(octokit, repo, candidatePaths, {
      exclude: [...config.assignment.exclude],
      limit: config.assignment.maxSuggestions,
    });
    if (!config.assignment.suggestOnly && contributors[0]) {
      await assignIfAllowed(ctx, issue.number, contributors[0].login);
    }
  }

  let related: RelatedIssue[] = [];
  if (config.triage.detectDuplicates) {
    const candidates = await findDuplicateCandidates(ctx, issue, triage.keywords);
    related = await detectDuplicates(ai, { title: issue.title, body: issue.body ?? "", keywords: triage.keywords }, candidates);
  }

  if (config.triage.applyLabels) {
    const labels = [`type:${triage.type}`, `severity:${triage.severity}`];
    if (dev?.difficulty === "good-first-issue") labels.push("good first issue");
    // Replace RepoPilot's own type/severity labels from a previous run; leave every other label alone.
    const stale = issue.labels.filter((l) => /^(type|severity):/.test(l) && !labels.includes(l));
    for (const name of stale) {
      await octokit.rest.issues.removeLabel({ ...repo, issue_number: issue.number, name }).catch(() => undefined);
    }
    await ensureLabels(octokit, repo, labels.map(labelSpec));
    await octokit.rest.issues.addLabels({ ...repo, issue_number: issue.number, labels });
  }

  await upsertComment(octokit, repo, issue.number, MARKERS.issue, renderIssueAnalysis(triage, dev, contributors, related));
  log.info({ issue: issue.number, type: triage.type, severity: triage.severity, source: triage.source }, "Issue analysed");
}

/** Make at most one GitHub Search request for open issues matching the report. Never throws. */
async function findDuplicateCandidates(ctx: IssueContext, issue: IssueData, keywords: string[]): Promise<DuplicateCandidate[]> {
  const { octokit, repo, log } = ctx;
  const q = buildDuplicateSearchQuery(repo.owner, repo.repo, issue.title, keywords);
  try {
    const { data } = await octokit.rest.search.issuesAndPullRequests({ q, per_page: 10 });
    return data.items
      .filter((item) => !item.pull_request && item.number !== issue.number)
      .map((item) => ({
        number: item.number,
        title: item.title,
        body: item.body ?? null,
      }));
  } catch (err: unknown) {
    log.warn({ err, issue: issue.number }, "Duplicate search failed; continuing analysis");
    return [];
  }
}

export async function assignIfAllowed(ctx: Pick<IssueContext, "octokit" | "repo" | "log">, issueNumber: number, login: string): Promise<boolean> {
  try {
    await ctx.octokit.rest.issues.checkUserCanBeAssigned({ ...ctx.repo, assignee: login });
  } catch {
    ctx.log.info({ login }, "User cannot be assigned in this repository");
    return false;
  }
  await ctx.octokit.rest.issues.addAssignees({ ...ctx.repo, issue_number: issueNumber, assignees: [login] });
  return true;
}

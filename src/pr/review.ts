import picomatch from "picomatch";
import { z } from "zod";
import type { AiProvider } from "../ai/client.js";
import type { RepoRef } from "../github/types.js";
import { UNTRUSTED_INPUT_RULES, fence } from "../ai/prompts.js";
import type { RepoPilotConfig } from "../config.js";
import { parsePatch } from "./diff.js";
import { FindingSchema, missingTests, sortFindings, staticFindings, type Finding, type PrFile } from "./findings.js";

export const AiReviewSchema = z.object({
  summary: z.string().describe("What the PR does and your overall assessment, 2-4 sentences."),
  risk: z.enum(["low", "medium", "high"]).describe("Chance this change breaks something in production."),
  findings: z.array(FindingSchema),
  testGaps: z.array(z.string()).describe("Behaviour the PR changes that no test in the diff covers."),
  addressesLinkedIssue: z
    .enum(["yes", "partially", "no", "no-linked-issue"])
    .describe("Whether the change plausibly fixes the linked issue(s)."),
});

export interface ReviewResult {
  summary: string;
  risk: "low" | "medium" | "high";
  /** Findings that map to a line in the diff and can be posted inline. */
  inline: Finding[];
  /** Findings whose line is outside the diff; reported in the review body. */
  general: Finding[];
  testGaps: string[];
  addressesLinkedIssue: z.infer<typeof AiReviewSchema>["addressesLinkedIssue"];
  source: "ai" | "heuristic";
  reviewedFiles: number;
  skippedFiles: string[];
}

export interface ReviewInput {
  title: string;
  body: string;
  files: PrFile[];
  linkedIssues: Array<{ number: number; title: string; body: string }>;
  config: RepoPilotConfig["review"];
}

const SYSTEM = `You are a senior engineer reviewing a pull request.
Report real problems: bugs, security issues, data-loss risks, broken error handling, race conditions, missing edge cases, performance traps, and missing tests for changed behaviour.
Do not comment on formatting or style a linter would catch, and do not praise. Fewer, accurate findings beat many speculative ones.
Every finding must point at a line that appears in the diff (an added "+" line or a context line) on the new side.
Severity: critical = will break production or is exploitable; high = likely bug; medium = bug in an edge case or a real maintainability hazard; low = minor.

${UNTRUSTED_INPUT_RULES}`;

const DIFF_BUDGET = 150_000;

export async function reviewPullRequest(ai: AiProvider, input: ReviewInput, repo: RepoRef): Promise<ReviewResult> {
  const ignore = picomatch(input.config.ignore, { dot: true });
  const reviewable = input.files.filter((f) => !ignore(f.filename) && f.patch);
  const skippedFiles = input.files.filter((f) => !reviewable.includes(f)).map((f) => f.filename);

  // Whole files only: a file whose patch doesn't fit the budget is skipped and listed, never cut mid-hunk.
  const included: PrFile[] = [];
  let used = 0;
  for (const file of reviewable) {
    const size = file.patch!.length;
    if (used + size > DIFF_BUDGET) {
      skippedFiles.push(file.filename);
      continue;
    }
    included.push(file);
    used += size;
  }

  const mechanical = staticFindings(included);

  const prompt = [
    fence("pr_title", input.title),
    fence("pr_body", input.body || "(no description)"),
    ...input.linkedIssues.map((issue) =>
      fence("issue_body", `#${issue.number} ${issue.title}\n\n${issue.body}`, { number: String(issue.number) }),
    ),
    ...included.map((f) =>
      fence("diff", f.patch!, { path: f.filename, status: f.status }),
    ),
    skippedFiles.length ? `Files not shown (generated, ignored or too large): ${skippedFiles.join(", ")}` : "",
    "Review this pull request.",
  ]
    .filter(Boolean)
    .join("\n\n");

  const aiReview = included.length
    ? await ai.structured({ repo, task: "review", schema: AiReviewSchema, system: SYSTEM, prompt, effort: "high", maxTokens: 32000 })
    : null;

  const all = sortFindings(dedupe([...mechanical, ...(aiReview?.findings ?? [])]));
  const patches = new Map(included.map((f) => [f.filename, parsePatch(f.patch).commentable]));
  const inline: Finding[] = [];
  const general: Finding[] = [];
  for (const finding of all) {
    const lines = patches.get(finding.path);
    if (lines?.has(finding.line) && inline.length < input.config.maxComments) inline.push(finding);
    else general.push(finding);
  }

  if (aiReview) {
    return {
      summary: aiReview.summary,
      risk: aiReview.risk,
      inline,
      general,
      testGaps: aiReview.testGaps,
      addressesLinkedIssue: aiReview.addressesLinkedIssue,
      source: "ai",
      reviewedFiles: included.length,
      skippedFiles,
    };
  }

  return {
    summary: ai.enabled
      ? "AI review was unavailable for this run; only automated static checks were applied."
      : "AI review is disabled for this installation; only automated static checks were applied.",
    risk: all.some((f) => f.severity === "critical" || f.severity === "high") ? "high" : included.length > 20 ? "medium" : "low",
    inline,
    general,
    testGaps: missingTests(included) ? ["Source files changed but no test files were added or updated."] : [],
    addressesLinkedIssue: input.linkedIssues.length ? "partially" : "no-linked-issue",
    source: "heuristic",
    reviewedFiles: included.length,
    skippedFiles,
  };
}

function dedupe(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.path}:${f.line}:${f.category}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Issue numbers a PR body says it closes: "Fixes #12", "closes owner/repo#3" (same repo only), "resolves #4". */
export function linkedIssueNumbers(body: string | null | undefined): number[] {
  if (!body) return [];
  const numbers = new Set<number>();
  for (const m of body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi)) numbers.add(Number(m[1]));
  return [...numbers];
}

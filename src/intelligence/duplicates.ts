import { z } from "zod";
import type { AiProvider } from "../ai/client.js";
import { UNTRUSTED_INPUT_RULES, clip, fence } from "../ai/prompts.js";
import { extractKeywords } from "./triage.js";

export interface DuplicateCandidate {
  number: number;
  title: string;
  body: string | null;
}

export interface RelatedIssue {
  number: number;
  title: string;
  reason: string;
  score: number;
}

export interface IssueForDuplicateCheck {
  title: string;
  body: string;
  keywords: string[];
}

export const MAX_DUPLICATE_SUGGESTIONS = 3;
export const MAX_AI_CANDIDATES = 5;
export const DUPLICATE_SCORE_THRESHOLD = 0.35;

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "been", "have", "has", "had", "not", "but", "can", "will", "just", "when",
  "what", "where", "which", "who", "how", "why", "all", "any", "into", "out",
  "about", "after", "before", "over", "under", "again", "then", "than", "also",
  "bug", "fix", "issue", "error", "problem", "does", "doesn", "cannot", "unable",
]);

const DuplicateMatchSchema = z.object({
  duplicates: z.array(
    z.object({
      number: z.number().int(),
      reason: z.string().describe("One short sentence explaining why this issue describes the same problem."),
    }),
  ),
});

const SYSTEM = `You compare a new GitHub issue against a list of existing open issues to spot likely duplicates.
Return only the issue numbers from the provided candidates that clearly describe the same underlying problem.
Ignore issues that merely touch the same component or share generic words.
If none are likely duplicates, return an empty list.

${UNTRUSTED_INPUT_RULES}`;

/** Tokenise text into lowercase alphanumeric words, dropping stopwords and 1-char tokens. */
function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[a-z0-9_./-]{2,}/g)) {
    const word = match[0].replace(/^[_./-]+|[_./-]+$/g, "");
    if (word.length >= 2 && !STOPWORDS.has(word)) {
      tokens.add(word);
    }
  }
  return tokens;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const item of a) {
    if (b.has(item)) shared++;
  }
  return shared / (a.size + b.size - shared);
}

/** Build a single GitHub issue search query using repo scoping and a few informative terms. */
export function buildDuplicateSearchQuery(owner: string, repo: string, title: string, keywords: string[]): string {
  const terms: string[] = [];
  const seen = new Set<string>();

  const addTerm = (raw: string) => {
    const clean = raw.replace(/["'`:()[\]{}]/g, " ").trim().split(/\s+/)[0] ?? "";
    const lower = clean.toLowerCase();
    if (clean.length < 2 || STOPWORDS.has(lower) || seen.has(lower)) return;
    seen.add(lower);
    terms.push(clean);
  };

  for (const kw of keywords) {
    if (terms.length >= 3) break;
    addTerm(kw);
  }
  for (const word of tokenize(title)) {
    if (terms.length >= 5) break;
    addTerm(word);
  }

  return `repo:${owner}/${repo} is:issue is:open ${terms.join(" ")}`.trim().slice(0, 256);
}

/** Pure similarity score in [0, 1] comparing issue title and extracted keywords. */
export function scoreDuplicateCandidate(issue: IssueForDuplicateCheck, candidate: DuplicateCandidate): number {
  const titleA = tokenize(issue.title);
  const titleB = tokenize(candidate.title);
  const titleScore = jaccard(titleA, titleB);

  const kwA = new Set(issue.keywords.map((k) => k.toLowerCase()));
  const kwB = new Set(extractKeywords(`${candidate.title}\n${candidate.body ?? ""}`).map((k) => k.toLowerCase()));

  if (kwA.size === 0 || kwB.size === 0) {
    return titleScore;
  }
  return 0.65 * titleScore + 0.35 * jaccard(kwA, kwB);
}

function buildHeuristicReason(issue: IssueForDuplicateCheck, candidate: DuplicateCandidate): string {
  const titleA = tokenize(issue.title);
  const titleB = tokenize(candidate.title);
  const sharedTitle = [...titleA].filter((t) => titleB.has(t));

  const kwA = new Set(issue.keywords.map((k) => k.toLowerCase()));
  const sharedKw = extractKeywords(`${candidate.title}\n${candidate.body ?? ""}`).filter((k) => kwA.has(k.toLowerCase()));

  const shared = [...new Set([...sharedKw, ...sharedTitle])].slice(0, 3);
  if (shared.length > 0) {
    return `Similar title/keywords (${shared.join(", ")})`;
  }
  return "Similar title";
}

/** Score, filter by threshold, and return candidates sorted best-first. */
export function rankDuplicateCandidates(
  issue: IssueForDuplicateCheck,
  candidates: DuplicateCandidate[],
  threshold = DUPLICATE_SCORE_THRESHOLD,
  limit = MAX_AI_CANDIDATES,
): RelatedIssue[] {
  return candidates
    .map((candidate) => ({
      number: candidate.number,
      title: candidate.title,
      score: scoreDuplicateCandidate(issue, candidate),
      reason: buildHeuristicReason(issue, candidate),
    }))
    .filter((item) => item.score >= threshold)
    .sort((a, b) => b.score - a.score || a.number - b.number)
    .slice(0, limit);
}

/**
 * Identify likely duplicate open issues.
 * Uses pure title/keyword scoring first, and confirms the top candidates with
 * AI when enabled (dropping any issue number not present in the candidate list).
 */
export async function detectDuplicates(
  ai: AiProvider,
  issue: IssueForDuplicateCheck,
  candidates: DuplicateCandidate[],
): Promise<RelatedIssue[]> {
  const ranked = rankDuplicateCandidates(issue, candidates, DUPLICATE_SCORE_THRESHOLD, MAX_AI_CANDIDATES);
  if (ranked.length === 0) return [];

  if (!ai.enabled) {
    return ranked.slice(0, MAX_DUPLICATE_SUGGESTIONS);
  }

  const candidateByNumber = new Map<number, { candidate: DuplicateCandidate; scored: RelatedIssue }>();
  for (const scored of ranked) {
    const candidate = candidates.find((c) => c.number === scored.number);
    if (candidate) candidateByNumber.set(scored.number, { candidate, scored });
  }

  const candidateBlocks = ranked
    .map((item) => {
      const candidate = candidateByNumber.get(item.number)?.candidate;
      const body = clip(candidate?.body ?? "(empty)", 1000);
      return fence("issue_candidate", `Title: ${item.title}\n\n${body}`, { number: String(item.number) });
    })
    .join("\n\n");

  const result = await ai.structured({
    schema: DuplicateMatchSchema,
    system: SYSTEM,
    prompt: `New issue:\n${fence("issue_title", issue.title)}\n\n${fence("issue_body", clip(issue.body || "(empty)", 1500))}\n\nOpen candidates:\n${candidateBlocks}`,
    effort: "low",
    maxTokens: 1500,
  });

  if (!result) {
    return ranked.slice(0, MAX_DUPLICATE_SUGGESTIONS);
  }

  const seen = new Set<number>();
  const confirmed: RelatedIssue[] = [];
  for (const match of result.duplicates) {
    const entry = candidateByNumber.get(match.number);
    if (!entry || seen.has(match.number)) continue;
    seen.add(match.number);
    confirmed.push({
      number: entry.scored.number,
      title: entry.scored.title,
      score: entry.scored.score,
      reason: match.reason.trim() || entry.scored.reason,
    });
    if (confirmed.length >= MAX_DUPLICATE_SUGGESTIONS) break;
  }
  return confirmed;
}

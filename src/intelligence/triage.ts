import { z } from "zod";
import type { AiProvider } from "../ai/client.js";
import { UNTRUSTED_INPUT_RULES, fence } from "../ai/prompts.js";

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const IssueTriageSchema = z.object({
  type: z.enum(["bug", "feature", "question", "docs", "chore"]),
  severity: z.enum(SEVERITIES),
  summary: z.string().describe("One or two sentences restating the problem in plain language."),
  reproductionSteps: z
    .array(z.string())
    .describe("Ordered steps to reproduce, taken from the report. Empty if the report gives none."),
  expectedBehavior: z.string().describe("What the reporter expected. Empty string if not stated."),
  actualBehavior: z.string().describe("What actually happens. Empty string if not stated."),
  missingInformation: z
    .array(z.string())
    .describe("Details a maintainer would need that the report does not include (version, OS, logs, ...)."),
  keywords: z.array(z.string()).describe("Identifiers, file names, error messages or component names useful for searching the code."),
  severityRationale: z.string(),
});

export type IssueTriage = z.infer<typeof IssueTriageSchema> & { source: "ai" | "heuristic" };

export interface IssueInput {
  title: string;
  body: string;
  labels?: string[];
}

const SYSTEM = `You triage GitHub issues for an open-source project.
Classify the issue, rate its severity, and extract reproduction details.

Severity guide:
- critical: data loss, security vulnerability, crash or outage for most users, no workaround.
- high: core feature broken for many users, or a regression; workaround is painful.
- medium: a feature misbehaves in some cases; a workaround exists.
- low: cosmetic problems, typos, minor annoyances, and all non-bug requests.

Only report what the issue says. Do not invent reproduction steps; list what is missing instead.

${UNTRUSTED_INPUT_RULES}`;

export async function triageIssue(ai: AiProvider, issue: IssueInput): Promise<IssueTriage> {
  const result = await ai.structured({
    schema: IssueTriageSchema,
    system: SYSTEM,
    prompt: `Triage this issue.\n\n${fence("issue_title", issue.title)}\n\n${fence("issue_body", issue.body || "(empty)")}`,
    effort: "low",
    maxTokens: 4000,
  });
  if (result) return { ...result, source: "ai" };
  return heuristicTriage(issue);
}

const SEVERITY_PATTERNS: Array<[Severity, RegExp]> = [
  ["critical", /\b(security|vulnerab\w*|cve-\d+|data loss|corrupt\w*|outage|production (is )?down|rce|xss|sql injection|leak\w*)\b/i],
  ["high", /\b(crash\w*|regression|broken|cannot|can't|unable to|fails? to|500 error|exception|blocker|urgent)\b/i],
  ["medium", /\b(error|incorrect|wrong|unexpected|bug|doesn't work|does not work|slow)\b/i],
];

const TYPE_PATTERNS: Array<[IssueTriage["type"], RegExp]> = [
  ["feature", /\b(feature request|add support|it would be (nice|great)|enhancement|proposal|suggest\w*)\b/i],
  ["question", /^(how|why|what|is it possible|can i)\b|\?\s*$/i],
  ["docs", /\b(docs?|documentation|readme|typo)\b/i],
  ["bug", /\b(bug|error|crash\w*|broken|fail\w*|exception|regression|doesn't work|does not work)\b/i],
];

/** Keyword-based triage used when Claude is unavailable. Deliberately conservative. */
export function heuristicTriage(issue: IssueInput): IssueTriage {
  const text = `${issue.title}\n${issue.body}`;
  const labels = (issue.labels ?? []).map((l) => l.toLowerCase());

  const type =
    (labels.includes("bug") && "bug") ||
    (labels.includes("enhancement") && "feature") ||
    TYPE_PATTERNS.find(([, re]) => re.test(issue.title))?.[0] ||
    TYPE_PATTERNS.find(([, re]) => re.test(text))?.[0] ||
    "question";

  const matched = type === "bug" ? SEVERITY_PATTERNS.find(([, re]) => re.test(text)) : undefined;
  const severity: Severity = matched?.[0] ?? (type === "bug" ? "medium" : "low");

  const steps = extractSteps(issue.body);
  return {
    type,
    severity,
    summary: issue.title,
    reproductionSteps: steps,
    expectedBehavior: extractSection(issue.body, /expected/i),
    actualBehavior: extractSection(issue.body, /actual|current behaviou?r/i),
    missingInformation: type === "bug" && steps.length === 0 ? ["Steps to reproduce"] : [],
    keywords: extractKeywords(text),
    severityRationale: matched ? `Matched "${text.match(matched[1])?.[0]}".` : "No strong severity signal in the report.",
    source: "heuristic",
  };
}

const isHeading = (line: string) => /^\s*(#{1,6}\s+|\*\*.+\*\*\s*:?\s*$)/.test(line);

/**
 * List items under a "Steps to reproduce" heading. Without one, only a numbered list
 * before the first heading counts: bullets are usually an environment or a wish list.
 */
function extractSteps(body: string): string[] {
  const section = extractSection(body, /steps|reproduc/i);
  const lines = (section || body).split(/\r?\n/);
  const firstHeading = section ? -1 : lines.findIndex(isHeading);
  const item = section ? /^\s*(?:\d+[.)]|[-*])\s+(.+)$/ : /^\s*\d+[.)]\s+(.+)$/;
  return (firstHeading === -1 ? lines : lines.slice(0, firstHeading))
    .map((line) => line.match(item)?.[1]?.trim())
    .filter((line): line is string => Boolean(line))
    .slice(0, 15);
}

/** Text under the first markdown heading (or bold line) matching `heading`, up to the next heading. */
function extractSection(body: string, heading: RegExp): string {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => isHeading(line) && heading.test(line));
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(isHeading);
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

/** Code-like tokens: `backticked`, file paths, CamelCase and snake_case identifiers. */
export function extractKeywords(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/`([^`\n]{2,60})`/g)) found.add(m[1]!.trim());
  for (const m of text.matchAll(/\b[\w./-]+\.(?:[jt]sx?|py|go|rb|rs|java|kt|cs|php|vue|svelte|css|scss|sql|ya?ml|json)\b/g)) found.add(m[0]);
  for (const m of text.matchAll(/\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-z0-9]+(?:_[a-z0-9]+)+)\b/g)) found.add(m[0]);
  return [...found].slice(0, 20);
}

import { z } from "zod";
import { parsePatch } from "./diff.js";

export const FINDING_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FindingSchema = z.object({
  path: z.string(),
  line: z.number().int().describe("Line number on the new (right) side of the diff."),
  severity: z.enum(FINDING_SEVERITIES),
  category: z.enum(["bug", "security", "performance", "reliability", "maintainability", "tests", "style"]),
  title: z.string().describe("Short headline, under 80 characters."),
  body: z.string().describe("What is wrong and why it matters, concretely."),
  suggestion: z.string().describe("Replacement code for the commented line(s), or empty string if none."),
});

export type Finding = z.infer<typeof FindingSchema>;

export interface PrFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string | undefined;
}

const SEVERITY_RANK: Record<FindingSeverity, number> = { critical: 4, high: 3, medium: 2, low: 1 };

export function severityAtLeast(severity: FindingSeverity, threshold: FindingSeverity | "never"): boolean {
  return threshold !== "never" && SEVERITY_RANK[severity] >= SEVERITY_RANK[threshold];
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
}

interface Rule {
  test: RegExp;
  appliesTo?: RegExp;
  severity: FindingSeverity;
  category: Finding["category"];
  title: string;
  body: string;
}

const TEST_FILE = /(\.(test|spec)\.|__tests__\/|(^|\/)(tests?|spec)\/|_test\.(go|py|rb)$|_spec\.rb$|(^|\/)test_[^/]*\.py$|Tests?\.(java|kt)$)/;

const RULES: Rule[] = [
  {
    test: /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|xox[bap]-[A-Za-z0-9-]{10,}|sk-ant-[A-Za-z0-9_-]{20,}/,
    severity: "critical",
    category: "security",
    title: "Possible secret committed",
    body: "This line looks like a credential. Remove it, rotate the secret, and load it from the environment instead.",
  },
  {
    test: /\b(describe|it|test)\.only\(/,
    appliesTo: TEST_FILE,
    severity: "high",
    category: "tests",
    title: "Focused test left in",
    body: "`.only` makes the runner skip every other test in the file.",
  },
  {
    test: /^\s*debugger;?\s*$/,
    severity: "medium",
    category: "reliability",
    title: "`debugger` statement",
    body: "This pauses execution whenever devtools are open.",
  },
  {
    test: /\beval\(/,
    severity: "high",
    category: "security",
    title: "`eval` on dynamic input",
    body: "`eval` executes arbitrary code; if any part of the argument is user-controlled this is code injection.",
  },
  {
    test: /^\s*console\.(log|debug)\(/,
    appliesTo: /\.[cm]?[jt]sx?$/,
    severity: "low",
    category: "maintainability",
    title: "Leftover console logging",
    body: "Debug logging in shipped code. Remove it or use the project's logger.",
  },
];

/**
 * Deterministic checks run on every PR, with or without AI. They catch the
 * mechanical mistakes (secrets, focused tests, debug statements) cheaply and
 * with no false "insight".
 */
export function staticFindings(files: PrFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    for (const { line, text } of parsePatch(file.patch).added) {
      for (const rule of RULES) {
        if (rule.appliesTo && !rule.appliesTo.test(file.filename)) continue;
        if (!rule.test.test(text)) continue;
        if (rule.appliesTo !== TEST_FILE && rule.category !== "security" && TEST_FILE.test(file.filename)) continue;
        findings.push({
          path: file.filename,
          line,
          severity: rule.severity,
          category: rule.category,
          title: rule.title,
          body: rule.body,
          suggestion: "",
        });
      }
    }
  }
  return findings;
}

/** True when source files changed but no test file did. */
export function missingTests(files: PrFile[]): boolean {
  const source = files.filter((f) => /\.(?:[cm]?[jt]sx?|py|go|rb|rs|java|kt|cs|php)$/.test(f.filename));
  return source.length > 0 && !source.some((f) => TEST_FILE.test(f.filename));
}

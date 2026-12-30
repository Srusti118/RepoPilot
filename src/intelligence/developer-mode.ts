import { z } from "zod";
import type { AiProvider } from "../ai/client.js";
import type { RepoRef } from "../github/types.js";
import { UNTRUSTED_INPUT_RULES, clip, fence } from "../ai/prompts.js";
import type { SourceFile } from "../github/repo-context.js";
import type { IssueInput, IssueTriage } from "./triage.js";

export const DeveloperModeSchema = z.object({
  overview: z.string().describe("Two or three sentences: what is wrong and where, for a contributor new to the code."),
  affectedFiles: z
    .array(
      z.object({
        path: z.string().describe("Repository-relative path. Must be a path from the provided file list."),
        symbols: z.array(z.string()).describe("Functions, classes or components in this file that are involved."),
        reason: z.string(),
      }),
    )
    .describe("Most likely location first."),
  rootCause: z.string().describe("The most likely cause, citing the code. Say plainly if it is a guess."),
  confidence: z.enum(["low", "medium", "high"]),
  suggestedFix: z.array(z.string()).describe("Ordered steps a contributor can follow. Describe the change; do not write a full patch."),
  testCases: z
    .array(
      z.object({
        title: z.string(),
        kind: z.enum(["unit", "integration", "api", "e2e", "regression", "manual"]),
        description: z.string().describe("Setup, action, and the assertion that proves the fix."),
      }),
    )
    .describe("Tests that would fail today and pass once fixed, plus regressions worth guarding."),
  risks: z.array(z.string()).describe("Things the fix could break, or edge cases to watch."),
  difficulty: z.enum(["good-first-issue", "moderate", "advanced"]),
});

export type DeveloperMode = z.infer<typeof DeveloperModeSchema> & { source: "ai" | "heuristic" };

const SYSTEM = `You are the "Developer Mode" analyst for a GitHub repository.
Given an issue, the repository's file list, and the contents of the files most likely to be involved, explain the problem to the contributor who will fix it:
where the bug lives, why it probably happens, which files and functions are affected, how to fix it, and which tests prove the fix.

Ground every claim in the code you were shown. Only cite paths that appear in the file list.
If the code shown is not enough to locate the problem, say so, set confidence to "low", and point to where to look next.

${UNTRUSTED_INPUT_RULES}`;

export interface DeveloperModeInput {
  issue: IssueInput;
  triage: IssueTriage;
  filePaths: string[];
  files: SourceFile[];
  /** Paths ranked by relevance; used as the heuristic answer when AI is off. */
  rankedPaths: string[];
}

export async function analyzeForDeveloper(ai: AiProvider, input: DeveloperModeInput, repo: RepoRef): Promise<DeveloperMode> {
  const prompt = [
    fence("issue_title", input.issue.title),
    fence("issue_body", clip(input.issue.body || "(empty)", 20_000)),
    `Triage so far: type=${input.triage.type}, severity=${input.triage.severity}.`,
    `<file_list count="${input.filePaths.length}">\n${clip(input.filePaths.join("\n"), 60_000)}\n</file_list>`,
    ...input.files.map((f) => fence("file", f.content, { path: f.path })),
    "Produce the Developer Mode analysis.",
  ].join("\n\n");

  const result = await ai.structured({
    repo, task: "developer-mode",
    schema: DeveloperModeSchema,
    system: SYSTEM,
    prompt,
    effort: "high",
    maxTokens: 16000,
  });

  if (result) {
    // Drop hallucinated paths: only keep files that exist in the repository.
    const known = new Set(input.filePaths);
    return { ...result, affectedFiles: result.affectedFiles.filter((f) => known.has(f.path)), source: "ai" };
  }
  return heuristicDeveloperMode(input);
}

export function heuristicDeveloperMode(input: DeveloperModeInput): DeveloperMode {
  return {
    overview: input.triage.summary,
    affectedFiles: input.rankedPaths.slice(0, 5).map((path) => ({
      path,
      symbols: [],
      reason: "File name or path matches terms in the issue.",
    })),
    rootCause: "Not analysed — AI analysis is disabled for this installation. The files above are a keyword match, not a diagnosis.",
    confidence: "low",
    suggestedFix: [],
    testCases: input.triage.reproductionSteps.length
      ? [
          {
            title: "Reproduce the reported behaviour",
            kind: "regression",
            description: `Automate the reproduction steps (${input.triage.reproductionSteps.length} steps) and assert the expected behaviour.`,
          },
        ]
      : [],
    risks: [],
    difficulty: "moderate",
    source: "heuristic",
  };
}

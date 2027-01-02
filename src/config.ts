import { z } from "zod";

/**
 * Per-repository configuration, read from `.github/repopilot.yml` in the
 * repository RepoPilot is installed on. Every field has a default, so an empty
 * (or missing) file gives a working setup.
 */

const CategoryGlobs = z
  .record(z.string(), z.array(z.string()))
  .describe("Additional file globs grouped by change category.");

export const RepoPilotConfigSchema = z.object({
  features: z
    .object({
      triage: z.boolean().default(true).describe("Analyze issues and apply triage labels."),
      developerMode: z.boolean().default(true).describe("Run Developer Mode for eligible issues."),
      assignment: z.boolean().default(true).describe("Suggest contributors for issues."),
      prReview: z.boolean().default(true).describe("Review pull requests."),
      adaptiveQa: z.boolean().default(true).describe("Plan and dispatch adaptive QA for pull requests."),
      postMergeVerification: z.boolean().default(true).describe("Run health checks after merges or deployments."),
    })
    .prefault({})
    .describe("Master switches for each stage of the workflow."),

  triage: z
    .object({
      onlyWithLabels: z
        .array(z.string())
        .default([])
        .describe("Only triage issues carrying one of these labels; an empty list means all issues."),
      applyLabels: z.boolean().default(true).describe("Apply type:* and severity:* labels."),
    })
    .prefault({})
    .describe("Issue triage behavior."),

  assignment: z
    .object({
      suggestOnly: z.boolean().default(true).describe("Post a recommendation only; never assign automatically."),
      maxSuggestions: z.number().int().min(1).max(10).default(3).describe("Maximum contributor suggestions, from 1 to 10."),
      exclude: z
        .array(z.string())
        .default([])
        .describe("Logins that should never be suggested, such as bots or emeritus maintainers."),
    })
    .prefault({})
    .describe("Contributor suggestion behavior."),

  review: z
    .object({
      ignore: z
        .array(z.string())
        .default(["**/*.lock", "**/package-lock.json", "**/pnpm-lock.yaml", "**/dist/**", "**/*.min.*"])
        .describe("Globs for files to skip when sending a diff for review."),
      maxComments: z.number().int().min(0).max(50).default(15).describe("Maximum inline comments per review, from 0 to 50."),
      blockingSeverity: z
        .enum(["critical", "high", "medium", "low", "never"])
        .default("critical")
        .describe('Findings at or above this severity fail the "RepoPilot Review" check.'),
    })
    .prefault({})
    .describe("Pull request review behavior."),

  qa: z
    .object({
      mode: z
        .enum(["auto", "targeted", "full"])
        .default("auto")
        .describe("Choose QA automatically from changes, always run relevant suites, or always run all suites."),
      workflow: z.string().default("repopilot-qa.yml").describe("Workflow file in .github/workflows to dispatch for QA."),
      workflowRef: z
        .string()
        .optional()
        .describe("Branch containing the QA workflow; defaults to the repository's default branch."),
      autoRunForForks: z
        .boolean()
        .default(false)
        .describe("Automatically run QA for fork pull requests, which execute with repository secrets."),
      fullQaFileThreshold: z
        .number()
        .int()
        .min(1)
        .default(40)
        .describe("In auto mode, run full QA when a change touches more than this many files."),
      fullQaCategories: z
        .array(z.string())
        .default(["dependencies", "database", "infrastructure", "config"])
        .describe("Change categories that force full QA in auto mode."),
      categories: CategoryGlobs.default({}).describe("Additional file globs grouped by category, merged over built-in defaults."),
      suites: z
        .record(z.string(), z.array(z.string()))
        .default({})
        .describe("Test suites to run for each category in targeted mode."),
      fullSuites: z
        .array(z.string())
        .default(["unit", "integration", "api", "e2e", "regression"])
        .describe("Test suites that make up a full QA run."),
    })
    .prefault({})
    .describe("Adaptive QA behavior."),

  verification: z
    .object({
      healthChecks: z
        .array(
          z.object({
            name: z.string().describe("Display name for this endpoint."),
            url: z.url().describe("Endpoint URL to probe."),
            expectStatus: z.number().int().default(200).describe("Expected HTTP status code."),
            expectBodyContains: z.string().optional().describe("Optional text that must appear in the response body."),
            timeoutMs: z
              .number()
              .int()
              .min(100)
              .max(60_000)
              .default(10_000)
              .describe("Request timeout in milliseconds, from 100 to 60000."),
          }),
        )
        .default([])
        .describe("Endpoints to probe after a merge or successful deployment."),
      trigger: z
        .enum(["merge", "deployment"])
        .default("deployment")
        .describe("Verify immediately on merge or wait for a successful deployment status."),
      environments: z
        .array(z.string())
        .default(["staging", "production"])
        .describe("Deployment environments that trigger verification."),
      alert: z.array(z.string()).default([]).describe("Logins or teams to mention on a regression alert."),
    })
    .prefault({})
    .describe("Post-merge verification behavior."),
});

export type RepoPilotConfig = z.infer<typeof RepoPilotConfigSchema>;

export const CONFIG_FILE = "repopilot.yml";

export function parseConfig(raw: unknown): RepoPilotConfig {
  return RepoPilotConfigSchema.parse(raw ?? {});
}

export const DEFAULT_CONFIG: RepoPilotConfig = parseConfig({});

interface ConfigContext {
  config<T>(fileName: string, defaultConfig?: T): Promise<T | null>;
  log: { warn(obj: unknown, msg?: string): void };
}

/** Load and validate the repository's config; an invalid file falls back to defaults with a warning. */
export async function loadConfig(context: ConfigContext): Promise<RepoPilotConfig> {
  const raw = await context.config<Record<string, unknown>>(CONFIG_FILE, {});
  const result = RepoPilotConfigSchema.safeParse(raw ?? {});
  if (!result.success) {
    context.log.warn({ issues: result.error.issues }, "Invalid .github/repopilot.yml — using defaults");
    return DEFAULT_CONFIG;
  }
  return result.data;
}

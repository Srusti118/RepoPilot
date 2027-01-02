import { z } from "zod";

/**
 * Per-repository configuration, read from `.github/repopilot.yml` in the
 * repository RepoPilot is installed on. Every field has a default, so an empty
 * (or missing) file gives a working setup.
 */

const CategoryGlobs = z.record(z.string(), z.array(z.string()));

export const RepoPilotConfigSchema = z.object({
  /** Master switches for each stage of the workflow. */
  features: z
    .object({
      triage: z.boolean().default(true),
      developerMode: z.boolean().default(true),
      assignment: z.boolean().default(true),
      prReview: z.boolean().default(true),
      adaptiveQa: z.boolean().default(true),
      postMergeVerification: z.boolean().default(true),
    })
    .prefault({}),

  triage: z
    .object({
      /** Only issues carrying one of these labels are triaged automatically (empty = all issues). */
      onlyWithLabels: z.array(z.string()).default([]),
      /** Apply `type:*` and `severity:*` labels. */
      applyLabels: z.boolean().default(true),
    })
    .prefault({}),

  assignment: z
    .object({
      /** Post a recommendation only; never assign automatically. */
      suggestOnly: z.boolean().default(true),
      maxSuggestions: z.number().int().min(1).max(10).default(3),
      /** Logins that should never be suggested (bots, emeritus maintainers, ...). */
      exclude: z.array(z.string()).default([]),
    })
    .prefault({}),

  review: z
    .object({
      /** Skip files matching these globs when sending the diff for review. */
      ignore: z
        .array(z.string())
        .default(["**/*.lock", "**/package-lock.json", "**/pnpm-lock.yaml", "**/dist/**", "**/*.min.*"]),
      /** Maximum number of inline comments per review. */
      maxComments: z.number().int().min(0).max(50).default(15),
      /** Findings at or above this severity make the "RepoPilot Review" check fail. */
      blockingSeverity: z.enum(["critical", "high", "medium", "low", "never"]).default("critical"),
    })
    .prefault({}),

  qa: z
    .object({
      /**
       * auto     – RepoPilot picks targeted or full QA from the change set.
       * targeted – always run only the suites relevant to the change.
       * full     – always run every suite.
       */
      mode: z.enum(["auto", "targeted", "full"]).default("auto"),
      /** Workflow file (in .github/workflows) that RepoPilot dispatches to run QA. */
      workflow: z.string().default("repopilot-qa.yml"),
      /** Branch that holds the QA workflow definition. Defaults to the repository's default branch. */
      workflowRef: z.string().optional(),
      /** Dispatch QA automatically for pull requests from forks (off by default: fork code would run with repo secrets). */
      autoRunForForks: z.boolean().default(false),
      /** A change set touching more files than this always gets full QA in auto mode. */
      fullQaFileThreshold: z.number().int().min(1).default(40),
      /** Change categories that force full QA in auto mode. */
      fullQaCategories: z.array(z.string()).default(["dependencies", "database", "infrastructure", "config"]),
      /** Globs that place a changed file into a category. Merged over the built-in defaults. */
      categories: CategoryGlobs.default({}),
      /** Test suites to run for each category in targeted mode. */
      suites: z.record(z.string(), z.array(z.string())).default({}),
      /** Suites that make up a full QA run. */
      fullSuites: z.array(z.string()).default(["unit", "integration", "api", "e2e", "regression"]),
    })
    .prefault({}),

  verification: z
    .object({
      /** Extra attempts for a failing health check, after its initial probe. */
      retries: z.number().int().min(0).max(5).default(2),
      retryDelayMs: z.number().int().min(0).max(30_000).default(5_000),
      /** Endpoints probed after a merge (or a successful deployment). */
      healthChecks: z
        .array(
          z.object({
            name: z.string(),
            url: z.url(),
            expectStatus: z.number().int().default(200),
            expectBodyContains: z.string().optional(),
            timeoutMs: z.number().int().min(100).max(60_000).default(10_000),
          }),
        )
        .default([]),
      /**
       * merge      – verify as soon as the PR is merged.
       * deployment – wait for a successful `deployment_status` for one of `environments`.
       */
      trigger: z.enum(["merge", "deployment"]).default("deployment"),
      environments: z.array(z.string()).default(["staging", "production"]),
      /** Logins or teams (@org/team) mentioned on a regression alert. */
      alert: z.array(z.string()).default([]),
    })
    .prefault({}),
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

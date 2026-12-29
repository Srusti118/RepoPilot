import type { RepoPilotConfig } from "../config.js";
import { UNCATEGORIZED, type Classification } from "./classify.js";

export type QaMode = "skip" | "targeted" | "full";

export interface QaPlan {
  mode: QaMode;
  suites: string[];
  /** Human-readable reasons, shown in the check run and PR comment. */
  reasons: string[];
}

/** Suites that cover each built-in category in targeted mode. Overridable per category via `qa.suites`. */
export const DEFAULT_SUITES: Record<string, string[]> = {
  ui: ["unit", "e2e"],
  api: ["unit", "api", "integration"],
  core: ["unit", "integration"],
  tests: ["unit"],
  database: ["integration", "regression"],
  dependencies: ["unit", "integration", "api", "e2e", "regression"],
  infrastructure: ["integration", "e2e"],
  config: ["unit", "integration"],
  docs: [],
};

export interface PlanInput {
  classification: Classification;
  config: RepoPilotConfig["qa"];
  /** Labels on the PR. `qa:full`, `qa:targeted` and `qa:skip` override the computed mode. */
  labels?: string[];
  /** Explicit mode from a `/repopilot qa <mode>` command; wins over everything. */
  requestedMode?: Exclude<QaMode, "skip"> | undefined;
  /** Risk level reported by the AI review, if it has run. High risk upgrades targeted QA to full. */
  reviewRisk?: "low" | "medium" | "high" | undefined;
}

const LABEL_MODES: Record<string, QaMode> = { "qa:full": "full", "qa:targeted": "targeted", "qa:skip": "skip" };

export function planQa(input: PlanInput): QaPlan {
  const { classification, config } = input;
  const fullSuites = unique(config.fullSuites);
  const full = (reasons: string[]): QaPlan => ({ mode: "full", suites: fullSuites, reasons });

  if (input.requestedMode === "full") return full(["Full QA requested by a maintainer command."]);

  const labelMode = (input.labels ?? []).map((label) => LABEL_MODES[label]).find(Boolean);
  if (!input.requestedMode && labelMode === "full") return full(["`qa:full` label is set."]);
  if (!input.requestedMode && labelMode === "skip") {
    return { mode: "skip", suites: [], reasons: ["`qa:skip` label is set."] };
  }

  const forcedTargeted = input.requestedMode === "targeted" || labelMode === "targeted";

  if (!forcedTargeted) {
    if (config.mode === "full") return full(["Repository is configured for full QA on every PR."]);

    if (config.mode === "auto") {
      const forcing = classification.categories.filter((c) => config.fullQaCategories.includes(c));
      if (forcing.length > 0) {
        return full([`Change touches ${forcing.map((c) => `\`${c}\``).join(", ")} — these always get full QA.`]);
      }
      if (classification.totalFiles > config.fullQaFileThreshold) {
        return full([
          `${classification.totalFiles} files changed (threshold ${config.fullQaFileThreshold}) — broad change, running full QA.`,
        ]);
      }
      if (input.reviewRisk === "high") return full(["AI review rated this change high-risk."]);
    }
  }

  const codeCategories = classification.categories.filter((c) => c !== "docs");
  if (codeCategories.length === 0) {
    return { mode: "skip", suites: [], reasons: ["Documentation-only change — no QA needed."] };
  }

  const suites = inCanonicalOrder(
    unique(codeCategories.flatMap((category) => config.suites[category] ?? DEFAULT_SUITES[category] ?? DEFAULT_SUITES[UNCATEGORIZED]!)),
    fullSuites,
  );
  const reasons = [
    forcedTargeted ? "Targeted QA requested." : "Change is scoped — running only the relevant suites.",
    ...codeCategories.map((c) => {
      const files = classification.byCategory[c] ?? [];
      return `\`${c}\`: ${files.length} file${files.length === 1 ? "" : "s"}`;
    }),
  ];
  return { mode: "targeted", suites, reasons };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** Order suites as they appear in `fullSuites` (cheap → expensive by convention); unknown suites go last. */
function inCanonicalOrder(suites: string[], canonical: string[]): string[] {
  const rank = (s: string) => (canonical.includes(s) ? canonical.indexOf(s) : canonical.length);
  return [...suites].sort((a, b) => rank(a) - rank(b));
}

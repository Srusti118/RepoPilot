import { createHash } from "node:crypto";
import { z } from "zod";
import { ensureLabels, labelSpec } from "../github/comments.js";
import type { Octokit, RepoRef } from "../github/types.js";
import { addRepeat, recall, remember, serialize } from "./repeats.js";

/**
 * Entry points of the workflow that don't start on GitHub: feedback from end
 * users, and errors caught by the running application. Both become issues,
 * which then flow through triage and Developer Mode like any other.
 */

export const FeedbackSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(1).max(20_000),
  /** Page or screen the user was on. */
  url: z.string().max(2000).optional(),
  appVersion: z.string().max(100).optional(),
  environment: z.string().max(200).optional(),
  /** Free-form extra context (browser, plan, feature flags…). Never put personal data here: issues are public. */
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

export const ErrorReportSchema = z.object({
  name: z.string().max(200).default("Error"),
  message: z.string().max(5000),
  stack: z.string().max(20_000).optional(),
  url: z.string().max(2000).optional(),
  release: z.string().max(100).optional(),
  environment: z.string().max(100).optional(),
  /** Occurrences the client batched into this report. */
  count: z.number().int().min(1).max(1_000_000).default(1),
});

export type Feedback = z.infer<typeof FeedbackSchema>;
export type ErrorReport = z.infer<typeof ErrorReportSchema>;

export const FEEDBACK_LABEL = "user-feedback";
export const AUTOMATED_LABEL = "automated-report";

export async function createFeedbackIssue(octokit: Octokit, repo: RepoRef, feedback: Feedback): Promise<{ number: number; url: string }> {
  const details = [
    feedback.url && `| Page | ${cell(feedback.url)} |`,
    feedback.appVersion && `| Version | ${cell(feedback.appVersion)} |`,
    feedback.environment && `| Environment | ${cell(feedback.environment)} |`,
    ...Object.entries(feedback.metadata ?? {}).map(([k, v]) => `| ${cell(k)} | ${cell(String(v))} |`),
  ].filter(Boolean);

  const body = [
    "_Submitted through the in-app feedback form._",
    "### Description",
    feedback.description,
    details.length ? `### Context\n| | |\n|---|---|\n${details.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  await ensureLabels(octokit, repo, [{ ...labelSpec(FEEDBACK_LABEL), color: "1d76db" }]);
  const { data } = await octokit.rest.issues.create({ ...repo, title: feedback.title, body, labels: [FEEDBACK_LABEL] });
  return { number: data.number, url: data.html_url };
}

/**
 * Group identical errors under one issue. The fingerprint ignores the parts of
 * a message that vary between occurrences (ids, numbers, quoted values) and
 * keys on the first stack frame inside application code.
 */
export function fingerprint(report: Pick<ErrorReport, "name" | "message" | "stack">): string {
  const message = report.message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/0x[0-9a-f]+/gi, "<hex>")
    .replace(/\d+/g, "<n>")
    .replace(/(["'`]).*?\1/g, "<str>");
  const frame =
    (report.stack ?? "")
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.startsWith("at ") && !l.includes("node_modules") && !l.includes("node:"))
      ?.replace(/:\d+:\d+\)?$/, "") ?? "";
  return createHash("sha256").update(`${report.name}|${message}|${frame}`).digest("hex").slice(0, 16);
}

export async function recordErrorReport(
  octokit: Octokit,
  repo: RepoRef,
  report: ErrorReport,
): Promise<{ number: number; url: string; created: boolean }> {
  const fp = fingerprint(report);
  const key = `${repo.owner}/${repo.repo}#${fp}`.toLowerCase();
  // One report of an error at a time, or a burst would open an issue each.
  return serialize(key, async () => {
    const marker = `repopilot-fingerprint:${fp}`;
    let existing = recall(key);
    if (!existing) {
      const { data: search } = await octokit.rest.search.issuesAndPullRequests({
        q: `repo:${repo.owner}/${repo.repo} is:issue is:open in:body "${marker}"`,
        per_page: 1,
      });
      const found = search.items[0];
      if (found) {
        existing = { number: found.number, url: found.html_url };
        remember(key, existing);
      }
    }

    if (existing) {
      addRepeat(key, { octokit, repo, issueNumber: existing.number, marker: `<!-- repopilot-occurrences:${fp} -->` }, report);
      return { number: existing.number, url: existing.url, created: false };
    }

    const occurrence = [
      `**${report.count}** occurrence${report.count === 1 ? "" : "s"}`,
      report.release && `release \`${report.release}\``,
      report.environment && `env \`${report.environment}\``,
      report.url && `at ${report.url}`,
    ]
      .filter(Boolean)
      .join(" · ");

    const body = [
      "_Reported automatically by the application's error handler._",
      `### Error\n\`\`\`\n${report.name}: ${report.message}\n\`\`\``,
      report.stack ? `### Stack trace\n\`\`\`\n${report.stack}\n\`\`\`` : "",
      `### First seen\n${occurrence}`,
      `<!-- ${marker} -->\n<!-- repopilot-first-count:${report.count} -->`,
    ]
      .filter(Boolean)
      .join("\n\n");

    await ensureLabels(octokit, repo, [{ ...labelSpec(AUTOMATED_LABEL), color: "5319e7" }, labelSpec("type:bug")]);
    const title = `${report.name}: ${report.message}`.slice(0, 180);
    const { data } = await octokit.rest.issues.create({ ...repo, title, body, labels: [AUTOMATED_LABEL, "type:bug"] });
    remember(key, { number: data.number, url: data.html_url });
    return { number: data.number, url: data.html_url, created: true };
  });
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

import { createHash } from "node:crypto";
import { z } from "zod";
import { ensureLabels, labelSpec } from "../github/comments.js";
import type { Octokit, RepoRef } from "../github/types.js";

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
 * keys on the first stack frame inside application code, whichever browser or
 * release it came from.
 */
export function fingerprint(report: Pick<ErrorReport, "name" | "message" | "stack">): string {
  const message = report.message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/0x[0-9a-f]+/gi, "<hex>")
    .replace(/\d+/g, "<n>")
    .replace(/(["'`]).*?\1/g, "<str>");
  const frame = firstAppFrame(report.stack ?? "");
  return createHash("sha256").update(`${report.name}|${message}|${frame}`).digest("hex").slice(0, 16);
}

interface StackFrame {
  fn: string;
  /** Where the code is, without the trailing `:line:column`. */
  location: string;
}

const POSITION = /:\d+:\d+$/;
const URL_ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i;

/**
 * The first frame in application code as `function@file`, or "" if there is
 * none. Line numbers are left out because they move with unrelated edits.
 */
function firstAppFrame(stack: string): string {
  const lines = stack.split("\n").map((l) => l.trim());
  // V8 repeats the error message above the frames. Reading only "at" lines when
  // there are any keeps text in the message from passing for a Gecko frame.
  const v8 = lines.filter((l) => l.startsWith("at "));
  const [candidates, parse] = v8.length ? [v8, parseV8Frame] : [lines, parseGeckoFrame];
  for (const line of candidates) {
    if (line.includes("node_modules")) continue;
    const frame = parse(line);
    if (frame && !frame.location.startsWith("node:")) return `${frame.fn}@${normaliseFile(frame.location)}`;
  }
  return "";
}

/** Chrome, Edge and Node.js: `at fn (file:1:2)`, or `at file:1:2` for anonymous functions. */
function parseV8Frame(line: string): StackFrame | undefined {
  const call = line.slice("at ".length).replace(/^async /, "");
  const open = call.indexOf(" (");
  if (open === -1 || !call.endsWith(")")) {
    return POSITION.test(call) ? { fn: "", location: call.replace(POSITION, "") } : undefined;
  }
  let location = call.slice(open + 2, -1);
  // Built-ins such as `JSON.parse (<anonymous>)` and `Promise.all (index 0)` have no file.
  if (/^(?:<anonymous>|native|index \d+)$/.test(location)) return undefined;
  // Eval'd code names the real file in the inner brackets: `eval at fn (file:1:2), <anonymous>:3:4`.
  if (location.startsWith("eval at ")) location = /\(([^()]*)\)/.exec(location)?.[1] ?? location;
  return { fn: call.slice(0, open), location: location.replace(POSITION, "") };
}

/** Firefox and Safari: `fn@file:1:2`, `@file:1:2`, or only `file:1:2`. Built-ins (`map@[native code]`) have no position. */
function parseGeckoFrame(line: string): StackFrame | undefined {
  if (!POSITION.test(line)) return undefined;
  // Firefox appends ` line 3 > eval` to the file for eval'd code.
  const frame = line.replace(POSITION, "").replace(/ line \d+ > .*$/, "");
  if (URL_ORIGIN.test(frame)) return { fn: "", location: frame };
  const at = frame.indexOf("@");
  if (at === -1) return undefined;
  // Firefox marks async callers as `async*fn` or `setTimeout handler*fn`.
  return { fn: frame.slice(0, at).replace(/^.*\*/, ""), location: frame.slice(at + 1) };
}

/**
 * Keep the parts of a file's address that survive a deployment: drop the
 * origin, the query string and content hashes. A hash must contain a digit, so
 * that names like `checkout` and `facade` are kept.
 */
function normaliseFile(location: string): string {
  return (
    location
      .replace(URL_ORIGIN, "")
      .replace(/[?#].*$/, "")
      // Vite, Rollup and esbuild: exactly 8 characters in mixed or upper case, before the extension.
      .replace(/([.-])(?=[\w-]{0,7}\d)(?=[\w-]{0,7}[A-Z])[\w-]{8}(?=\.)/g, "$1<hash>")
      // webpack, Next.js and Parcel: hexadecimal, in the file name or a folder.
      .replace(/(^|[/._-])(?=[a-f]*\d)[0-9a-f]{6,}(?=[/._-]|$)/gi, "$1<hash>")
  );
}

export async function recordErrorReport(
  octokit: Octokit,
  repo: RepoRef,
  report: ErrorReport,
): Promise<{ number: number; url: string; created: boolean }> {
  const fp = fingerprint(report);
  const marker = `repopilot-fingerprint:${fp}`;
  const { data: search } = await octokit.rest.search.issuesAndPullRequests({
    q: `repo:${repo.owner}/${repo.repo} is:issue is:open in:body "${marker}"`,
    per_page: 1,
  });
  const existing = search.items[0];

  const occurrence = [
    `**${report.count}** occurrence${report.count === 1 ? "" : "s"}`,
    report.release && `release \`${report.release}\``,
    report.environment && `env \`${report.environment}\``,
    report.url && `at ${report.url}`,
  ]
    .filter(Boolean)
    .join(" · ");

  if (existing) {
    await octokit.rest.issues.createComment({ ...repo, issue_number: existing.number, body: `🔁 Seen again: ${occurrence}` });
    return { number: existing.number, url: existing.html_url, created: false };
  }

  const body = [
    "_Reported automatically by the application's error handler._",
    `### Error\n\`\`\`\n${report.name}: ${report.message}\n\`\`\``,
    report.stack ? `### Stack trace\n\`\`\`\n${report.stack}\n\`\`\`` : "",
    `### First seen\n${occurrence}`,
    `<!-- ${marker} -->`,
  ]
    .filter(Boolean)
    .join("\n\n");

  await ensureLabels(octokit, repo, [{ ...labelSpec(AUTOMATED_LABEL), color: "5319e7" }, labelSpec("type:bug")]);
  const title = `${report.name}: ${report.message}`.slice(0, 180);
  const { data } = await octokit.rest.issues.create({ ...repo, title, body, labels: [AUTOMATED_LABEL, "type:bug"] });
  return { number: data.number, url: data.html_url, created: true };
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

import type { Octokit, RepoRef } from "../github/types.js";

/**
 * Keeps bursts of one error down to one issue and one comment.
 *
 * GitHub's search takes a while to see a new issue, and reports arrive faster
 * than that. So reports of one error are handled one after another, recently
 * seen issues are remembered for a few minutes, and repeats are collected and
 * written into a single comment. The total lives in that comment, so a restart
 * needs nothing but GitHub.
 */

export interface Occurrence {
  count: number;
  release?: string;
  environment?: string;
}

interface Pending {
  octokit: Octokit;
  repo: RepoRef;
  issueNumber: number;
  marker: string;
  count: number;
  releases: Set<string>;
  environments: Set<string>;
  lastSeen: Date;
}

export const FLUSH_MS = 30_000;
export const REMEMBER_MS = 10 * 60_000;
export const MAX_ENTRIES = 1000;
const MAX_LISTED = 10;

const queues = new Map<string, Promise<unknown>>();
const issues = new Map<string, { number: number; url: string; expires: number }>();
const pending = new Map<string, Pending>();
const timers = new Map<string, NodeJS.Timeout>();

/** Run `task` after everything already queued for `key`. A failed task doesn't block the next one. */
export function serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(task, task);
  const settled = run.catch(() => {}).then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  queues.set(key, settled);
  return run;
}

export function recall(key: string): { number: number; url: string } | undefined {
  const hit = issues.get(key);
  if (hit && hit.expires <= Date.now()) {
    issues.delete(key);
    return undefined;
  }
  return hit;
}

export function remember(key: string, issue: { number: number; url: string }): void {
  issues.delete(key);
  issues.set(key, { ...issue, expires: Date.now() + REMEMBER_MS });
  // A Map iterates in insertion order, so the first key is the oldest.
  if (issues.size > MAX_ENTRIES) issues.delete(issues.keys().next().value!);
}

export function addRepeat(
  key: string,
  target: { octokit: Octokit; repo: RepoRef; issueNumber: number; marker: string },
  occurrence: Occurrence,
): void {
  const entry = pending.get(key) ?? { ...target, count: 0, releases: new Set<string>(), environments: new Set<string>(), lastSeen: new Date() };
  entry.octokit = target.octokit;
  entry.issueNumber = target.issueNumber;
  entry.count += occurrence.count;
  entry.lastSeen = new Date();
  addBounded(entry.releases, occurrence.release);
  addBounded(entry.environments, occurrence.environment);
  pending.set(key, entry);
  schedule(key);
  // Never hold more than MAX_ENTRIES counts: write the oldest one now.
  if (pending.size > MAX_ENTRIES) void flush(pending.keys().next().value!).catch(() => {});
}

/** Write the collected repeats of one error. On failure they are kept and tried again. */
export function flush(key: string): Promise<void> {
  return serialize(key, async () => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    try {
      await write(key, entry);
    } catch (error) {
      pending.set(key, entry);
      schedule(key);
      throw error;
    }
  });
}

/** Write everything still waiting, for shutdown. */
export async function flushAll(): Promise<void> {
  await Promise.allSettled([...pending.keys()].map(flush));
}

export function resetRepeats(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  for (const map of [queues, issues, pending, timers]) map.clear();
}

function schedule(key: string): void {
  if (timers.has(key)) return;
  const timer = setTimeout(() => {
    timers.delete(key);
    flush(key).catch((error) => console.error("Could not record repeated errors; will retry", error));
  }, FLUSH_MS);
  timer.unref?.();
  timers.set(key, timer);
}

function addBounded(set: Set<string>, value: string | undefined): void {
  if (value && set.size < MAX_LISTED) set.add(value);
}

async function write(key: string, entry: Pending): Promise<void> {
  const { octokit, repo, issueNumber, marker } = entry;
  const { data: issue } = await octokit.rest.issues.get({ ...repo, issue_number: issueNumber });
  // Closed in the meantime: record these repeats, but let the next report look again.
  if (issue.state === "closed") issues.delete(key);

  const comments = await octokit.paginate(octokit.rest.issues.listComments, { ...repo, issue_number: issueNumber, per_page: 100 });
  const previous = comments.find((c) => c.user?.type === "Bot" && c.body?.includes(marker));

  const stored = previous?.body?.match(/<!-- repopilot-total:(\d+) -->/)?.[1];
  const first = issue.body?.match(/<!-- repopilot-first-count:(\d+) -->/)?.[1];
  const total = Number(stored ?? first ?? 0) + entry.count;

  const body = [
    `🔁 Seen again. **${total}** occurrence${total === 1 ? "" : "s"} in total.`,
    `Last seen ${entry.lastSeen.toISOString()}`,
    entry.releases.size ? `Latest releases: ${[...entry.releases].map((r) => `\`${r}\``).join(", ")}` : "",
    entry.environments.size ? `Latest environments: ${[...entry.environments].map((e) => `\`${e}\``).join(", ")}` : "",
    `${marker}\n<!-- repopilot-total:${total} -->`,
  ]
    .filter(Boolean)
    .join("\n\n");

  if (previous) await octokit.rest.issues.updateComment({ ...repo, comment_id: previous.id, body });
  else await octokit.rest.issues.createComment({ ...repo, issue_number: issueNumber, body });
}

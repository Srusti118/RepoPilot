import picomatch from "picomatch";
import type { Octokit, RepoRef } from "../github/types.js";

export interface CodeownersRule {
  pattern: string;
  owners: string[];
  match: (path: string) => boolean;
}

/** Parse a CODEOWNERS file. Later rules take precedence, as on GitHub. */
export function parseCodeowners(text: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    if (!pattern || owners.length === 0) continue;
    rules.push({ pattern, owners, match: picomatch(codeownersGlobs(pattern), { dot: true }) });
  }
  return rules;
}

function codeownersGlobs(pattern: string): string[] {
  let p = pattern;
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  // A pattern with no slash (other than a trailing one) matches at any depth.
  if (!anchored && !p.includes("/")) p = `**/${p}`;
  if (p === "*" || p === "**/*") return ["**"];
  return dirOnly ? [`${p}/**`] : [p, `${p}/**`];
}

export function ownersFor(path: string, rules: CodeownersRule[]): string[] {
  for (let i = rules.length - 1; i >= 0; i--) {
    if (rules[i]!.match(path)) return rules[i]!.owners;
  }
  return [];
}

export interface CommitRecord {
  login: string;
  date: string;
  isBot?: boolean;
}

export interface ContributorSuggestion {
  login: string;
  score: number;
  reasons: string[];
}

export interface ScoreInput {
  /** path → commits touching it, newest first. */
  commitsByFile: Record<string, CommitRecord[]>;
  codeowners: CodeownersRule[];
  exclude?: string[];
  now?: Date;
  limit?: number;
}

const HALF_LIFE_DAYS = 120;
const CODEOWNER_BONUS = 3;

/**
 * Rank people by recent work on the affected files, plus CODEOWNERS. A commit
 * counts 1 when fresh and halves every HALF_LIFE_DAYS, so someone who touched
 * the file last month outranks someone who wrote it three years ago.
 */
export function scoreContributors(input: ScoreInput): ContributorSuggestion[] {
  const now = (input.now ?? new Date()).getTime();
  const exclude = new Set((input.exclude ?? []).map((l) => l.toLowerCase()));
  const tally = new Map<string, { score: number; commits: number; files: Set<string>; owns: Set<string> }>();
  const entry = (login: string) => {
    let e = tally.get(login);
    if (!e) tally.set(login, (e = { score: 0, commits: 0, files: new Set(), owns: new Set() }));
    return e;
  };
  const eligible = (login: string) => !exclude.has(login.toLowerCase()) && !login.endsWith("[bot]");

  for (const [path, commits] of Object.entries(input.commitsByFile)) {
    for (const commit of commits) {
      if (commit.isBot || !eligible(commit.login)) continue;
      const ageDays = Math.max(0, (now - new Date(commit.date).getTime()) / 86_400_000);
      const e = entry(commit.login);
      e.score += Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
      e.commits += 1;
      e.files.add(path);
    }
    for (const owner of ownersFor(path, input.codeowners)) {
      // Team owners (@org/team) can't be assigned to an issue; only individuals count.
      if (!owner.startsWith("@") || owner.includes("/")) continue;
      const login = owner.slice(1);
      if (!eligible(login)) continue;
      const e = entry(login);
      if (!e.owns.has(path)) e.score += CODEOWNER_BONUS;
      e.owns.add(path);
    }
  }

  return [...tally.entries()]
    .map(([login, e]) => {
      const reasons: string[] = [];
      if (e.owns.size) reasons.push(`CODEOWNER of ${listPaths(e.owns)}`);
      if (e.commits) reasons.push(`${e.commits} commit${e.commits === 1 ? "" : "s"} to ${listPaths(e.files)}`);
      return { login, score: Math.round(e.score * 100) / 100, reasons };
    })
    .sort((a, b) => b.score - a.score || a.login.localeCompare(b.login))
    .slice(0, input.limit ?? 3);
}

function listPaths(paths: Set<string>): string {
  const list = [...paths].map((p) => `\`${p}\``);
  return list.length <= 2 ? list.join(" and ") : `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`;
}

const CODEOWNERS_LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

export async function loadCodeowners(octokit: Octokit, repo: RepoRef): Promise<CodeownersRule[]> {
  for (const path of CODEOWNERS_LOCATIONS) {
    try {
      const { data } = await octokit.rest.repos.getContent({ ...repo, path });
      if (!Array.isArray(data) && data.type === "file" && "content" in data) {
        return parseCodeowners(Buffer.from(data.content, "base64").toString("utf8"));
      }
    } catch {
      // Not at this location; try the next.
    }
  }
  return [];
}

export async function recommendContributors(
  octokit: Octokit,
  repo: RepoRef,
  paths: string[],
  options: { exclude: string[]; limit: number; onError?: (path: string, err: unknown) => void },
): Promise<ContributorSuggestion[]> {
  const commitsByFile: Record<string, CommitRecord[]> = {};
  await Promise.all(
    paths.slice(0, 6).map(async (path) => {
      // Keeps the file in play for CODEOWNERS even if its history can't be read.
      commitsByFile[path] = [];
      try {
        const { data } = await octokit.rest.repos.listCommits({ ...repo, path, per_page: 30 });
        commitsByFile[path] = data
          .filter((c) => c.author?.login)
          .map((c) => ({
            login: c.author!.login,
            date: c.commit.author?.date ?? c.commit.committer?.date ?? new Date(0).toISOString(),
            isBot: c.author!.type === "Bot",
          }));
      } catch (err) {
        options.onError?.(path, err);
      }
    }),
  );
  const codeowners = await loadCodeowners(octokit, repo);
  return scoreContributors({ commitsByFile, codeowners, exclude: options.exclude, limit: options.limit });
}

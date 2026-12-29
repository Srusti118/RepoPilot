import type { Octokit, RepoRef } from "./types.js";

const IGNORED_PATH = /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.git|\.next|\.nuxt|target|__pycache__|\.venv|venv)\//;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|go|rb|rs|java|kt|kts|scala|cs|php|swift|c|cc|cpp|h|hpp|vue|svelte|astro|css|scss|sql|graphql|proto|ya?ml|toml|json|sh)$/i;
const LOCKFILE = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|go\.sum|Gemfile\.lock)$/;

export interface SourceFile {
  path: string;
  content: string;
}

/** All source-like file paths on a ref, skipping vendored/build directories and lockfiles. */
export async function listSourceFiles(octokit: Octokit, repo: RepoRef, ref: string): Promise<string[]> {
  const { data } = await octokit.rest.git.getTree({ ...repo, tree_sha: ref, recursive: "1" });
  return data.tree
    .filter((entry) => entry.type === "blob" && entry.path && (entry.size ?? 0) < 500_000)
    .map((entry) => entry.path!)
    .filter((path) => !IGNORED_PATH.test(`/${path}`) && SOURCE_EXT.test(path) && !LOCKFILE.test(path));
}

/**
 * Score paths by how strongly they relate to the issue text. Pure, so it can be
 * tested without GitHub. Signals, strongest first: the path is quoted in the
 * issue, the file name matches a keyword, a directory segment matches a word.
 */
export function rankPaths(paths: string[], text: string, keywords: string[], limit = 8): string[] {
  const lowerText = text.toLowerCase();
  const words = new Set(
    [...keywords, ...(lowerText.match(/[a-z][a-z0-9_-]{2,}/g) ?? [])]
      .map((w) => w.toLowerCase())
      .filter((w) => !STOPWORDS.has(w)),
  );
  const keywordSet = new Set(keywords.map((k) => k.toLowerCase()));

  const scored = paths.map((path) => {
    const lower = path.toLowerCase();
    const segments = path.split("/");
    const file = segments.at(-1)!.toLowerCase();
    const stem = file.replace(/\.[^.]+$/, "");
    let score = 0;
    if (lowerText.includes(lower)) score += 50;
    else if (lowerText.includes(file)) score += 25;
    if (keywordSet.has(stem) || keywordSet.has(file)) score += 15;
    for (const part of nameParts(segments.at(-1)!.replace(/\.[^.]+$/, ""))) if (part.length > 2 && words.has(part)) score += 6;
    for (const dir of segments.slice(0, -1)) if (words.has(dir.toLowerCase()) || nameParts(dir).some((p) => p.length > 2 && words.has(p))) score += 2;
    if (/(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\./.test(lower)) score -= 3;
    return { path, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
    .slice(0, limit)
    .map((s) => s.path);
}

/**
 * Distinct lowercase words in a file or directory name, plus each unsplit part, because an issue may use either:
 * `CartSummary` → cartsummary, cart, summary; `parseHTTPResponse` → parsehttpresponse, parse, http, response.
 */
function nameParts(name: string): string[] {
  const parts = name.split(/[._-]/);
  const words = parts.flatMap((part) => part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").split(" "));
  return [...new Set([...parts, ...words].map((part) => part.toLowerCase()))];
}

/** Fetch file contents, stopping once `budgetChars` is reached. */
export async function fetchFiles(
  octokit: Octokit,
  repo: RepoRef,
  ref: string,
  paths: string[],
  budgetChars = 80_000,
): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  let used = 0;
  for (const path of paths) {
    if (used >= budgetChars) break;
    try {
      const { data } = await octokit.rest.repos.getContent({ ...repo, path, ref });
      if (Array.isArray(data) || data.type !== "file" || !("content" in data)) continue;
      const content = Buffer.from(data.content, "base64").toString("utf8");
      const room = budgetChars - used;
      const kept = content.length > room ? `${content.slice(0, room)}\n… [file truncated at ${room} characters] …` : content;
      files.push({ path, content: kept });
      used += kept.length;
    } catch {
      // A file that vanished or can't be read just drops out of the context.
    }
  }
  return files;
}

const STOPWORDS = new Set(
  "the and for with this that from when then have has not but are was were you your our can cant does doesnt into after before while what which where there their they them will would should could also just like only some more most very been being about over under page issue error bug steps expected actual behavior behaviour version using use used work works working".split(
    " ",
  ),
);

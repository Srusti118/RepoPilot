import type { Octokit, RepoRef } from "./types.js";

/** Create a comment, or update RepoPilot's earlier comment carrying the same marker. */
export async function upsertComment(
  octokit: Octokit,
  repo: RepoRef,
  issueNumber: number,
  marker: string,
  body: string,
): Promise<void> {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, { ...repo, issue_number: issueNumber, per_page: 100 });
  const existing = comments.find((c) => c.user?.type === "Bot" && c.body?.includes(marker));
  if (existing) {
    await octokit.rest.issues.updateComment({ ...repo, comment_id: existing.id, body });
  } else {
    await octokit.rest.issues.createComment({ ...repo, issue_number: issueNumber, body });
  }
}

/** Create labels on first use so `addLabels` doesn't invent them with random colours. */
export async function ensureLabels(octokit: Octokit, repo: RepoRef, labels: Array<{ name: string; color: string; description: string }>) {
  for (const label of labels) {
    try {
      await octokit.rest.issues.getLabel({ ...repo, name: label.name });
    } catch {
      try {
        await octokit.rest.issues.createLabel({ ...repo, ...label });
      } catch {
        // Created concurrently by another event; fine.
      }
    }
  }
}

export const LABEL_COLORS: Record<string, string> = {
  "severity:critical": "b60205",
  "severity:high": "d93f0b",
  "severity:medium": "fbca04",
  "severity:low": "c2e0c6",
  "type:bug": "d73a4a",
  "type:feature": "a2eeef",
  "type:question": "d876e3",
  "type:docs": "0075ca",
  "type:chore": "ededed",
  "repopilot:verified": "0e8a16",
  "repopilot:regression": "b60205",
  "good first issue": "7057ff",
};

export function labelSpec(name: string) {
  return { name, color: LABEL_COLORS[name] ?? "ededed", description: "Managed by RepoPilot" };
}

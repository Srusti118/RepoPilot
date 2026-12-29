export interface AddedLine {
  line: number;
  text: string;
}

export interface ParsedPatch {
  /** Lines on the new side of the diff that GitHub accepts review comments on (added + context). */
  commentable: Set<number>;
  added: AddedLine[];
}

/** Parse a unified-diff patch, as returned in `pulls.listFiles`, into new-side line numbers. */
export function parsePatch(patch: string | undefined): ParsedPatch {
  const commentable = new Set<number>();
  const added: AddedLine[] = [];
  if (!patch) return { commentable, added };

  let newLine = 0;
  for (const raw of patch.split("\n")) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (newLine === 0 || raw.startsWith("\\")) continue; // before first hunk, or "\ No newline at end of file"
    if (raw.startsWith("+")) {
      commentable.add(newLine);
      added.push({ line: newLine, text: raw.slice(1) });
      newLine++;
    } else if (raw.startsWith("-")) {
      // Removed line: exists only on the old side.
    } else {
      commentable.add(newLine);
      newLine++;
    }
  }
  return { commentable, added };
}

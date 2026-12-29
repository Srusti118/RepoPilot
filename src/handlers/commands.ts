export type Command =
  | { name: "help" }
  | { name: "analyze" }
  | { name: "assign"; login: string }
  | { name: "review" }
  | { name: "qa"; mode?: "targeted" | "full" }
  | { name: "verify" };

export interface CommandSpec {
  usage: string;
  description: string;
  /** Needs write access to the repository. */
  privileged: boolean;
  /** The issue/PR author may run it even without write access. */
  authorAllowed?: boolean;
  scope: "issue" | "pr" | "any";
}

export const COMMANDS: Record<Command["name"], CommandSpec> = {
  help: { usage: "/repopilot help", description: "Show this list.", privileged: false, scope: "any" },
  analyze: {
    usage: "/repopilot analyze",
    description: "Re-run triage and Developer Mode on this issue (e.g. after editing it).",
    privileged: true,
    authorAllowed: true,
    scope: "issue",
  },
  assign: { usage: "/repopilot assign @user", description: "Assign the issue to a contributor.", privileged: true, scope: "issue" },
  review: { usage: "/repopilot review", description: "Re-run the AI code review on this PR.", privileged: true, scope: "pr" },
  qa: {
    usage: "/repopilot qa [full|targeted]",
    description: "Run Adaptive QA (also approves QA for fork PRs).",
    privileged: true,
    scope: "pr",
  },
  verify: { usage: "/repopilot verify", description: "Re-run post-merge verification for a merged PR.", privileged: true, scope: "pr" },
};

/** Parse the first `/repopilot …` line of a comment. Returns null when the comment holds no command. */
export function parseCommand(body: string): Command | { name: "unknown"; raw: string } | null {
  const line = body.split(/\r?\n/).find((l) => /^\s*\/repopilot(?=\s|$)/i.test(l));
  if (!line) return null;
  const [, sub = "help", ...args] = line.trim().split(/\s+/);
  switch (sub.toLowerCase()) {
    case "help":
      return { name: "help" };
    case "analyze":
    case "analyse":
    case "triage":
      return { name: "analyze" };
    case "assign": {
      const login = args[0]?.replace(/^@/, "");
      return login && /^[A-Za-z0-9-]{1,39}$/.test(login) ? { name: "assign", login } : { name: "unknown", raw: line.trim() };
    }
    case "review":
      return { name: "review" };
    case "qa": {
      const mode = args[0]?.toLowerCase();
      if (mode === "full" || mode === "targeted") return { name: "qa", mode };
      return mode ? { name: "unknown", raw: line.trim() } : { name: "qa" };
    }
    case "verify":
      return { name: "verify" };
    default:
      return { name: "unknown", raw: line.trim() };
  }
}

export function renderHelp(): string {
  return [
    "### 🤖 RepoPilot commands",
    "| Command | What it does | Who |",
    "|---|---|---|",
    ...Object.values(COMMANDS).map(
      (c) => `| \`${c.usage}\` | ${c.description} | ${c.privileged ? (c.authorAllowed ? "maintainers, author" : "maintainers") : "anyone"} |`,
    ),
  ].join("\n");
}

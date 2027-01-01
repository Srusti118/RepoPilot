import type { Context, Probot } from "probot";
import type { AiProvider } from "./ai/client.js";
import { loadConfig } from "./config.js";
import { COMMANDS, parseCommand, renderHelp } from "./handlers/commands.js";
import { analyzeIssue, assignIfAllowed, type IssueData } from "./handlers/issues.js";
import { listPrFiles, processPullRequest, runAdaptiveQa, runReview, type PrData } from "./handlers/pull-requests.js";
import { handleQaRunCompleted } from "./handlers/qa-results.js";
import { mergedPrsForCommit, verifyDeployment, type MergedPr } from "./handlers/verification.js";

type AnyContext = Context<"issues" | "pull_request" | "issue_comment" | "workflow_run" | "deployment_status">;

function labelNames(labels: Array<{ name?: string } | string | null> | undefined): string[] {
  return (labels ?? []).map((l) => (typeof l === "string" ? l : (l?.name ?? ""))).filter(Boolean);
}

async function baseContext(context: AnyContext, ai: AiProvider) {
  return {
    octokit: context.octokit,
    repo: context.repo(),
    log: context.log,
    ai,
    config: await loadConfig(context),
    defaultBranch: context.payload.repository.default_branch,
  };
}

function toPrData(pr: Context<"pull_request">["payload"]["pull_request"], repoFullName: string): PrData {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    headSha: pr.head.sha,
    labels: labelNames(pr.labels),
    draft: pr.draft ?? false,
    fromFork: pr.head.repo?.full_name !== repoFullName,
  };
}

export function createApp(ai: AiProvider) {
  return (app: Probot) => {
    // ── Smart Issue Intelligence ───────────────────────────────────────────
    app.on(["issues.opened", "issues.reopened"], async (context) => {
      if (context.isBot) return;
      const issue = context.payload.issue;
      const data: IssueData = {
        number: issue.number,
        title: issue.title,
        body: issue.body ?? null,
        labels: labelNames(issue.labels),
        author: issue.user?.login ?? "",
      };
      await analyzeIssue(await baseContext(context, ai), data);
    });

    // ── PR Automation + Adaptive QA ────────────────────────────────────────
    app.on(["pull_request.opened", "pull_request.synchronize", "pull_request.reopened", "pull_request.ready_for_review"], async (context) => {
      // Bot PRs (Dependabot, Renovate) are reviewed and QA'd like any other: dependency bumps need it most.
      const { pull_request: pr, repository } = context.payload;
      await processPullRequest(await baseContext(context, ai), toPrData(pr, repository.full_name));
    });

    // QA label added after the fact → re-plan QA for the current head.
    app.on("pull_request.labeled", async (context) => {
      const label = context.payload.label?.name ?? "";
      if (!/^qa:(full|targeted|skip)$/.test(label)) return;
      const ctx = await baseContext(context, ai);
      const pr = toPrData(context.payload.pull_request, context.payload.repository.full_name);
      if (!ctx.config.features.adaptiveQa || pr.draft) return;
      await runAdaptiveQa(ctx, pr, await listPrFiles(ctx, pr.number));
    });

    // ── Post-merge verification ────────────────────────────────────────────
    app.on("pull_request.closed", async (context) => {
      const { pull_request: pr, repository } = context.payload;
      if (!pr.merged || pr.base.ref !== repository.default_branch) return;
      const ctx = await baseContext(context, ai);
      if (ctx.config.verification.trigger !== "merge") return;
      await verifyDeployment(ctx, [mergedPrFromPayload(pr)], pr.base.ref);
    });

    app.on("deployment_status.created", async (context) => {
      const { deployment_status: status, deployment } = context.payload;
      if (status.state !== "success") return;
      const ctx = await baseContext(context, ai);
      const { verification } = ctx.config;
      if (verification.trigger !== "deployment" || !verification.environments.includes(deployment.environment)) return;
      const prs = await mergedPrsForCommit(ctx.octokit, ctx.repo, deployment.sha);
      await verifyDeployment(ctx, prs, deployment.environment);
    });

    // ── QA run finished ────────────────────────────────────────────────────
    app.on("workflow_run.completed", async (context) => {
      const run = context.payload.workflow_run;
      await handleQaRunCompleted(await baseContext(context, ai), {
        path: run.path,
        event: run.event,
        displayTitle: run.display_title ?? "",
        conclusion: run.conclusion,
        htmlUrl: run.html_url,
      });
    });

    // ── Slash commands ─────────────────────────────────────────────────────
    app.on("issue_comment.created", async (context) => {
      if (context.isBot) return;
      const { comment, issue, repository } = context.payload;
      const command = parseCommand(comment.body);
      if (!command) return;
      const commenter = comment.user?.login ?? "";

      const ctx = await baseContext(context, ai);
      const isPr = Boolean(issue.pull_request);
      const reply = (body: string) => context.octokit.rest.issues.createComment(context.issue({ body }));

      if (command.name === "unknown") {
        await reply(`Unrecognised command \`${command.raw}\`.\n\n${renderHelp()}`);
        return;
      }
      const spec = COMMANDS[command.name];
      if ((spec.scope === "pr" && !isPr) || (spec.scope === "issue" && isPr)) {
        await reply(`\`${spec.usage}\` only works on ${spec.scope === "pr" ? "pull requests" : "issues"}.`);
        return;
      }
      if (spec.privileged) {
        const isAuthor = spec.authorAllowed && commenter !== "" && commenter === issue.user?.login;
        if (!isAuthor && !(await hasWriteAccess(context, commenter))) {
          await reply(`Sorry @${commenter}, \`${spec.usage}\` needs write access to this repository.`);
          return;
        }
      }

      await context.octokit.rest.reactions
        .createForIssueComment(context.repo({ comment_id: comment.id, content: "eyes" }))
        .catch(() => undefined);

      try {
        switch (command.name) {
          case "help":
            await reply(renderHelp());
            break;
          case "analyze":
            await analyzeIssue(
              ctx,
              { number: issue.number, title: issue.title, body: issue.body ?? null, labels: labelNames(issue.labels), author: issue.user?.login ?? "" },
              { force: true },
            );
            break;
          case "assign": {
            const ok = await assignIfAllowed(ctx, issue.number, command.login);
            await reply(ok ? `Assigned @${command.login}.` : `@${command.login} can't be assigned in this repository.`);
            break;
          }
          case "review":
          case "qa":
          case "verify": {
            const { data: pr } = await context.octokit.rest.pulls.get(context.repo({ pull_number: issue.number }));
            if (command.name === "verify") {
              if (!pr.merged) {
                await reply("This PR isn't merged yet — nothing to verify.");
                break;
              }
              await verifyDeployment(ctx, [mergedPrFromPayload(pr)], pr.base.ref);
              break;
            }
            const prData: PrData = {
              number: pr.number,
              title: pr.title,
              body: pr.body,
              headSha: pr.head.sha,
              labels: labelNames(pr.labels),
              draft: pr.draft ?? false,
              fromFork: pr.head.repo?.full_name !== repository.full_name,
            };
            const files = await listPrFiles(ctx, pr.number);
            if (command.name === "review") await runReview(ctx, prData, files);
            else {
              await runAdaptiveQa(ctx, prData, files, {
                approvedByMaintainer: true,
                ...(command.mode ? { requestedMode: command.mode } : {}),
              });
            }
            break;
          }
        }
      } catch (error) {
        // Feedback is best effort: never replace the command error with a reporting error.
        await reply(`\`/repopilot ${command.name}\` failed. A maintainer can check the app logs.`).catch(() => undefined);
        await context.octokit.rest.reactions
          .createForIssueComment(context.repo({ comment_id: comment.id, content: "confused" }))
          .catch(() => undefined);
        throw error;
      }
      await context.octokit.rest.reactions
        .createForIssueComment(context.repo({ comment_id: comment.id, content: "rocket" }))
        .catch(() => undefined);
    });
  };
}

function mergedPrFromPayload(pr: {
  number: number;
  title: string;
  body: string | null;
  user: { login: string } | null;
  merged_by?: { login: string } | null;
  merge_commit_sha: string | null;
  head: { sha: string };
}): MergedPr {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    author: pr.user?.login ?? "unknown",
    mergedBy: pr.merged_by?.login,
    mergeSha: pr.merge_commit_sha ?? pr.head.sha,
  };
}

async function hasWriteAccess(context: Context<"issue_comment">, username: string): Promise<boolean> {
  try {
    const { data } = await context.octokit.rest.repos.getCollaboratorPermissionLevel(context.repo({ username }));
    return ["admin", "maintain", "write"].includes(data.role_name ?? data.permission);
  } catch {
    return false;
  }
}

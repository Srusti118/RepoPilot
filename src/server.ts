import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createNodeMiddleware, createProbot, type Probot } from "probot";
import type { ZodType } from "zod";
import { createAiProvider } from "./ai/client.js";
import { createApp } from "./app.js";
import { ErrorReportSchema, FeedbackSchema, createFeedbackIssue, recordErrorReport } from "./intake/intake.js";
import { handleSentryWebhook } from "./intake/sentry.js";

const MAX_BODY_BYTES = 64 * 1024;

try {
  process.loadEnvFile();
} catch {
  // No .env file; rely on the real environment.
}

if (!process.env.APP_ID) {
  console.error("APP_ID is not set. Run `npm run setup` once to register the GitHub App, then `npm start`.");
  process.exit(1);
}

const probot = createProbot();
const ai = createAiProvider(probot.log);
const webhooks = await createNodeMiddleware(createApp(ai), { probot, webhooksPath: "/api/github/webhooks" });

const intakeToken = process.env.REPOPILOT_INTAKE_TOKEN ?? "";
const sentrySecret = process.env.REPOPILOT_SENTRY_SECRET ?? "";
const intakeRepos = new Set(
  (process.env.REPOPILOT_INTAKE_REPOS ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean),
);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && url.pathname === "/health") {
      return json(res, 200, { ok: true, ai: ai.enabled });
    }

    const intake = url.pathname.match(/^\/api\/(feedback|errors)\/([\w.-]+)\/([\w.-]+)$/);
    if (intake) {
      if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
      const [, kind, owner, repo] = intake;
      return await handleIntake(req, res, kind as "feedback" | "errors", { owner: owner!, repo: repo! });
    }

    const sentry = url.pathname.match(/^\/api\/sentry\/([\w.-]+)\/([\w.-]+)$/);
    if (sentry) {
      if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
      const [, owner, repo] = sentry;
      return await handleSentry(req, res, { owner: owner!, repo: repo! });
    }

    const handled = await webhooks(req, res, () => json(res, 404, { error: "Not found" }));
    if (handled === false && !res.headersSent) json(res, 404, { error: "Not found" });
  } catch (error) {
    probot.log.error({ err: error }, "Request failed");
    if (!res.headersSent) json(res, 500, { error: "Internal error" });
  }
});

async function handleIntake(req: IncomingMessage, res: ServerResponse, kind: "feedback" | "errors", repo: { owner: string; repo: string }) {
  if (!intakeToken) return json(res, 503, { error: "Intake disabled: set REPOPILOT_INTAKE_TOKEN" });
  if (!bearerMatches(req.headers.authorization, intakeToken)) return json(res, 401, { error: "Unauthorized" });
  if (!intakeAllowed(repo)) return json(res, 403, { error: "Repository not enabled for intake" });

  const body = await readJson(req);
  if (body === undefined) return json(res, 400, { error: "Body must be JSON, at most 64 KB" });

  const octokit = await installationOctokit(probot, repo);
  if (!octokit) return json(res, 404, { error: "RepoPilot is not installed on that repository" });

  if (kind === "feedback") {
    const parsed = validate(FeedbackSchema, body, res);
    if (!parsed) return;
    return json(res, 201, await createFeedbackIssue(octokit, repo, parsed));
  }
  const parsed = validate(ErrorReportSchema, body, res);
  if (!parsed) return;
  const result = await recordErrorReport(octokit, repo, parsed);
  return json(res, result.created ? 201 : 200, result);
}

async function handleSentry(req: IncomingMessage, res: ServerResponse, repo: { owner: string; repo: string }) {
  if (!sentrySecret) return json(res, 503, { error: "Sentry intake disabled: set REPOPILOT_SENTRY_SECRET" });

  // The signature covers the exact bytes, so keep them raw until it is checked.
  const raw = await readBody(req);
  if (raw === undefined) return json(res, 400, { error: "Body must be at most 64 KB" });
  const header = (name: string) => [req.headers[name]].flat()[0];
  const result = handleSentryWebhook(raw, { signature: header("sentry-hook-signature"), resource: header("sentry-hook-resource") }, sentrySecret);
  if (result.status === 202) return json(res, 202, { ignored: result.ignored });
  if (result.status !== 200) return json(res, result.status, { error: result.error });

  // After the signature, so that an unsigned caller learns nothing about the allowlist.
  if (!intakeAllowed(repo)) return json(res, 403, { error: "Repository not enabled for intake" });
  const octokit = await installationOctokit(probot, repo);
  if (!octokit) return json(res, 404, { error: "RepoPilot is not installed on that repository" });
  const issue = await recordErrorReport(octokit, repo, result.report);
  return json(res, issue.created ? 201 : 200, issue);
}

function intakeAllowed(repo: { owner: string; repo: string }): boolean {
  return !intakeRepos.size || intakeRepos.has(`${repo.owner}/${repo.repo}`.toLowerCase());
}

async function installationOctokit(app: Probot, repo: { owner: string; repo: string }) {
  try {
    const appOctokit = await app.auth();
    const { data } = await appOctokit.rest.apps.getRepoInstallation(repo);
    return await app.auth(Number(data.id));
  } catch {
    return null;
  }
}

function validate<T>(schema: ZodType<T>, body: unknown, res: ServerResponse): T | null {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  json(res, 422, { error: "Invalid payload", issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return null;
}

function bearerMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, "") ?? "");
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req);
  if (body === undefined) return undefined;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => {
  probot.log.info(`RepoPilot listening on :${port} (AI ${ai.enabled ? "enabled" : "disabled"})`);
});

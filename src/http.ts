import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse, Server } from "node:http";
import type { createNodeMiddleware } from "probot";
import type { ZodType } from "zod";
import type { AiProvider } from "./ai/client.js";
import type { Logger, Octokit, RepoRef } from "./github/types.js";
import { ErrorReportSchema, FeedbackSchema, createFeedbackIssue, recordErrorReport } from "./intake/intake.js";

const MAX_BODY_BYTES = 64 * 1024;

export interface RequestHandlerOptions {
  ai: Pick<AiProvider, "enabled">;
  webhooks: Awaited<ReturnType<typeof createNodeMiddleware>>;
  intakeToken: string;
  intakeRepos: ReadonlySet<string>;
  getOctokit(repo: RepoRef): Promise<Octokit | null>;
  log: Pick<Logger, "error">;
}

/** Construct a handler without reading environment variables, authenticating or listening. */
export function createRequestHandler({ ai, webhooks, intakeToken, intakeRepos, getOctokit, log }: RequestHandlerOptions) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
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

      const handled = await webhooks(req, res, () => json(res, 404, { error: "Not found" }));
      if (handled === false && !res.headersSent) json(res, 404, { error: "Not found" });
    } catch (error) {
      log.error({ err: error }, "Request failed");
      if (!res.headersSent) json(res, 500, { error: "Internal error" });
    }
  };

  async function handleIntake(req: IncomingMessage, res: ServerResponse, kind: "feedback" | "errors", repo: { owner: string; repo: string }) {
    if (!intakeToken) return json(res, 503, { error: "Intake disabled: set REPOPILOT_INTAKE_TOKEN" });
    if (!bearerMatches(req.headers.authorization, intakeToken)) return json(res, 401, { error: "Unauthorized" });
    if (intakeRepos.size && !intakeRepos.has(`${repo.owner}/${repo.repo}`.toLowerCase())) {
      return json(res, 403, { error: "Repository not enabled for intake" });
    }

    const body = await readJson(req);
    if (body === undefined) return json(res, 400, { error: "Body must be JSON, at most 64 KB" });

    const octokit = await getOctokit(repo);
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

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      // Drain without buffering; returning from the default iterator destroys the socket.
      req.resume();
      return undefined;
    }
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** Drain active requests on termination, but bound shutdown time for stuck clients. */
export function installGracefulShutdown(server: Server, log: Logger, timeoutMs = 10_000) {
  let closing = false;
  // A connection that is active at server.close() can become idle later.
  // Close it after the response has flushed instead of waiting for keep-alive.
  server.prependListener("request", (_req: IncomingMessage, res: ServerResponse) => {
    if (closing) res.setHeader("connection", "close");
    res.once("finish", () => {
      if (closing) setImmediate(() => server.closeIdleConnections());
    });
  });
  const shutdown = () => {
    if (closing) return;
    closing = true;
    log.info("RepoPilot stopping; waiting for active requests");
    const deadline = setTimeout(() => {
      log.warn("RepoPilot shutdown deadline exceeded");
      server.closeAllConnections();
      process.exit(1);
    }, timeoutMs);
    server.close((error) => {
      clearTimeout(deadline);
      if (error) {
        log.error({ err: error }, "Server shutdown failed");
        process.exit(1);
      }
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

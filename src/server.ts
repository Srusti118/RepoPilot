import { createServer } from "node:http";
import { createNodeMiddleware, createProbot, type Probot } from "probot";
import { createAiProvider } from "./ai/client.js";
import { createApp } from "./app.js";
import { createRequestHandler, installGracefulShutdown } from "./http.js";

try {
  process.loadEnvFile();
} catch {
  // No .env file; rely on the real environment.
}

if (!process.env.APP_ID) {
  console.error("APP_ID is not set. Run `npm run setup` once to register the GitHub App, then `npm start`.");
  process.exit(1);
}

const probot = await createProbot().ready();
const ai = createAiProvider(probot.log);
const webhooks = await createNodeMiddleware(createApp(ai), { probot, webhooksPath: "/api/github/webhooks" });

const intakeToken = process.env.REPOPILOT_INTAKE_TOKEN ?? "";
const intakeRepos = new Set(
  (process.env.REPOPILOT_INTAKE_REPOS ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean),
);

const server = createServer(createRequestHandler({
  ai,
  webhooks,
  intakeToken,
  intakeRepos,
  getOctokit: (repo) => installationOctokit(probot, repo),
  log: probot.log,
}));
installGracefulShutdown(server, probot.log);

async function installationOctokit(app: Probot, repo: { owner: string; repo: string }) {
  try {
    const appOctokit = await app.auth();
    const { data } = await appOctokit.rest.apps.getRepoInstallation(repo);
    return await app.auth(Number(data.id));
  } catch {
    return null;
  }
}

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => {
  probot.log.info(`RepoPilot listening on :${port} (AI ${ai.enabled ? "enabled" : "disabled"})`);
});

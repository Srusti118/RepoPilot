import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequestHandler, type RequestHandlerOptions } from "../src/http.js";
import type { Octokit } from "../src/github/types.js";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
});

async function start(overrides: Partial<RequestHandlerOptions> = {}) {
  const create = vi.fn(async () => ({ data: { number: 42, html_url: "https://example.test/issues/42" } }));
  const octokit = {
    rest: {
      issues: { getLabel: vi.fn(async () => ({})), create, createComment: vi.fn() },
      search: { issuesAndPullRequests: vi.fn(async () => ({ data: { items: [] } })) },
    },
  } as unknown as Octokit;
  const getOctokit = vi.fn(async () => octokit);
  const log = { error: vi.fn() };
  const server = createServer(createRequestHandler({
    ai: { enabled: false },
    webhooks: () => false,
    intakeToken: "local-test-token",
    intakeRepos: new Set(["owner/repo"]),
    getOctokit,
    log,
    ...overrides,
  }));
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  const base = "http://127.0.0.1:" + address.port;
  return { base, getOctokit, create, log, post: (path: string, body: string, token = "local-test-token") =>
    fetch(base + path, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body }) };
}

const feedback = "/api/feedback/Owner/Repo";
const payload = JSON.stringify({ title: "Something broke", description: "Details" });
describe("HTTP handler", () => {
  it("returns health with AI state", async () => {
    const { base, getOctokit } = await start({ ai: { enabled: true } });
    const result = await fetch(base + "/health");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, ai: true });
    expect(getOctokit).not.toHaveBeenCalled();
  });

  it("returns 405 for unsupported intake methods and 401 without a valid token", async () => {
    const { base, post, getOctokit } = await start();
    expect((await fetch(base + feedback)).status).toBe(405);
    expect((await fetch(base + feedback, { method: "POST", body: payload })).status).toBe(401);
    expect((await post(feedback, payload, "wrong")).status).toBe(401);
    expect(getOctokit).not.toHaveBeenCalled();
  });

  it("returns 403 for disallowed repos and 503 when intake is disabled", async () => {
    const allowed = await start();
    expect((await allowed.post("/api/feedback/other/repo", payload)).status).toBe(403);
    expect(allowed.getOctokit).not.toHaveBeenCalled();
    const disabled = await start({ intakeToken: "" });
    expect((await disabled.post(feedback, payload)).status).toBe(503);
    expect(disabled.getOctokit).not.toHaveBeenCalled();
  });

  it("returns 404 for unmatched routes and unavailable installations", async () => {
    const { base, post } = await start({ getOctokit: async () => null });
    expect((await fetch(base + "/unknown")).status).toBe(404);
    expect((await post(feedback, payload)).status).toBe(404);
  });

  it("preserves middleware routing and returns a JSON 500 for unexpected failures", async () => {
    const { base, log } = await start({ webhooks: (req, res, next) => {
      if (req.url === "/api/github/webhooks") {
        res.writeHead(202);
        res.end();
        return true;
      }
      if (req.url === "/error") throw new Error("internal");
      next?.();
    } });
    expect((await fetch(base + "/api/github/webhooks", { method: "POST" })).status).toBe(202);
    expect((await fetch(base + "/unknown")).status).toBe(404);
    const failed = await fetch(base + "/error");
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Internal error" });
    expect(log.error).toHaveBeenCalledOnce();
  });

  it("rejects malformed and oversized bodies without calling GitHub", async () => {
    const { post, getOctokit } = await start();
    for (const body of ["{", " ".repeat(64 * 1024 + 1)]) {
      const response = await post(feedback, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Body must be JSON, at most 64 KB" });
    }
    expect(getOctokit).not.toHaveBeenCalled();
  });

  it("returns 422 for invalid payloads and never creates an issue", async () => {
    const { post, create } = await start();
    const response = await post(feedback, JSON.stringify({ title: "x" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "Invalid payload", issues: expect.any(Array) });
    expect(create).not.toHaveBeenCalled();
  });

  it("returns 201 for feedback and passes the original repo and validated payload", async () => {
    const { post, getOctokit, create } = await start();
    const response = await post(feedback, payload);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ number: 42, url: "https://example.test/issues/42" });
    expect(getOctokit).toHaveBeenCalledWith({ owner: "Owner", repo: "Repo" });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ owner: "Owner", repo: "Repo", title: "Something broke", labels: ["user-feedback"] }));
  });

  it("preserves error intake", async () => {
    const { post, create } = await start();
    const response = await post("/api/errors/owner/repo", JSON.stringify({ message: "Oops" }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ number: 42, created: true });
    expect(create).toHaveBeenCalledOnce();
  });
});

// Exercise real POSIX signals in an isolated process, never the test runner.
const signals = process.platform === "win32" ? it.skip : it;
async function childServer(timeoutMs: number) {
  const script = `
    import { createServer } from "node:http";
    import { installGracefulShutdown } from "./src/http.ts";
    const server = createServer((req, res) => {
      process.send({ state: "active" });
      process.once("message", () => res.end("finished"));
    });
    const log = {info: () => process.send({ state: "closing" }), warn: () => {}, error: () => {}};
    installGracefulShutdown(server, log, ${timeoutMs});
    server.listen(0, "127.0.0.1", () => process.send({ state: "ready", port: server.address().port }));
  `;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const exited = once(child, "exit");
  const ready = await once(child, "message");
  return { child, exited, url: "http://127.0.0.1:" + (ready[0] as { port: number }).port };
}

signals.each(["SIGTERM", "SIGINT"] as const)("drains an active request on %s and exits successfully", async (signal) => {
  const { child, exited, url } = await childServer(3000);
  try {
    const active = once(child, "message");
    const response = fetch(url);
    await active;
    const closing = once(child, "message");
    child.kill(signal);
    await closing;
    child.send("finish");
    expect(await (await response).text()).toBe("finished");
    expect(await exited).toEqual([0, null]);
  } finally {
    child.kill();
  }
}, 10_000);

signals("forces exit after the shutdown deadline if a request never finishes", async () => {
  const { child, exited, url } = await childServer(100);
  try {
    const active = once(child, "message");
    const response = fetch(url).catch(() => null);
    await active;
    child.kill("SIGTERM");
    expect(await exited).toEqual([1, null]);
    expect(await response).toBeNull();
  } finally {
    child.kill();
  }
}, 10_000);

it("imports the HTTP module in a clean process without startup side effects", async () => {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", 'await import("./src/http.ts"); console.log("imported")'], {
    stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, APP_ID: "" },
  });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  try {
    expect(await once(child, "exit")).toEqual([0, null]);
    expect(stdout.trim()).toBe("imported");
  } finally {
    child.kill();
  }
}, 10_000);

// Start the real entry point with disposable local credentials: initialization
// must complete before accessing Probot's logger, and health needs no GitHub calls.
signals("the real server entry point serves health and stops cleanly", async () => {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("No TCP address");
  const port = address.port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, APP_ID: "1", PRIVATE_KEY: privateKey, WEBHOOK_SECRET: "local-test-only", PORT: String(port), ANTHROPIC_API_KEY: "", NODE_ENV: "test" },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = once(child, "exit");
  try {
    let response: Response | undefined;
    for (let attempt = 0; attempt < 100 && !response; attempt++) {
      if (child.exitCode !== null) throw new Error(output);
      response = await fetch("http://127.0.0.1:" + port + "/health", { signal: AbortSignal.timeout(500) }).catch(() => undefined);
      if (!response) await delay(50);
    }
    expect(response?.status, output).toBe(200);
    expect(await response?.json()).toMatchObject({ ok: true });
    child.kill("SIGTERM");
    expect(await exited).toEqual([0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
}, 15_000);

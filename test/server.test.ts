import { once } from "node:events";
import { request, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// src/server.ts starts listening when imported and doesn't export its server,
// so record it as it's created. Probot is faked: nothing here talks to GitHub.
const { servers, log } = vi.hoisted(() => ({
  servers: [] as Server[],
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("node:http", async (importOriginal) => {
  const http = await importOriginal<typeof import("node:http")>();
  const createServer = (listener: RequestListener) => {
    const server = http.createServer(listener);
    servers.push(server);
    return server;
  };
  return { ...http, createServer };
});

vi.mock("probot", () => ({
  createProbot: () => ({ log }),
  // No webhook matches, so every other path falls through to the 404.
  createNodeMiddleware: async () => async (_req: unknown, _res: unknown, next: () => void) => next(),
}));

describe("HTTP server", () => {
  let server: Server;

  beforeAll(async () => {
    vi.stubEnv("APP_ID", "1");
    vi.stubEnv("PORT", "0");
    await import("../src/server.js");
    server = servers[0]!;
    if (!server.listening) await once(server, "listening");
  });

  afterAll(() => {
    server?.close();
    vi.unstubAllEnvs();
  });

  // fetch normalises URLs, so send the path exactly as written.
  function get(path: string): Promise<{ status: number | undefined; body: unknown }> {
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
      request({ host: "127.0.0.1", port, path }, (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      })
        .on("error", reject)
        .end();
    });
  }

  it("answers 400 to a URL it can't parse, without logging an error", async () => {
    expect(await get("//")).toEqual({ status: 400, body: { error: "Invalid URL" } });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("still serves /health", async () => {
    expect(await get("/health")).toMatchObject({ status: 200, body: { ok: true } });
  });

  it("still answers 404 to an unknown path", async () => {
    expect(await get("/nope")).toEqual({ status: 404, body: { error: "Not found" } });
  });
});

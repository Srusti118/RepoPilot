import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachWebhookProxy } from "../src/webhook-proxy.js";

interface ClientOptions {
  source: string;
  target: string;
  logger: { info(message: unknown): void; error(message: unknown): void };
}

const smee = vi.hoisted(() => ({ construct: vi.fn(), start: vi.fn(), stop: vi.fn() }));

vi.mock("smee-client", () => ({
  SmeeClient: class {
    constructor(options: unknown) {
      smee.construct(options);
    }
    start = smee.start;
    stop = smee.stop;
  },
}));

const CHANNEL = "https://smee.io/abc123";
const PATH = "/api/github/webhooks";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const logged = () => [log.info, log.warn, log.error].flatMap((f) => f.mock.calls.map((call) => String(call[0]))).join("\n");

let server: Server;

beforeEach(() => {
  vi.resetAllMocks();
  smee.start.mockResolvedValue(undefined);
  smee.stop.mockResolvedValue(undefined);
  server = createServer();
});

afterEach(async () => {
  if (server.listening) await close();
});

function attach(options: { url?: string; production?: boolean } = {}) {
  attachWebhookProxy(server, { url: CHANNEL, production: false, path: PATH, log, ...options });
}

// Port 0 asks the system for a free port, so the proxy has to use the one actually bound.
const listen = () => new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
const close = () => new Promise((resolve) => server.close(resolve));
const options = () => smee.construct.mock.calls[0]![0] as ClientOptions;

describe("attachWebhookProxy", () => {
  it("starts once the server is listening, forwarding to the bound port", async () => {
    attach();
    expect(smee.construct).not.toHaveBeenCalled();

    const port = await listen();

    await vi.waitFor(() => expect(smee.start).toHaveBeenCalledTimes(1));
    expect(options()).toMatchObject({ source: CHANNEL, target: `http://localhost:${port}${PATH}` });
    expect(logged()).toContain(CHANNEL);
  });

  it("starts only once per server", async () => {
    attach();
    await listen();
    server.emit("listening");

    await vi.waitFor(() => expect(smee.start).toHaveBeenCalled());
    expect(smee.construct).toHaveBeenCalledTimes(1);
    expect(smee.start).toHaveBeenCalledTimes(1);
  });

  it("stops the proxy when the server closes", async () => {
    attach();
    await listen();
    await vi.waitFor(() => expect(smee.start).toHaveBeenCalled());

    await close();

    expect(smee.stop).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, ""])("does nothing when the URL is %j", async (url) => {
    const listeners = server.listenerCount("listening");
    attach({ url });
    expect(server.listenerCount("listening")).toBe(listeners);

    await listen();

    expect(smee.construct).not.toHaveBeenCalled();
    expect(logged()).toBe("");
  });

  it("warns and never starts in production", async () => {
    attach({ production: true });
    await listen();

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("production"));
    expect(smee.construct).not.toHaveBeenCalled();
    expect(smee.start).not.toHaveBeenCalled();
  });

  it("keeps the server running and cleans up when the connection fails", async () => {
    // EventSource rejects with an event object, not an Error.
    smee.start.mockRejectedValue({ type: "error", message: "Non-200 status code (404)" });
    attach();
    await listen();

    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(expect.stringContaining("Non-200 status code (404)")));
    expect(smee.stop).toHaveBeenCalled();
    expect(server.listening).toBe(true);
  });

  it("logs a client that can't be created", async () => {
    smee.construct.mockImplementation(() => {
      throw new Error("The provided URL is invalid.");
    });
    attach({ url: "not a url" });
    await listen();

    await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith(expect.stringContaining("The provided URL is invalid.")));
    expect(smee.start).not.toHaveBeenCalled();
    expect(server.listening).toBe(true);
  });

  it("leaves credentials, query strings and error objects out of the log", async () => {
    attach({ url: "https://user:hunter2@smee.io/abc123?token=s3cret" });
    await listen();
    await vi.waitFor(() => expect(smee.start).toHaveBeenCalled());

    const { logger } = options();
    logger.info("POST http://localhost:3000/api/github/webhooks?token=s3cret - 200");
    logger.error(Object.assign(new Error("fetch failed"), { body: "payload-contents" }));

    expect(logged()).toContain("https://smee.io/abc123");
    expect(logged()).toContain("fetch failed");
    expect(logged()).not.toMatch(/hunter2|s3cret|payload-contents/);
  });
});

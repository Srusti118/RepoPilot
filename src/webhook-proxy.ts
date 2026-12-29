import type { Server } from "node:http";

interface Log {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

interface Options {
  /** `WEBHOOK_PROXY_URL`. Nothing happens when it's empty. */
  url: string | undefined;
  production: boolean;
  /** Where the server handles webhooks. */
  path: string;
  log: Log;
}

/**
 * Forwards webhooks from a smee.io channel to this server during development.
 * Call it before `server.listen()`: the proxy starts once the port is known and stops when the server closes.
 */
export function attachWebhookProxy(server: Server, { url, production, path, log }: Options): void {
  if (!url) return;

  server.once("listening", async () => {
    if (production) {
      log.warn("WEBHOOK_PROXY_URL is ignored because NODE_ENV is production");
      return;
    }

    const address = server.address();
    if (!address || typeof address === "string") return;

    try {
      const { SmeeClient } = await import("smee-client");
      const client = new SmeeClient({
        source: url,
        target: `http://localhost:${address.port}${path}`,
        logger: {
          info: (message: unknown) => log.info(redact(message)),
          error: (message: unknown) => log.error(`Webhook proxy: ${redact(message)}`),
        },
      });
      server.once("close", () => void client.stop());
      log.info(`Connecting to the webhook proxy at ${channelName(url)}`);
      try {
        await client.start();
      } catch (error) {
        await client.stop();
        throw error;
      }
    } catch (error) {
      log.error(`Webhook proxy failed to start, so no webhooks will be forwarded: ${redact(error)}`);
    }
  });
}

/** The channel without credentials, query or fragment. */
function channelName(url: string): string {
  try {
    const { origin, pathname } = new URL(url);
    return origin + pathname;
  } catch {
    return "(invalid URL)";
  }
}

/** Only the text of a message or error, with credentials and query strings cut out of any URL. */
function redact(value: unknown): string {
  const message = (value as { message?: unknown } | null)?.message;
  const text = typeof value === "string" ? value : typeof message === "string" ? message : "unknown error";
  return text.replace(/(https?:\/\/)[^\s/]*@/g, "$1").replace(/(https?:\/\/[^\s?#]*)[?#]\S*/g, "$1");
}

import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { handleSentryWebhook, scrub } from "../../src/intake/sentry.js";

const secret = "test-secret";
const sign = (body: Buffer) => createHmac("sha256", secret).update(body).digest("hex");

/** Made-up payload with the shape of a Sentry issue alert, personal data included on purpose. */
const alert = {
  action: "triggered",
  data: {
    triggered_rule: "New errors",
    event: {
      title: "TypeError: items.reduce is not a function",
      web_url: "https://sentry.example.com/organizations/acme/issues/1/events/abc/?project=5",
      release: "2.4.1",
      environment: "production",
      user: { email: "jane@example.com", ip_address: "203.0.113.9", username: "jane" },
      request: { url: "https://shop.example.com/pay?card=4111", headers: [["Cookie", "session=s3cret"]] },
      tags: [["customer", "Jane Doe"]],
      exception: {
        values: [
          {
            type: "TypeError",
            value: "no cart for jane@example.com at 203.0.113.9, see https://shop.example.com/c?token=abc123",
            stacktrace: {
              frames: [
                { filename: "node_modules/react/index.js", function: "render", lineno: 1, colno: 1, in_app: false },
                { filename: "src/Cart.tsx", function: "total", lineno: 10, colno: 5, in_app: true, vars: { card: "4111" } },
                { filename: "src/Cart.tsx", function: "sum", lineno: 20, colno: 7, in_app: true },
              ],
            },
          },
        ],
      },
    },
  },
};

const send = (payload: unknown, extra: { signature?: string; resource?: string } = {}) => {
  const body = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload));
  return handleSentryWebhook(body, { signature: sign(body), resource: "event_alert", ...extra }, secret);
};

describe("Sentry webhooks", () => {
  it("turns a signed issue alert into an error report", () => {
    const result = send(alert);
    expect(result.status).toBe(200);
    if (result.status !== 200) return;
    expect(result.report).toMatchObject({ name: "TypeError", release: "2.4.1", environment: "production", count: 1 });
    expect(result.report.url).toBe("https://sentry.example.com/organizations/acme/issues/1/events/abc/");
    // Innermost own frame first, library frames left out.
    expect(result.report.stack!.split("\n").slice(1)).toEqual(["    at sum (src/Cart.tsx:20:7)", "    at total (src/Cart.tsx:10:5)"]);
  });

  it("leaves personal data out of the report", () => {
    const result = send(alert);
    const text = JSON.stringify(result);
    for (const secretValue of ["jane", "Jane Doe", "203.0.113.9", "4111", "s3cret", "abc123"]) expect(text).not.toContain(secretValue);
  });

  it("rejects a missing or wrong signature before anything else", () => {
    for (const signature of [undefined, "", "0".repeat(64), "nonsense"]) {
      expect(send(alert, { signature }).status).toBe(401);
    }
    expect(send("not json", { signature: "bad" }).status).toBe(401);
    const body = Buffer.from(JSON.stringify(alert));
    expect(handleSentryWebhook(body, { signature: sign(body), resource: "event_alert" }, "").status).toBe(401);
  });

  it("ignores other resources and refuses malformed alerts", () => {
    expect(send(alert, { resource: "installation" }).status).toBe(202);
    expect(send(alert, { resource: undefined }).status).toBe(202);
    expect(send("not json").status).toBe(400);
    expect(send({ data: {} }).status).toBe(422);
  });

  it("scrubs addresses and tokens without eating clock times", () => {
    expect(scrub("at 12:30:05 from 2001:db8::1 with Bearer abc.def and postgres://admin:pw@db/x")).toBe(
      "at 12:30:05 from <ip> with Bearer <redacted> and postgres://<redacted>@db/x",
    );
  });
});

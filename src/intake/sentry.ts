import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ErrorReportSchema, type ErrorReport } from "./intake.js";

/**
 * Sentry issue alerts ("event_alert") as error reports.
 *
 * Issues may be public, so only the fields listed in the schema below are ever
 * read: user, request, breadcrumbs, tags and frame variables never are.
 */

const FrameSchema = z.object({
  filename: z.string().nullish(),
  function: z.string().nullish(),
  lineno: z.number().nullish(),
  colno: z.number().nullish(),
  in_app: z.boolean().nullish(),
});

const AlertSchema = z.object({
  data: z.object({
    event: z.object({
      title: z.string().nullish(),
      web_url: z.string().nullish(),
      level: z.string().nullish(),
      release: z.string().nullish(),
      environment: z.string().nullish(),
      exception: z
        .object({
          values: z
            .array(
              z.object({
                type: z.string().nullish(),
                value: z.string().nullish(),
                stacktrace: z.object({ frames: z.array(FrameSchema).nullish() }).nullish(),
              }),
            )
            .nullish(),
        })
        .nullish(),
    }),
  }),
});

export type SentryResult =
  | { status: 401; error: string }
  | { status: 400 | 422; error: string }
  | { status: 202; ignored: string }
  | { status: 200; report: ErrorReport };

export function handleSentryWebhook(
  rawBody: Buffer,
  headers: { signature?: string; resource?: string },
  secret: string,
): SentryResult {
  // Check the signature before looking at anything else in the request.
  if (!validSignature(rawBody, headers.signature, secret)) return { status: 401, error: "Invalid signature" };
  if (headers.resource !== "event_alert") return { status: 202, ignored: `Unsupported resource: ${headers.resource ?? "none"}` };

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return { status: 400, error: "Body must be JSON" };
  }
  const parsed = AlertSchema.safeParse(payload);
  if (!parsed.success) return { status: 422, error: "Not a Sentry issue alert" };
  return { status: 200, report: toReport(parsed.data.data.event) };
}

export function validSignature(rawBody: Buffer, signature: string | undefined, secret: string): boolean {
  if (!secret || !signature) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function toReport(event: z.infer<typeof AlertSchema>["data"]["event"]): ErrorReport {
  // Sentry lists chained exceptions oldest first; the last one is the one that was raised.
  const exception = event.exception?.values?.at(-1);
  const name = exception?.type || "Error";
  const message = scrub(exception?.value || event.title || "Unknown error").slice(0, 5000);

  // Sentry lists the innermost frame last; stack traces read the other way round.
  const frames = [...(exception?.stacktrace?.frames ?? [])].reverse();
  const own = frames.filter((f) => f.in_app !== false);
  const stack = (own.length ? own : frames)
    .slice(0, 50)
    .map((f) => {
      const at = [f.filename ?? "?", f.lineno, f.colno].filter((v) => v !== null && v !== undefined).join(":");
      return `    at ${f.function ?? "<anonymous>"} (${scrub(at)})`;
    })
    .join("\n");

  return ErrorReportSchema.parse({
    name: scrub(name).slice(0, 200),
    message,
    stack: stack ? `${name}: ${message}\n${stack}`.slice(0, 20_000) : undefined,
    url: sentryLink(event.web_url),
    release: event.release?.slice(0, 100),
    environment: event.environment?.slice(0, 100),
  });
}

/** Remove the personal data that commonly ends up inside error messages. */
export function scrub(text: string): string {
  return (
    text
      // Credentials and query strings in URLs.
      .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1<redacted>@")
      .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]+)\?[^\s#)'"]*/gi, "$1?<redacted>")
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
      .replace(/\b(Bearer)\s+[\w.~+/=-]+/gi, "$1 <redacted>")
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "<token>")
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>")
      // IPv6: four or more groups, or a "::" shortening, so that "12:30:05" stays.
      .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, "<ip>")
      .replace(/\b(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?\b/gi, "<ip>")
  );
}

/** Link back only to a real web address, without anything after the path. */
function sentryLink(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    return `${url.origin}${url.pathname}`.slice(0, 2000);
  } catch {
    return undefined;
  }
}

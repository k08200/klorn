/**
 * Sentry Error Tracking — Centralized error capture for Eve API.
 *
 * Initializes Sentry only when SENTRY_DSN is set. In development
 * without a DSN, all capture calls are no-ops.
 *
 * Key operations tracked:
 * - Unhandled API errors (via Fastify error handler)
 * - Tool execution failures
 * - Agent cycle failures
 * - Gmail/Calendar sync failures
 * - LLM API errors
 *
 * Every outbound payload goes through security/sentry-scrub.ts first, which
 * takes out credentials and mail addresses. That is four hooks, not one: a BYOK
 * provider key travelling in a request URL reaches Sentry on breadcrumbs and
 * spans, which `beforeSend` cannot see, and so does an address in any console
 * line (the console integration makes each one a breadcrumb).
 *
 * An unhandled rejection or an uncaught exception reaches Sentry and the
 * console as facts only (sentry-process-faults.ts), not as the SDK's default
 * integrations would send and print it.
 */

import * as Sentry from "@sentry/node";
import { isBackgroundStopped } from "./handover/stop-signal.js";
import { isDataWipeFenceError } from "./privacy/data-wipe-fence-error.js";
import {
  scrubSentryBreadcrumb,
  scrubSentryErrorEvent,
  scrubSentrySpan,
  scrubSentryTransaction,
} from "./security/sentry-scrub.js";
import {
  uncaughtExceptionFactsIntegration,
  unhandledRejectionFactsIntegration,
} from "./sentry-process-faults.js";

const DSN = process.env.SENTRY_DSN || "";
const ENV = process.env.NODE_ENV || "development";

let initialized = false;

/** The PII header/parameter name snippets v10 filtered without sendDefaultPii. */
const PII_NAME_SNIPPETS = ["forwarded", "-ip", "remote-", "via", "-user"];

/**
 * What the SDK may collect on its own. With `dataCollection` unset,
 * @sentry/node 11 collects user IP, cookies, all headers, request/response
 * bodies and GenAI/MCP inputs and outputs. v10 collected no IP, cookies or
 * bodies and filtered PII headers. This is the v11 migration guide's "keep the
 * v10 default" block (equal to or stricter than v10), plus two guards that
 * block is silent on:
 *   - `mcp`: falls back to `genAI` today, but src/mcp tool results are user mail.
 *   - `stackFrameVariables`: inert while `includeLocalVariables` is unset; a
 *     local variable can hold a decrypted token.
 */
const V10_DATA_COLLECTION_BASELINE = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { deny: PII_NAME_SNIPPETS },
    response: { deny: PII_NAME_SNIPPETS },
  },
  httpBodies: [],
  urlQueryParams: { deny: PII_NAME_SNIPPETS },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  graphQL: { document: false, variables: false },
  stackFrameVariables: false,
} satisfies Sentry.NodeOptions["dataCollection"];

/**
 * The share of requests reported as performance traces, 0 to 1. Without the
 * setting there are none: no span is made and none is sent, only errors are.
 * Background work started by a traced request follows that request's decision for
 * as long as it runs, so turn it on for a look, not for good.
 */
export function traceRate(env: NodeJS.ProcessEnv = process.env): number {
  const rate = Number(env.SENTRY_TRACE_RATE?.trim() || 0);
  return rate > 0 && rate <= 1 ? rate : 0;
}

/** What may go to Sentry in one minute, whatever goes wrong. */
export const MAX_REPORTS_PER_MINUTE = 30;
const MAX_REPORTED_CHARS_PER_MINUTE = 1_000_000;
const MINUTE_MS = 60_000;

/** The SDK's own notes on an event are not sent, and may point back at themselves. */
const sentChars = (event: object) =>
  JSON.stringify(event, (key, value) => (key === "sdkProcessingMetadata" ? undefined : value))
    .length;

/** Lets a minute's first reports through; says so once when it holds one back. */
function minuteCeiling() {
  let startedAt = Number.NEGATIVE_INFINITY;
  let reports = 0;
  let chars = 0;
  let said = false;
  return <E extends object>(event: E): E | null => {
    const now = Date.now();
    if (now - startedAt >= MINUTE_MS) {
      startedAt = now;
      reports = 0;
      chars = 0;
      said = false;
    }
    const size = sentChars(event);
    if (reports < MAX_REPORTS_PER_MINUTE && chars + size <= MAX_REPORTED_CHARS_PER_MINUTE) {
      reports++;
      chars += size;
      return event;
    }
    if (!said) console.warn("[SENTRY] too many reports this minute: the rest stay in this log");
    said = true;
    return null;
  };
}

/**
 * The options `initSentry` passes to `Sentry.init`. Exported so
 * sentry-wiring.test.ts can run the real SDK with exactly these options.
 */
export function buildSentryInitOptions(
  dsn: string,
  env: string,
  tracesSampleRate = 0,
): Sentry.NodeOptions {
  const errorsPerMinute = minuteCeiling();
  const tracesPerMinute = minuteCeiling();
  return {
    dsn,
    environment: env,
    // Left out, not 0: with a rate of 0 the SDK still wraps the database, HTTP and
    // Fastify, and passes a trace's decision on.
    ...(tracesSampleRate > 0 ? { tracesSampleRate } : {}),
    // @sentry/node 11 streams spans by default. In that mode
    // `beforeSendTransaction` never runs, and `beforeSendSpan` receives a
    // different shape (`name`/`attributes`), so the span scrub below would
    // copy secrets through untouched. Pin the transaction model these hooks
    // are written for. Set here, not left to the default, so a
    // SENTRY_TRACE_LIFECYCLE env var cannot switch it.
    // Transitional: v11 deprecates the static lifecycle and
    // `beforeSendTransaction`, and v12 removes them. Before taking v12 the
    // transaction-level scrub (request, contexts, tags, extra) has to move
    // into a streamed-span `beforeSendSpan` on `is_segment` spans.
    traceLifecycle: "static",
    dataCollection: V10_DATA_COLLECTION_BASELINE,
    integrations: [
      // v11's Fastify integration (a default) reports route errors by itself.
      // error-handler.ts already reports them through captureError, which
      // skips data-wipe fence rejections and cost-cap refusals; keep that the
      // only path, as in v10.
      Sentry.fastifyIntegration({ shouldHandleError: () => false }),
      // In place of the SDK's integration of this name (a default once there is a
      // trace rate), which turns on tracing inside Prisma's engine: it then prepares
      // nearly every statement again instead of once per connection.
      { name: "Prisma" },
      // In place of the SDK's defaults of the same names, which send and print
      // the raw error (message and cause): a missing `.catch` on a Prisma call
      // would put the call's arguments in Sentry and the platform log. These
      // send and print facts and frames, and keep the SDK's process behaviour
      // (sentry-process-faults.ts).
      uncaughtExceptionFactsIntegration(),
      unhandledRejectionFactsIntegration(),
    ],
    // All four hooks, because a credential reaches Sentry by four routes and
    // scrubbing one of them is what let a BYOK Gemini key ride out on a
    // breadcrumb and a span while `beforeSend` looked clean. The logic lives
    // in security/sentry-scrub.ts so it can be tested without a DSN.
    beforeSend: (event) => errorsPerMinute(scrubSentryErrorEvent(event)),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
    // A callback not wrapped in withStaticSpan is never invoked under the
    // static lifecycle.
    beforeSendSpan: Sentry.withStaticSpan((span) => scrubSentrySpan(span)),
    beforeSendTransaction: (event) => tracesPerMinute(scrubSentryTransaction(event)),
  };
}

export function initSentry(): void {
  if (!DSN || initialized) return;

  Sentry.init(buildSentryInitOptions(DSN, ENV, traceRate()));

  initialized = true;
  console.log(`[SENTRY] Initialized (env=${ENV})`);
}

/** Capture an error with optional context */
export function captureError(
  error: unknown,
  context?: { tags?: Record<string, string>; extra?: Record<string, unknown> },
): void {
  if (!initialized) return;
  // A write the data-wipe fence rejected is the fence working, not a fault:
  // stale work for a wiped account fails every write it tries. The callers
  // still log it.
  if (isDataWipeFenceError(error)) return;
  // Ended for a stop, and taken again by the next process: no fault either.
  if (isBackgroundStopped(error)) return;

  const err = error instanceof Error ? error : new Error(String(error));

  Sentry.withScope((scope) => {
    if (context?.tags) {
      for (const [k, v] of Object.entries(context.tags)) {
        scope.setTag(k, v);
      }
    }
    if (context?.extra) {
      for (const [k, v] of Object.entries(context.extra)) {
        scope.setExtra(k, v);
      }
    }
    Sentry.captureException(err);
  });
}

/** Track a breadcrumb for debugging context */
export function addBreadcrumb(
  category: string,
  message: string,
  data?: Record<string, unknown>,
): void {
  if (!initialized) return;
  Sentry.addBreadcrumb({ category, message, data, level: "info" });
}

/** Flush pending events (call before process exit) */
export async function flushSentry(timeoutMs = 2000): Promise<void> {
  if (!initialized) return;
  await Sentry.flush(timeoutMs);
}

export { Sentry };

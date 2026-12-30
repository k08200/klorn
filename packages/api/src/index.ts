import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { reportPendingGoogleRevokes } from "./auth/google-grant-revoke.js";
import { ensureDemoUser, revokeDemoAccessIfDisabled } from "./auth.js";
import { startBackgroundAgent } from "./background.js";
import { ADVERTISED_PRO_PRICE_WEB } from "./billing/advertised-price.js";
import { checkPaddlePriceMatchesAdvertised } from "./billing/paddle-price-check.js";
import { checkTeamPaddlePrices } from "./billing/paddle-team-price-check.js";
import { bootSchedulerDelayMs } from "./boot-stagger.js";
import { makeCorsOriginCallback } from "./cors-origin.js";
import { prisma } from "./db.js";
import { withDbRetry } from "./db-retry.js";
import { isDevOrTestEnv } from "./env.js";
import { originalFrames } from "./error-frames.js";
import { handleError } from "./error-handler.js";
import { registerJsonBodyParser } from "./json-body-parser.js";
import { warnRetiredJudgeHealthEnv } from "./judge/judge-fallback-check.js";
import { reportJudgeModelResolution, reportJudgeServing } from "./llm/judge-model-gate.js";
import { JUDGE_MODEL, JUDGE_MODEL_RESOLUTION } from "./llm/openai.js";
import { startSendQueue } from "./mail/send-queue.js";
import { trackOutboundSockets } from "./ops/egress-meter.js";
import { attachPerfMonitor } from "./perf-monitor.js";
import { getProviderChain } from "./providers/index.js";
import { registerApiRoutes } from "./register-api-routes.js";
import { captureDbFailure, logDbFailure } from "./report-db-failure.js";
import { reportRolloutCohort } from "./routes/cohort-gate.js";
import { warnIfKlornDriveQuotaMissing } from "./routes/klorn-drive.js";
import { flushPlaygroundCounts } from "./routes/playground-daily-count.js";
import { flushDemoBudget } from "./routes/playground-demo-budget.js";
import { isBackgroundAgentsDisabled } from "./scheduler-heartbeat.js";
import {
  describeClientAddressConfig,
  resolveClientAddressConfig,
} from "./security/client-address.js";
import { rateLimitOptions } from "./security/rate-limit-identity.js";
import {
  answerRouteNotFound,
  LOG_REDACTION,
  serializeRequestForLog,
} from "./security/request-log.js";
import { parseAllowedCidrs } from "./security/scanner-allowlist.js";
import { flushSentry, initSentry } from "./sentry.js";
import { checkStoragePurgesAtStartup } from "./storage/purge-sweep.js";
import { checkObjectStorageAtStartup } from "./storage/runtime.js";
import { initWebSocket } from "./websocket.js";
import { newWork, registerWorkContextHook } from "./work-context.js";

// Initialize Sentry FIRST so every captureError() across the app actually
// reports. Without this call `initialized` stays false and every captureError
// is a silent no-op — the entire error-observability layer was dead in prod.
// No-op when SENTRY_DSN is unset (local dev).
initSentry();
// Before any client opens a connection, so the egress meter sees every
// outbound socket (EGRESS_METER_ENABLED, default OFF).
trackOutboundSockets();

const app = Fastify({
  // trustProxy makes request.protocol / request.host follow X-Forwarded-Proto
  // / -Host. It also makes request.ip the leftmost X-Forwarded-For entry, which
  // the client writes, so nothing reads request.ip: the client address comes
  // from security/client-address.ts (a guard test enforces it).
  trustProxy: true,
  logger: {
    serializers: { req: serializeRequestForLog },
    redact: LOG_REDACTION,
  },
});

// Attach per-request performance tracking (p50/p95/p99 per route)
attachPerfMonitor(app);

// Global error handler: never reflect a 5xx's raw message to the client
// (Fastify's default does). 4xx pass through; 5xx are logged + generic.
app.setErrorHandler(handleError);
// Fastify's default 404 logs the raw URL, query string included; this one logs
// and answers with the path only (security/request-log.ts).
app.setNotFoundHandler(answerRouteNotFound);
// Every request is a unit of work with its own start time; the data-wipe fence
// rejects writes from work that began before the account's wipe finished.
registerWorkContextHook(app);

// Security response headers (X-Content-Type-Options: nosniff, HSTS,
// Referrer-Policy, frameguard, etc.). CSP is disabled: this is a JSON API plus
// a couple of static HTML responses, not an app origin that needs a content
// policy — the Next.js web app sets its own CSP. Registered before cors so the
// headers apply to every response.
await app.register(helmet, {
  // The API returns JSON (plus a couple of static HTML pages), so lock the
  // content policy to nothing-loadable and forbid framing outright — a JSON
  // API is never a legitimate frame target. Explicit here because the Google
  // restricted-scope CASA Tier 2 DAST flags a missing CSP / X-Frame-Options
  // on every host it scans (security hardening 2026-07-20).
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  frameguard: { action: "deny" },
  hsts: { maxAge: 31536000, includeSubDomains: true },
  referrerPolicy: { policy: "no-referrer" },
});
// Belt-and-suspenders: force the framing/CSP headers on every response even if
// an upstream proxy (Cloudflare/Render) strips helmet's — the DAST scanner sees
// the edge response, so the guarantee must survive the proxy.
app.addHook("onSend", async (_req, reply, payload) => {
  reply.header("X-Frame-Options", "DENY");
  // JSON responses lock to nothing-loadable. The only HTML the API serves is
  // the tiny OAuth "login successful" page, which uses an inline <style> (no
  // scripts, no external loads) — allow inline styles there so it isn't broken,
  // while keeping script-src at 'none' so there is still no XSS surface.
  const contentType = reply.getHeader("content-type");
  const isHtml = typeof contentType === "string" && contentType.includes("text/html");
  reply.header(
    "Content-Security-Policy",
    isHtml
      ? "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  // No intermediary or shared-machine browser cache may retain API responses —
  // they carry Gmail-derived content and PII. no-store on every API response
  // (CASA/ASVS V8 data-protection; the API is not a cacheable surface anyway).
  reply.header("Cache-Control", "no-store");
  reply.removeHeader("X-Powered-By");
  return payload;
});

// First-party surfaces that call the API from a browser. Always allowed —
// independent of CORS_ORIGINS — so the public marketing site's login-free
// playground classifier works in production. These are our own domains, so
// permitting them (even with credentials) carries no cross-origin trust risk.
const FIRST_PARTY_ORIGINS = ["https://klorn.ai", "https://www.klorn.ai"];

// The localhost/tauri fallback is a DEV convenience only. On a real deploy with
// CORS_ORIGINS unset we must fail closed to the first-party origins rather than
// silently trusting localhost/tauri with credentials (security audit 2026-07-21,
// CASA hardening) — mirrors the isDevOrTestEnv gate on isAllowedDevOrigin below.
const DEV_ORIGIN_FALLBACK =
  "http://localhost:8001,http://127.0.0.1:8001,http://127.0.2.2:8001,http://127.0.2.3:8001,http://localhost:3000,http://127.0.0.1:3000,tauri://localhost,https://tauri.localhost,http://tauri.localhost";
const ALLOWED_ORIGINS = [
  ...(process.env.CORS_ORIGINS ?? (isDevOrTestEnv() ? DEV_ORIGIN_FALLBACK : ""))
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  ...FIRST_PARTY_ORIGINS,
];

function isAllowedDevOrigin(origin: string): boolean {
  // Only trust localhost origins (CORS with credentials) in dev/test — never on
  // a real deployment where NODE_ENV might be unset/"staging"/a "prod" typo.
  if (!isDevOrTestEnv()) return false;
  try {
    const parsed = new URL(origin);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    return /^(localhost|127\.0\.0\.1|127\.0\.2\.\d+)$/.test(parsed.hostname);
  } catch {
    return false;
  }
}

await app.register(cors, {
  // Quiet denial for unlisted origins — an error here becomes an HTTP 500,
  // which is exactly what a DAST scan farms (see cors-origin.ts).
  origin: makeCorsOriginCallback(ALLOWED_ORIGINS, isAllowedDevOrigin),
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  credentials: true,
});

// Global rate limiting — 100 requests per minute per client address
// (security/rate-limit-identity.ts).
// The address comes from security/client-address.ts (CLIENT_IP_SOURCE). Resolve
// it once here so a bad value fails the boot instead of every request.
const clientAddressConfig = resolveClientAddressConfig(process.env);
console.info(`[security] client address ${describeClientAddressConfig(clientAddressConfig)}`);
// Parsed once at boot: an authorized-scan exemption should not re-parse an env
// string on every request, and a mid-run change should require a restart.
const scannerAllowRules = parseAllowedCidrs(process.env.RATE_LIMIT_ALLOW_IPS);
if (scannerAllowRules.length > 0) {
  console.warn(
    `[security] rate-limit exemption ACTIVE for ${scannerAllowRules.length} range(s) — clear RATE_LIMIT_ALLOW_IPS when the scan window closes`,
  );
}

await app.register(rateLimit, rateLimitOptions(scannerAllowRules));

// Raw body support for webhook signature verification (json-body-parser.ts).
registerJsonBodyParser(app);

// Every route, behind the default-deny route-auth guard (register-api-routes.ts).
// Declare new routes there, not here: one declared on `app` before this call
// misses the guard's onRoute hook, and one declared after it is guarded but
// invisible to the route-inventory test.
await registerApiRoutes(app);

app.addHook("onClose", async () => {
  await Promise.all([flushPlaygroundCounts(), flushDemoBudget()]);
  await prisma.$disconnect();
});

// --- Server Startup ---
// Before anything else: report what the judge is actually running. The pin is
// validated at module load (openai.ts) — a model our committed eval records as
// failing the urgent-recall gate is refused and replaced unless the operator
// opted in explicitly. This line is what makes either outcome visible; the
// 2026-09 incident ran for three weeks precisely because nothing announced it.
reportJudgeModelResolution(JUDGE_MODEL_RESOLUTION);
// ...and the models that really serve it: every provider in the chain swaps a
// pin it cannot route for its own default (ANTHROPIC_MODEL,
// GEMINI_FALLBACK_MODEL), which the pin check above never sees — including the
// failover lanes, which serve the judge exactly when the lead is down.
reportJudgeServing(JUDGE_MODEL, getProviderChain());
// The count-based JUDGE_HEALTH_WINDOW knob is retired (#1572): say so once.
warnRetiredJudgeHealthEnv();

// What Paddle actually bills lives outside this repo, on a price object any
// dashboard user can edit. Twice now it has silently stopped matching the
// pages: 2026-08-12 ($7.99 advertised, $8.99 charged) and 2026-10-15 (pages
// at $8.99, Paddle edited to $29.99 — customers billed ABOVE the quoted
// price, found out from a passing remark). Nothing announced either one.
//
// Deliberately not awaited: this is an outbound call to a third party and it
// must not sit in front of the server accepting connections. It warns and
// returns; it never throws and never blocks startup.
void checkPaddlePriceMatchesAdvertised({ advertised: ADVERTISED_PRO_PRICE_WEB }).catch((err) => {
  logDbFailure("[PADDLE] price check failed unexpectedly", err);
});
// The team seat prices ($30 / seat / month, $312 / seat / year), the same way.
// A no-op until PADDLE_TEAM_PRICE_ID_MONTHLY / _ANNUAL are set.
void checkTeamPaddlePrices().catch((err) => {
  logDbFailure("[PADDLE] team price check failed unexpectedly", err);
});

// Startup DB calls are wrapped in withDbRetry so a Neon cold-start (suspended
// compute waking up) does not kill the container. If retries are exhausted we
// exit so Render restarts the process — this is safer than a permanent 503
// fallback that ignores DB recovery.
try {
  await withDbRetry(() => prisma.$queryRaw`SELECT 1`, {
    label: "startup.db_verify",
    maxAttempts: 8,
    baseDelayMs: 500,
  });

  // Ensure demo user exists for unauthenticated access (no-op unless demo
  // access is explicitly enabled in a non-prod environment).
  await withDbRetry(() => ensureDemoUser(), {
    label: "startup.ensure_demo_user",
    maxAttempts: 8,
    baseDelayMs: 500,
  });

  // In prod, retroactively revoke any demo-user session/JWT seeded by an
  // earlier build (the seeding gate stops new seeds but can't reach a row
  // already in the DB). No-op once revoked.
  await withDbRetry(() => revokeDemoAccessIfDisabled(), {
    label: "startup.revoke_demo_access",
    maxAttempts: 8,
    baseDelayMs: 500,
  });

  // Load approved ontology overrides into the effective-threshold cache BEFORE
  // we accept requests, so no email is classified on base thresholds in the
  // window between listen and cache load. Best-effort: refreshOverrideCache logs
  // + captures and returns false on failure (classifier falls back to base) —
  // surface that here too. Independent of BG_DISABLED — it only reads, and
  // overrides affect on-demand classification too.
  try {
    const { refreshOverrideCache } = await import("./learning/ontology-overrides.js");
    const ok = await refreshOverrideCache();
    if (!ok) {
      console.warn(
        "[STARTUP] ontology override cache loaded with errors — classifier on base thresholds",
      );
    }
  } catch (err) {
    logDbFailure("[STARTUP] ontology override cache load failed", err);
  }

  const port = Number(process.env.PORT) || 3001;
  await app.listen({ port, host: "0.0.0.0" });

  // Attach WebSocket server to the underlying HTTP server
  const httpServer = app.server;
  initWebSocket(httpServer);

  // Object storage (step D1 of docs/providers/unified-platform-plan.md). A
  // no-op while OBJECT_STORAGE_ENABLED is off: nothing is read or connected.
  // When on, it validates the OBJECT_STORAGE_* variables and lists one key, and
  // reports a bad config or an unreachable bucket by name ([STORAGE] lines and
  // Sentry). It never stops the boot: storage is auxiliary to mail, and every
  // storage call fails closed until the config is fixed. It never rejects.
  void checkObjectStorageAtStartup();

  // Emergency kill switch for ALL background LLM-driven loops. Set
  // BACKGROUND_AGENTS_DISABLED=true on Render when prod is bleeding to
  // upstream provider billing — the HTTP server still answers requests,
  // but no scheduler tick fires, no agent loop runs, no LLM call is
  // emitted from this container. Flip it back to false (or unset) after
  // the bleed has stopped and the runaway loop has been identified.
  //
  // Origin: 2026-06-05 Google Cloud billing alert at 150% of budget with
  // no clear single offender — the cost gate only fires for calls that
  // pass `userId`, so any system-call path that omits it is invisible
  // to the cap. Until that gap is closed, this switch is the only
  // bytes-down brake.
  const BG_DISABLED = isBackgroundAgentsDisabled();
  if (BG_DISABLED) {
    console.warn(
      "[STARTUP] BACKGROUND_AGENTS_DISABLED is set — skipping all schedulers and background agents. The HTTP API still serves; no LLM calls from this container.",
    );
  }

  // Account purges that are pending but cannot run (object storage off, or no
  // schedulers) are reported once, by count (step D3). Never rejects.
  void checkStoragePurgesAtStartup({ backgroundDisabled: BG_DISABLED });
  // The Klorn drive refuses every upload without KLORN_DRIVE_QUOTA_BYTES (P3).
  warnIfKlornDriveQuotaMissing();
  // Undo send (MAIL_V3): user-initiated sends still held when the process
  // stopped leave now (restart policy, mail/send-queue.ts), whatever the flag
  // says today; then the sweep backs up the per-send timers. Not an agent loop:
  // it only sends what a user already sent. Never rejects.
  startSendQueue();
  reportRolloutCohort([
    "KEYBOARD_TRIAGE",
    "COMPOSE_V2_ENABLED",
    "WEB_FORWARD_ENABLED",
    "REPLY_ALL_ENABLED",
    "REPLY_FILES_ENABLED",
    "ATTACHMENT_VIEW_ENABLED",
    "PDF_VIEW_ENABLED",
    "CALENDAR_RSVP_ENABLED",
    "DRIVE_ENABLED",
    "KLORN_DRIVE_ENABLED",
    "GOOGLE_DRIVE_ENABLED",
    "DRIVE_SUMMARIES_ENABLED",
    "SMART_ACTIONS_ENABLED",
    "CONTEXT_MEETING_PREP_ENABLED",
    "IMAP_PRESETS_ENABLED",
    "TEAMS_ENABLED",
    "VAULT_EXPORT_ENABLED",
    "RULES_DSL_ENABLED",
    "MAIL_CLEANUP_ENABLED",
    "MAIL_SPAM_ACTIONS_ENABLED",
    "SENDER_BLOCK_ENABLED",
    "MAIL_AUTO_TIDY_ENABLED",
    "CODE_MAIL_RING_ENABLED",
    "CODE_ENTER",
    "CODE_ENTER_MAC",
    "CUSTOMER_REPLY_GMAIL_DONE_ENABLED",
    "CUSTOMER_REPLY_OUTLOOK_ENABLED",
    "CUSTOMER_REPLY_CHINESE_ENABLED",
    "BULK_UNSUBSCRIBE_ENABLED",
    "LIST_UNSUBSCRIBE_ALL_PROVIDERS",
    "SLACK_ENABLED",
    "KAKAO_IMPORT_ENABLED",
    "SHELL_V3",
    "CALENDAR_V2",
    "SCHEDULING_PANEL",
    "DUE_DIGEST",
    "LANE_BESIDE_V2",
  ]);

  // The data-wipe fence's snapshot of recent wipes (every 30 s), which the
  // write check reads instead of the database. Always on: the check runs on
  // every fenced write, background agents or not. It starts at listen, NOT in
  // the boot timer below: it is a safety control, one small read every 30 s,
  // and an empty snapshot for 30–45 s would leave the first fenced writes to
  // the stale-refresh fallback and the DB trigger alone.
  import("./privacy/data-wipe-fence.js")
    .then(({ startDataWipeRefresh }) => {
      startDataWipeRefresh();
    })
    .catch((err) => {
      logDbFailure("[STARTUP] data-wipe snapshot refresh failed to start", err, {
        level: "error",
      });
      captureDbFailure("[STARTUP] data-wipe snapshot refresh failed to start", err, {
        tags: { context: "startup:data-wipe-refresh" },
      });
    });

  // Background schedulers start 30–45 s after listen, once
  // the previous instance of a deploy has stopped and released its pool
  // (boot-stagger.ts). Each scheduler keeps its own interval.
  const bootDelayMs = bootSchedulerDelayMs();
  console.log(`[STARTUP] background schedulers start in ${Math.round(bootDelayMs / 1000)}s`);
  setTimeout(() => {
    // Start autonomous background agent
    if (!BG_DISABLED) startBackgroundAgent();

    if (!BG_DISABLED) {
      void import("./mail/mail-action-drain.js")
        .then(({ startMailActionRecovery }) => startMailActionRecovery())
        .catch((err) => {
          logDbFailure("[MAIL-ACTIONS] Could not start recovery", err);
          captureDbFailure("[MAIL-ACTIONS] Could not start recovery", err, {
            tags: { context: "startup:mail-action-recovery" },
          });
        });
    }

    // Start reminder notification scheduler
    if (!BG_DISABLED) {
      import("./pim/reminder-scheduler.js")
        .then(({ startReminderScheduler }) => {
          startReminderScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] reminder-scheduler failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] reminder-scheduler failed to start", err, {
            tags: { context: "startup:reminder-scheduler" },
          });
        });
    }

    // Start automation scheduler (daily briefing, email classify)
    if (!BG_DISABLED) {
      import("./automation-scheduler.js")
        .then(({ startAutomationScheduler }) => {
          startAutomationScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] automation-scheduler failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] automation-scheduler failed to start", err, {
            tags: { context: "startup:automation-scheduler" },
          });
        });
    }

    // One-shot: retire the AttentionItems the removed GitHub integration left
    // behind. Idempotent — a no-op on every boot after the first.
    void import("./judge/github-legacy-cleanup.js")
      .then(({ purgeLegacyGitHubAttention }) => purgeLegacyGitHubAttention())
      .catch((err) => {
        logDbFailure("[STARTUP] github legacy purge failed", err, { level: "error" });
        captureDbFailure("[STARTUP] github legacy purge failed", err, {
          tags: { context: "startup:github-purge" },
        });
      });

    // Start IMAP polling scheduler (5min interval per connected user; covers
    // every enabled app-password provider — Naver always, iCloud behind flag)
    if (!BG_DISABLED) {
      import("./mail/imap-scheduler.js")
        .then(({ startImapScheduler }) => {
          startImapScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] imap-scheduler failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] imap-scheduler failed to start", err, {
            tags: { context: "startup:imap-scheduler" },
          });
        });
    }

    // Start Outlook polling scheduler (flag-gated per tick; dark while
    // OUTLOOK_INBOX_ENABLED is off)
    if (!BG_DISABLED) {
      import("./mail/outlook-scheduler.js")
        .then(({ startOutlookScheduler }) => {
          startOutlookScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] outlook-scheduler failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] outlook-scheduler failed to start", err, {
            tags: { context: "startup:outlook-scheduler" },
          });
        });
    }

    // Start autonomous LLM reasoning agent
    if (!BG_DISABLED) {
      import("./agentcore/autonomous-agent-scheduler.js")
        .then(({ startAutonomousAgent }) => {
          startAutonomousAgent();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] autonomous-agent failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] autonomous-agent failed to start", err, {
            tags: { context: "startup:autonomous-agent" },
          });
        });
    }

    // Start pattern learner (6-hour cycle for learning user behavior patterns)
    if (!BG_DISABLED) {
      import("./learning/pattern-learner.js")
        .then(({ startPatternLearner }) => {
          startPatternLearner();
        })
        .catch((_err) => {});
    }

    // Start log retention sweep (6h cycle; no-op + disabled heartbeat report
    // unless LOG_RETENTION_ENABLED is set)
    if (!BG_DISABLED) {
      import("./log-retention.js")
        .then(({ startLogRetentionScheduler }) => {
          startLogRetentionScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] log-retention failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] log-retention failed to start", err, {
            tags: { context: "startup:log-retention" },
          });
        });
    }

    // Clear stored HTML bodies past their window (6h cycle; no-op + disabled
    // heartbeat report unless HTML_BODY_PRUNE_ENABLED is set). Separate from the
    // log retention sweep above: that one DELETES rows from log tables, this one
    // clears one column on mail the user still has (mail/html-body-prune.ts).
    if (!BG_DISABLED) {
      import("./mail/html-body-prune.js")
        .then(({ startHtmlBodyPruneScheduler }) => {
          startHtmlBodyPruneScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] html-body-prune failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] html-body-prune failed to start", err, {
            tags: { context: "startup:html-body-prune" },
          });
        });
    }

    // Organization audit log retention (daily, under the "org-audit-retention"
    // scheduler lease). Not behind TEAMS_ENABLED: rows written while Teams was
    // open must still age out (org/audit-retention.ts).
    if (!BG_DISABLED) {
      import("./org/audit-retention.js")
        .then(({ startOrgAuditRetentionScheduler }) => {
          startOrgAuditRetentionScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] org-audit-retention failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] org-audit-retention failed to start", err, {
            tags: { context: "startup:org-audit-retention" },
          });
        });
    }

    // Remembered quote-request reads go after 100 days, for every user and
    // whatever the flag says (mail/quote-request-read-retention.ts).
    import("./mail/quote-request-read-retention.js")
      .then(({ startModelReadRetention }) => {
        startModelReadRetention();
      })
      .catch((err) => {
        logDbFailure("[STARTUP] quote-request-read-retention failed to start", err, {
          level: "error",
        });
        captureDbFailure("[STARTUP] quote-request-read-retention failed to start", err, {
          tags: { context: "startup:quote-request-read-retention" },
        });
      });

    // Slack v1 (docs/providers/slack.md). Started even under
    // BACKGROUND_AGENTS_DISABLED: the webhook keeps storing while the brake is on,
    // so the 7-day text purge must keep running; the judge pass inside it
    // (slack/judge-sweep.ts) stands down while the brake is set.
    import("./slack/scheduler.js")
      .then(({ startSlackScheduler }) => {
        startSlackScheduler();
      })
      .catch((err) => {
        logDbFailure("[STARTUP] slack scheduler failed to start", err, { level: "error" });
        captureDbFailure("[STARTUP] slack scheduler failed to start", err, {
          tags: { context: "startup:slack" },
        });
      });

    // KakaoTalk import v1 (docs/providers/kakaotalk-import.md). Started even under
    // BACKGROUND_AGENTS_DISABLED: uploaded chat text must keep expiring after 7
    // days; the processing pass inside it (kakao-import/process.ts) stands down
    // while the brake is set.
    import("./kakao-import/scheduler.js")
      .then(({ startKakaoImportScheduler }) => {
        startKakaoImportScheduler();
      })
      .catch((err) => {
        logDbFailure("[STARTUP] kakao-import scheduler failed to start", err, { level: "error" });
        captureDbFailure("[STARTUP] kakao-import scheduler failed to start", err, {
          tags: { context: "startup:kakao-import" },
        });
      });

    // Pending account purges in object storage (step D3; hourly). While
    // OBJECT_STORAGE_ENABLED is off a tick runs no purge and only counts pending
    // records, to report them once.
    if (!BG_DISABLED) {
      import("./storage/purge-sweep.js")
        .then(({ startStoragePurgeScheduler }) => {
          startStoragePurgeScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] storage-purge sweep failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] storage-purge sweep failed to start", err, {
            tags: { context: "startup:storage-purge" },
          });
        });
    }

    // Primary grants' Google addresses, for the revoke's shared-grant check
    // (every 6 hours); see auth/google-address-backfill.ts.
    if (!BG_DISABLED) {
      import("./auth/google-address-backfill.js")
        .then(({ startGoogleAddressBackfill }) => {
          startGoogleAddressBackfill();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] Google address backfill failed to start", err, {
            level: "error",
          });
          captureDbFailure("[STARTUP] Google address backfill failed to start", err, {
            tags: { context: "startup:google-address-backfill" },
          });
        });
    }

    // Data wipes whose purge did not commit (every 10 minutes); see
    // privacy/data-wipe-sweep.ts.
    if (!BG_DISABLED) {
      import("./privacy/data-wipe-sweep.js")
        .then(({ startDataWipeSweep }) => {
          startDataWipeSweep();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] data-wipe sweep failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] data-wipe sweep failed to start", err, {
            tags: { context: "startup:data-wipe" },
          });
        });
    }

    // Drive file summaries (step D4; every 5 minutes). While DRIVE_SUMMARIES_ENABLED
    // or DRIVE_ENABLED is off a sweep reads nothing and runs nothing.
    if (!BG_DISABLED) {
      import("./drive/summary-job.js")
        .then(({ startDriveSummaryScheduler }) => {
          startDriveSummaryScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] drive-summary job failed to start", err, { level: "error" });
          captureDbFailure("[STARTUP] drive-summary job failed to start", err, {
            tags: { context: "startup:drive-summary" },
          });
        });
    }

    // Google Drive metadata refresh (step D5d; hourly). While DRIVE_ENABLED or
    // GOOGLE_DRIVE_ENABLED is off a sweep reads nothing and calls nothing.
    if (!BG_DISABLED) {
      import("./drive/google-drive-refresh-job.js")
        .then(({ startDriveGoogleRefreshScheduler }) => {
          startDriveGoogleRefreshScheduler();
        })
        .catch((err) => {
          logDbFailure("[STARTUP] drive-google-refresh job failed to start", err, {
            level: "error",
          });
          captureDbFailure("[STARTUP] drive-google-refresh job failed to start", err, {
            tags: { context: "startup:drive-google-refresh" },
          });
        });
    }

    // Hourly sent/received byte counts (EGRESS_METER_ENABLED, default OFF).
    import("./ops/egress-meter.js")
      .then(({ startEgressMeter }) => startEgressMeter())
      .catch((err) => {
        logDbFailure("[STARTUP] egress meter failed to start", err);
      });

    // This process's own memory every ten minutes (the free host has no graph).
    import("./ops/memory-log.js")
      .then(({ startMemoryLog }) => startMemoryLog())
      .catch((err) => {
        logDbFailure("[STARTUP] memory log failed to start", err);
      });
  }, bootDelayMs);

  // Self-ping to prevent Render free tier from sleeping after 15 min inactivity
  const RENDER_URL = process.env.RENDER_EXTERNAL_URL;
  if (RENDER_URL) {
    const KEEP_ALIVE_MS = 10 * 60 * 1000; // every 10 minutes
    setInterval(
      newWork(() => {
        fetch(`${RENDER_URL}/api/health`).catch(() => {});
      }),
      KEEP_ALIVE_MS,
    );
  }
} catch (err) {
  // Say WHY before dying. This block used to swallow the error and exit
  // silently, so a failed boot showed up in Render only as "Exited with
  // status 1" — during the 2026-08-04 outage that cost half an hour of
  // guessing at an error the process already had in hand.
  //
  // console.error first: Sentry is initialised at the top of this file, but
  // captureError is a no-op without a DSN and the flush below is best-effort,
  // so the platform log is the one channel guaranteed to survive.
  //
  // Facts only (class, code, model, operation, message length), not the error:
  // this block runs Prisma calls, whose message can quote a value, and Sentry
  // and the console both print a message and its cause.
  logDbFailure("[STARTUP] fatal: server did not start", err, { level: "error" });
  // Where it was thrown (function and file positions, never message text):
  // without a DSN this line is all there is to go on.
  const frames = originalFrames(err);
  if (frames !== null) console.error(`[STARTUP] fatal: thrown at\n${frames}`);
  captureDbFailure("[STARTUP] fatal: server did not start", err, {
    tags: { scope: "startup.fatal" },
  });
  // Give Sentry a moment to ship it, then exit so Render restarts the
  // container. A permanent fallback 503 server would mask DB recovery and
  // require a manual redeploy to clear.
  void flushSentry(2_000).finally(() => process.exit(1));
}

// Graceful shutdown: Render sends SIGTERM on every deploy/restart. Without a
// handler the process dies mid-request; with one we stop accepting new
// connections, let in-flight requests finish, and run the onClose hook
// (Prisma disconnect). Explicit exit is required because the scheduler
// setIntervals would otherwise keep the event loop alive forever, and the
// hard-exit timer covers held-open WebSocket connections (server.close waits
// for them). Anything cut off mid-outbox-execution is reclaimed by the
// stale-IN_PROGRESS sweep on the next boot.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    console.log(`[SHUTDOWN] ${signal} received — draining connections`);
    const hardExit = setTimeout(() => process.exit(1), 10_000);
    hardExit.unref();
    // Google revoke retries live only in memory (auth/google-grant-revoke.ts):
    // say which ones this exit cuts off, and give Sentry a moment to ship it.
    const pendingRevokes = reportPendingGoogleRevokes();
    app
      .close()
      .then(() => (pendingRevokes > 0 ? flushSentry(2_000) : undefined))
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });
}

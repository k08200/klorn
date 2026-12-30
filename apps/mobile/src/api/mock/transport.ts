/**
 * A fetch shim that answers the API from fixtures — no network, no MSW
 * service worker (which a Capacitor WebView would not run anyway). Used by
 * `vite --mode mock` (Playwright screenshots, design review) and unit tests.
 * Only loaded through a dynamic import guarded by MOCK_API, so it is not in
 * the production bundle.
 *
 * Scenario (`?scenario=` once, then remembered for the tab):
 *   default | empty | error | offline | loading | noAccounts | signedOut
 *   flagsOff (Mail's dark routes 404) | draftUnavailable (reply drafting 503)
 *   sendReceipts (MANUAL_SEND_RECEIPTS_ENABLED on: sends answer with a server receipt)
 *   heldSend (MAIL_V3 undo send: sends answer 202, held; …Fails / …Unknown / …TooLate: how it ends)
 *   featuresOff (every flag-gated route as production's defaults answer it — Mail's too)
 *   customerReplies (Today lists customers waiting for an answer; elsewhere the list is empty)
 *   customerRepliesError (only that list fails) | customerRepliesSaveError ("Mark as done" fails)
 *
 * Content (`?content=en`, remembered the same way): the fixtures are Korean;
 * the English store screenshots ask for their English text (english.ts).
 */
import { APP_VERSION } from "../../config";
import type { Transport } from "../client";
import { mockAccount, mockAccountRoute } from "./account-routes";
import { mockAppsRoute } from "./apps-routes";
import { createCustomerRepliesMock } from "./customer-replies";
import { englishResponse } from "./english";
import {
  MOCK_INBOXES,
  MOCK_LANE_COUNTS,
  MOCK_USER,
  mockEvents,
  mockFirewall,
  mockPendingActions,
} from "./fixtures";
import { createMailMockState, mockMailRoute } from "./mail-transport";
import { accountConnected, handleHub } from "./routes-hub";

export const MOCK_SCENARIOS = [
  "default",
  "empty",
  "error",
  "offline",
  "loading",
  "noAccounts",
  "needsReconnect",
  "signedOut",
  "tooOld",
  "tooOldNoStore",
  "eventLost",
  "forwardLost",
  "rsvpDown",
  "oldServer",
  "flagsOff",
  "draftUnavailable",
  "featuresOff",
  "blockRefused",
  "blockLost",
  "orgMember",
  "orgLost",
  "appsDown",
  "ruleRefused",
  "ruleLost",
  "agentLost",
  "sendReceipts",
  "mailboxRefused",
  "profileLost",
  "noPassword",
  "mailboxGone",
  "customerReplies",
  "customerRepliesError",
  "customerRepliesSaveError",
  "heldSend",
  "heldSendFails",
  "heldSendUnknown",
  "heldSendTooLate",
] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

export const MOCK_TOKEN = "mock-session-token";
const SCENARIO_KEY = "klorn-mock-scenario";

export function currentScenario(): MockScenario {
  if (typeof window === "undefined") return "default";
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("scenario");
    if (fromUrl && (MOCK_SCENARIOS as readonly string[]).includes(fromUrl)) {
      window.sessionStorage.setItem(SCENARIO_KEY, fromUrl);
    }
    const stored = window.sessionStorage.getItem(SCENARIO_KEY);
    return stored && (MOCK_SCENARIOS as readonly string[]).includes(stored)
      ? (stored as MockScenario)
      : "default";
  } catch {
    return "default";
  }
}

const CONTENT_KEY = "klorn-mock-content";

/** The language of the mock's mail and events — separate from the app's own language. */
function contentLanguage(): "ko" | "en" {
  if (typeof window === "undefined") return "ko";
  try {
    if (new URLSearchParams(window.location.search).get("content") === "en") {
      window.sessionStorage.setItem(CONTENT_KEY, "en");
    }
    return window.sessionStorage.getItem(CONTENT_KEY) === "en" ? "en" : "ko";
  } catch {
    return "ko";
  }
}

function signupIsClosed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("signup") === "closed";
  } catch {
    return false;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export interface MockOptions {
  scenario?: () => MockScenario;
  now?: () => number;
  /** Default: `?content=en`, else Korean. */
  content?: "ko" | "en";
  /** Artificial latency, so loading states are visible in dev. */
  latencyMs?: number;
}

export function createMockTransport(options: MockOptions = {}): Transport {
  const scenarioOf = options.scenario ?? currentScenario;
  const nowOf = options.now ?? (() => Date.now());
  const latency = options.latencyMs ?? 0;
  const mailState = createMailMockState();
  const customerReplies = createCustomerRepliesMock();
  // Playwright reads what the app sent (mock builds only — this module never ships).
  if (typeof window !== "undefined") {
    (window as unknown as { __klornMailMock?: unknown }).__klornMailMock = mailState;
  }

  const answer: Transport = async (url, init) => {
    const scenario = scenarioOf();
    const { pathname, searchParams } = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);
    const authed = headers.get("Authorization") === `Bearer ${MOCK_TOKEN}`;
    const now = nowOf();

    if (scenario === "offline") throw new TypeError("Failed to fetch");
    if (latency) await new Promise((r) => setTimeout(r, latency));
    // Playwright holds a chat answer back to look at the app while it waits.
    if (method === "POST" && /^\/api\/chat\/conversations\/[^/]+\/messages$/.test(pathname)) {
      await (globalThis as { __klornHoldChat?: Promise<void> }).__klornHoldChat;
    }
    // And an edit of an event.
    if (method === "PATCH" && pathname.startsWith("/api/calendar/")) {
      await (globalThis as { __klornHoldEvent?: Promise<void> }).__klornHoldEvent;
    }
    // Playwright holds an archive / trash back to look at the app while it waits.
    if (method === "POST" && pathname === "/api/email/actions") {
      await (globalThis as { __klornHoldMove?: Promise<void> }).__klornHoldMove;
    }

    // ── Signed drive links (routes-hub /download): another host, no token ─
    if (new URL(url).hostname === "storage.mock.klorn.invalid" && method === "GET") {
      if (headers.has("Authorization")) return json(400, { error: "Signed links take no token" });
      return new Response(new TextEncoder().encode(`mock drive file ${pathname.slice(1)}\n`), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }

    if (pathname === "/api/mobile/update") {
      const named = headers.get("X-Klorn-App") === `ios/${APP_VERSION}`;
      return json(200, {
        required: named && (scenario === "tooOld" || scenario === "tooOldNoStore"),
        storeUrl: scenario === "tooOldNoStore" ? null : "https://apps.apple.com/app/id0000000000",
      });
    }

    // ── Auth (public) ────────────────────────────────────────────────────
    if (pathname === "/api/auth/providers") {
      return json(200, { providers: [{ id: "google" }, { id: "apple" }] });
    }
    if (pathname === "/api/auth/login" && method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}")) as { password?: string };
      if (!body.password || body.password.length < 8) {
        return json(401, { error: "Invalid email or password" });
      }
      return json(200, { token: MOCK_TOKEN, user: MOCK_USER });
    }
    if (pathname === "/api/auth/logout") return json(200, { success: true });
    // Sign-up (routes/auth.ts). `?signup=closed` = BETA_GATE_ENABLED: invite-only,
    // and only an approved waitlist address (here: …@approved.example) may register.
    const signupClosed = signupIsClosed();
    if (pathname === "/api/auth/signup-status") return json(200, { open: !signupClosed });
    if (pathname === "/api/auth/register" && method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}")) as {
        email?: string;
        password?: string;
        name?: string;
      };
      const email = (body.email ?? "").trim().toLowerCase();
      if (!email || !body.password) return json(400, { error: "Email and password required" });
      if (body.password.length < 8) {
        return json(400, { error: "Password must be at least 8 characters" });
      }
      if (signupClosed && !email.endsWith("@approved.example")) {
        return json(403, {
          error: "Early access is invite-only. Request access at /early-access.",
        });
      }
      if (email === MOCK_USER.email) return json(409, { error: "Email already registered" });
      return json(201, {
        token: MOCK_TOKEN,
        user: { ...MOCK_USER, email, name: body.name ?? email.split("@")[0] ?? null, plan: "FREE" },
      });
    }

    if (!authed) return json(401, { error: "Not authenticated" });

    if (scenario === "loading") return new Promise<Response>(() => {});
    if (scenario === "error") return json(500, { error: "Internal Server Error" });

    const customersWait = scenario === "customerReplies" || scenario === "customerRepliesSaveError";
    const noAccounts = scenario === "noAccounts" && !accountConnected();
    // Google refused the stored token: the server says "no mail" for this user too.
    const needsReconnect = scenario === "needsReconnect";
    const empty = scenario === "empty" || scenario === "noAccounts";

    const account = await mockAccountRoute(pathname, method, init.body, scenario);
    if (account) return account;

    // Calendar, Assistant, Files, Accounts, Settings, Push, Plans (routes-hub.ts).
    // First: it answers the "Mail attachments" source's /api/email reads and
    // falls through for everything else, which Mail's routes then take.
    const hub = handleHub({ pathname, searchParams, method, body: init.body, scenario, now });
    if (hub) return hub;

    const apps = mockAppsRoute(pathname, method, scenario, now);
    if (apps) return json(apps.status, apps.body);

    const mail = mockMailRoute({
      pathname,
      searchParams,
      method,
      init,
      now,
      scenario,
      state: mailState,
    });
    if (mail) return mail;

    // ── Authenticated reads ──────────────────────────────────────────────
    switch (pathname) {
      case "/api/auth/me":
        return json(200, {
          user: {
            ...MOCK_USER,
            name: mockAccount.name ?? MOCK_USER.name,
            hasAnyMailSource: !noAccounts && !needsReconnect,
            ...(needsReconnect ? { googleConnected: false, googleNeedsReconnect: true } : {}),
            // TEAMS_ENABLED and SHELL_V3 are open in the mock, closed in featuresOff.
            teams: scenario !== "featuresOff",
            shellV3: scenario !== "featuresOff",
            mailCleanup: scenario !== "featuresOff",
            mailSpamActions: scenario !== "featuresOff",
            senderBlock: scenario !== "featuresOff",
          },
        });
      case "/api/inbox/firewall":
        return json(200, mockFirewall(now, empty));
      case "/api/email/lane-counts":
        if (noAccounts || scenario === "empty") {
          const zero = { total: 0, unread: 0, threads: 0 };
          return json(200, {
            counts: { PUSH: zero, MEETING: zero, QUEUE: zero, INFO: zero, SILENT: zero },
            source: noAccounts ? "demo" : "gmail",
            ...(noAccounts ? { needsConnection: true } : {}),
          });
        }
        return json(200, MOCK_LANE_COUNTS);
      case "/api/email/inboxes":
        return json(
          200,
          scenario === "noAccounts" ? { ...MOCK_INBOXES, inboxes: [] } : MOCK_INBOXES,
        );
      case "/api/calendar":
        return json(200, { events: mockEvents(now, empty) });
      case "/api/chat/pending-actions":
        return json(200, { actions: mockPendingActions(now, empty) });
      case "/api/inbox/customer-replies":
        if (scenario === "customerRepliesError")
          return json(500, { error: "Internal Server Error" });
        return json(200, {
          replies: customersWait ? customerReplies.dated(now) : [],
          ...(customersWait && customerReplies.undated().length
            ? { undatedQuotes: customerReplies.undated() }
            : {}),
          gmailCheckIncomplete: false,
          nextCursor: null,
        });
      case "/api/briefing/status":
        return json(200, {
          date: new Date(now).toISOString().slice(0, 10),
          generated: false,
          note: null,
          notification: null,
          push: {
            state: "not_sent",
            reason: null,
            deliveryId: null,
            acceptedAt: null,
            receivedAt: null,
            clickedAt: null,
          },
          automation: {
            configured: true,
            enabled: true,
            briefingTime: "08:00",
            timezone: "Asia/Seoul",
            reason: null,
          },
        });
      default:
        break;
    }
    const done = /^\/api\/inbox\/customer-replies\/([^/]+)\/done$/.exec(pathname);
    if (done && method === "PATCH") {
      if (scenario === "customerRepliesSaveError")
        return json(500, { error: "Internal Server Error" });
      const emailId = decodeURIComponent(done[1] ?? "");
      const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
        done?: unknown;
      };
      if (typeof body.done !== "boolean") return json(400, { error: "Bad Request" });
      if (!customerReplies.setDone(emailId, body.done)) return json(404, { error: "Not found" });
      return json(200, { emailId, done: body.done });
    }
    return json(404, { error: `Mock has no route for ${method} ${pathname}` });
  };
  if ((options.content ?? contentLanguage()) !== "en") return answer;
  return async (url, init) => englishResponse(await answer(url, init));
}

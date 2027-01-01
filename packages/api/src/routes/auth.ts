import crypto from "node:crypto";
import formbody from "@fastify/formbody";
import type { FastifyInstance, FastifyReply, FastifySchemaValidationError } from "fastify";
import { PRIMARY_INBOX } from "../agentcore/autonomy-grants.js";
import { revokeGrantsBeforeUnlink } from "../agentcore/autonomy-unlink.js";
import {
  beginDesktopConfirmation,
  desktopConfirmExpiredPage,
  desktopConfirmPage,
  pairingCode,
  takeDesktopConfirmation,
} from "../auth/desktop-confirm.js";
import { endAllSessions } from "../auth/end-sessions.js";
import {
  exchangeCodes,
  isLoginBinding,
  loginBindingMatches,
  mintExchangeCode,
} from "../auth/exchange-codes.js";
import { removeAndRevokeGoogle } from "../auth/google-grant-revoke.js";
import { desktopHandoffPage, isAllowedNativeScheme } from "../auth/native-handoff.js";
import { LINK_FLOW_PATHS } from "../auth/pending-links.js";
import {
  comparePassword,
  getUserId,
  hashPassword,
  isAdminEmail,
  isDemoAccessEnabled,
  passwordHashNeedsUpgrade,
  registerDevice,
  removeDeviceSession,
  requireAuth,
  sendSessionCheckUnavailable,
  signToken,
  verifyToken,
} from "../auth.js";
import { SubscriptionCancelError } from "../billing/cancel-on-account-deletion.js";
import { requireEntitled } from "../billing/entitlement-guard.js";
import {
  canConnectNewMailAccount,
  mayConnectPrimaryGoogle,
  requireMailLinkStart,
  SECOND_MAIL_ACCOUNT_REFUSAL,
} from "../billing/mail-account-entitlement.js";
import { canSendOwnMail } from "../billing/own-send.js";
import { onNewFree } from "../billing/plan-policy.js";
import { runningTrialEnd } from "../billing/pro-trial.js";
import { startTrialOrReport } from "../billing/pro-trial-start.js";
import { isEntitled, isHardPaywalled, isWebCheckoutAvailable } from "../billing/stripe.js";
import { subscriptionSummary } from "../billing/trial-state.js";
import {
  appleLoginEnabled,
  billCompareOpenTo,
  calendarV2OpenTo,
  chatMailActionsOpenTo,
  clearAdsOpenTo,
  couponKeepOpenTo,
  INIT_SYNC_EMAIL_COUNT,
  kakaoImportOpenTo,
  keyboardTriageOpenTo,
  liquidGlassOpenTo,
  mailAutoTidyOpenTo,
  mailCleanupOpenTo,
  mailNotesOpenTo,
  mailSpamActionsOpenTo,
  mailV2Enabled,
  naverLoginEnabled,
  onboardingV2Enabled,
  peopleHomeOpenTo,
  plansV2OpenTo,
  rulesDslOpenTo,
  schedulingPanelOpenTo,
  senderBlockOpenTo,
  shellV3OpenTo,
  slackOpenTo,
  smartActionsOpenTo,
  teamModeEnabled,
  teamsOpenTo,
  timeZoneTravelPromptOpenTo,
  unifiedHomeEnabled,
  unsubscribeActionsOpenTo,
  vaultExportOpenTo,
  webForwardOpenTo,
} from "../config.js";
import { prisma } from "../db.js";
import { isDatabaseError, withDbRetry } from "../db-retry.js";
import {
  driveProvidersFor,
  filesVisibleFor,
  googleDriveRoutesEnabled,
} from "../drive/drive-scope.js";
import { DRIVE_LINK_STATE_MARKER } from "../drive/providers/google-auth.js";
import { isDueHorizonOpenTo } from "../judge/v3/due-source.js";
import { kakaoImportWayOut } from "../kakao-import/store.js";
import { sendPasswordResetEmail, sendVerificationEmail } from "../mail/email.js";
import { boundedFromValue, extractEmailAddress } from "../mail/email-address.js";
import { syncLinkedInboxesForUser } from "../mail/email-sync.js";
import {
  getAuthedClient,
  getAuthUrl,
  getGoogleConnectionStatus,
  getGoogleUserInfo,
  getLinkCalendarAuthUrl,
  getLinkInboxAuthUrl,
  getLoginAuthUrl,
  getOAuth2Client,
  isGoogleAuthError,
  markGoogleTokenForReconnect,
} from "../mail/gmail.js";
import { mailV3OpenTo } from "../mail/mail-v3-flag.js";
import { failedSendKeptFor } from "../mail/unsent-mail.js";
import { maybeSendWelcomeEmail } from "../notify/welcome-email.js";
import {
  EMAIL_VERIFY_TOKEN_TTL_MS,
  hashOneTimeToken,
  mintOneTimeToken,
} from "../one-time-token.js";
import {
  effectiveTier,
  normalizeTier,
  seatCoversPersonalPlan,
  type Tier,
} from "../org/effective-tier.js";
import { googleSessionFromClient } from "../pim/calendar-providers/google.js";
import { readSyncTimezone, syncPrimaryCalendarWindow } from "../pim/calendar-sync.js";
import { dueDigestOpenTo } from "../pim/due-digest-flag.js";
import { unlinkCalendarAccount } from "../pim/linked-calendar-unlink.js";
import { profilePhotosShownTo } from "../profile-photo/company.js";
import { captureDbFailure, dbFailureFacts, logDbFailure } from "../report-db-failure.js";
import { addressLogTag } from "../security/address-log-tag.js";
import { clientAddress } from "../security/client-address.js";
import {
  clearLoginAttempts,
  loginThrottleRemainingMs,
  recordLoginAttempt,
} from "../security/login-throttle.js";
import {
  PASSWORD_RESET_TOKEN_TTL_MS,
  passwordResetThrottleRemainingMs,
  recordPasswordResetRequest,
  resetLinkIsFresh,
} from "../security/password-reset-throttle.js";
import {
  recordRegisterAttempt,
  registerThrottleRemainingMs,
} from "../security/register-throttle.js";
import { localMinuteOfDay, normalizeTimeZone, normalizeTimeZoneMode } from "../time-zone.js";
import { deleteUserAndAllData } from "../user-deletion.js";
import { isGoogleLinkMarker } from "./google-link-finish.js";
import { handOffAccountLink, linkStartScheme } from "./link-handoff.js";

// Moved to auth/native-handoff.ts (shared with the account-link handoff);
// re-exported so routes/social-auth.ts and the tests keep importing them here.
export { desktopHandoffPage, isAllowedNativeScheme };

/// Desktop sign-in nonce state, shared with routes/social-auth.ts so the
/// Apple/Naver desktop legs park/relay into the same map the
/// /desktop-token/:nonce poller reads. Module-level: single registration.
/// The browser's last page of a desktop sign-in parked for the app's poller.
export const DESKTOP_LOGIN_DONE_PAGE = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Klorn Login</title>
<style>body{font-family:system-ui;background:#0a0a0a;color:#e5e7eb;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.box{text-align:center;padding:40px}.ok{font-size:48px;margin-bottom:16px}.t{font-size:14px;color:#9ca3af;margin-top:12px}</style>
</head><body><div class="box"><div class="ok">\u2713</div><h2>Login Successful</h2>
<p class="t">Return to the Klorn desktop app.<br>You can close this tab.</p>
</div></body></html>`;

export const desktopLoginTokens = new Map<
  string,
  { jwt?: string; expiresAt: number; challenge?: string; relayed?: boolean }
>();

const authHeaderSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    authorization: { type: "string" },
  },
} as const;

/**
 * Server-side constant — not user-controlled.
 * getUserId() extracts from a verified JWT; this comparison is safe.
 */
const DEMO_USER_ID = "demo-user";

// Exported for the Apple/Naver social-login path (auth/social-login.ts),
// which must mirror this guard exactly.
export function isDemoUser(userId: string): boolean {
  return userId === DEMO_USER_ID;
}

/**
 * The email field of an auth body. Fastify's default ajv runs with
 * coerceTypes: "array", so `type: "string"` alone turns `123` or `true` into
 * "123" / "true" and the route ran on it (register created an account named
 * "12345"). The pattern is what refuses a coerced scalar: one "@" between
 * runs of non-space characters. Surrounding whitespace is allowed because the
 * handlers trim (normalizeEmail), and a dotless domain because a self-hosted
 * deployment may use one. Linear: the classes on each side of every
 * quantifier are disjoint.
 */
const authEmailSchema = {
  type: "string",
  minLength: 3,
  maxLength: 320,
  pattern: "^\\s*[^\\s@]+@[^\\s@]+\\s*$",
} as const;

/** The 400 a malformed email field answers, in place of ajv's pattern text. */
const INVALID_EMAIL_MESSAGE = "Enter a valid email address";

/**
 * Route schemaErrorFormatter for the bodies that carry authEmailSchema. An
 * error on the email field reads as a sentence a client can show (the mobile
 * app shows a register 400's text as is) rather than "must match pattern"
 * with the regex. Any other error keeps Fastify's default text
 * (`body must have required property 'email'`).
 */
function authBodyErrorFormatter(errors: FastifySchemaValidationError[], dataVar: string): Error {
  if (errors.some((e) => e.instancePath === "/email")) return new Error(INVALID_EMAIL_MESSAGE);
  return new Error(errors.map((e) => `${dataVar}${e.instancePath} ${e.message}`).join(", "));
}

const registerBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["email", "password"],
  properties: {
    email: authEmailSchema,
    password: { type: "string", minLength: 1, maxLength: 200 },
    name: { type: "string", minLength: 1, maxLength: 120 },
    // First-touch inflow attribution the login surface captured. 300 mirrors
    // the client's own cap (lib/attribution.ts TOTAL_MAX); the value is
    // client-supplied, so the column must not inherit an arbitrary length.
    attribution: { type: "string", minLength: 1, maxLength: 300 },
  },
} as const;

const loginBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["email", "password"],
  properties: {
    email: authEmailSchema,
    password: { type: "string", minLength: 1, maxLength: 200 },
  },
} as const;

const updateProfileBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
  },
} as const;

const changePasswordBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["currentPassword", "newPassword"],
  properties: {
    currentPassword: { type: "string", minLength: 1, maxLength: 200 },
    newPassword: { type: "string", minLength: 1, maxLength: 200 },
  },
} as const;

const setPasswordBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["newPassword"],
  properties: {
    newPassword: { type: "string", minLength: 1, maxLength: 200 },
  },
} as const;

const tokenQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["token"],
  properties: {
    token: { type: "string", minLength: 1, maxLength: 500 },
  },
} as const;

const desktopNonceQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    challenge: { type: "string", maxLength: 500 },
  },
} as const;

const googleLoginQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    source: { type: "string", maxLength: 500 },
    nonce: { type: "string", maxLength: 500 },
    appScheme: { type: "string", maxLength: 500 },
    // Rides the signed state to the callback — Google is the path most people
    // take, so attribution that skipped it would report almost nothing.
    attr: { type: "string", maxLength: 300 },
    // Web sign-in only: the browser's login binding (auth/exchange-codes.ts).
    lb: { type: "string", maxLength: 64 },
  },
} as const;

// OAuth authorization codes routinely exceed 500 chars (Azure AD ~800), so the
// callback params get 2048 instead of the blanket 500 used elsewhere.
const googleCallbackQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    code: { type: "string", maxLength: 2048 },
    state: { type: "string", maxLength: 2048 },
    error: { type: "string", maxLength: 2048 },
  },
} as const;

const forgotPasswordBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["email"],
  properties: {
    email: authEmailSchema,
  },
} as const;

const resetPasswordBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["token", "newPassword"],
  properties: {
    token: { type: "string", minLength: 1, maxLength: 500 },
    newPassword: { type: "string", minLength: 1, maxLength: 200 },
  },
} as const;

// Users whose legacy password hash is being upgraded in the background right
// now (login route). Caps the fire-and-forget cost-12 rehash at one per user
// so concurrent valid-credential logins can't stack bcrypt work on the loop.
const rehashInFlight = new Set<string>();

// Exported for auth/social-login.ts — the Apple/Naver path must normalize
// exactly like every email/password and Google path here.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function hasMeaningfulText(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isLoginBriefingDue(
  briefingTime: string | null | undefined,
  timeZone: string | null | undefined,
): boolean {
  const match = /^(\d{2}):(\d{2})$/.exec(briefingTime || "");
  if (!match) return false;
  const targetMinutes = Number(match[1]) * 60 + Number(match[2]);
  return localMinuteOfDay(new Date(), normalizeTimeZone(timeZone)) >= targetMinutes;
}

/**
 * Decide-and-run body of triggerDueLoginBriefing (exported for tests).
 *
 * Regular users only get the login catch-up once their configured briefing
 * time has passed. D0 exception: a user with ZERO briefings ever (no Note row
 * with a dayKey — the daily-briefing marker) gets their FIRST briefing
 * immediately instead of waiting for tomorrow's slot. Delivery itself stays
 * capped at once per local day by the (userId, dayKey) unique inside
 * createDailyBriefingDelivery, so this exception can never double-send.
 */
export async function runLoginBriefingCatchUp(userId: string): Promise<void> {
  const config = await prisma.automationConfig.upsert({
    where: { userId },
    create: { userId },
    update: {},
  });
  if (!config.dailyBriefing) return;
  if (!isLoginBriefingDue(config.briefingTime, config.timezone)) {
    // Weekly signal reports also stamp dayKey ("YYYY-Www"), so the briefing
    // marker must be the title, not dayKey existence (briefing-status.ts idiom).
    const everBriefed = await prisma.note.findFirst({
      where: { userId, dayKey: { not: null }, title: { startsWith: "Daily Briefing" } },
      select: { id: true },
    });
    if (everBriefed) return; // not day zero — respect the schedule
  }
  const { createDailyBriefingDelivery } = await import("../pim/briefing.js");
  await createDailyBriefingDelivery(userId);
}

export function triggerDueLoginBriefing(userId: string, delayMs = 0): void {
  const timer = setTimeout(() => {
    runLoginBriefingCatchUp(userId).catch((err) => {
      logDbFailure("[AUTH] Login briefing catch-up failed", err, { ids: { userId } });
    });
  }, delayMs);
  timer.unref?.();
}

/**
 * The plan /me reports as effective: the user's own, or a Klorn Teams seat
 * derived from membership (org/effective-tier.ts, never written to
 * User.plan). A failed seat lookup falls back to the user's own plan instead
 * of failing the session bootstrap.
 */
export async function effectiveTierOrOwnPlan(userId: string, plan: string): Promise<Tier> {
  try {
    return await withDbRetry(() => effectiveTier({ id: userId, plan }), {
      label: "me.effective_tier",
    });
  } catch (err) {
    captureDbFailure("[AUTH] effective tier lookup failed", err, {
      tags: { scope: "auth.me.effective-tier" },
      extra: { userId },
    });
    return normalizeTier(plan);
  }
}

/**
 * Replace the user's reset link with a new one and mail it. Only the hash is
 * stored (one-time-token.ts); the raw token exists only in the mail.
 *
 * The swap is compare-and-swap on the link the caller read, so of two
 * concurrent requests (a double submit) only one replaces it and mails. When
 * the mail does not go out, nobody holds the new token: the previous link is
 * put back (only while the new one is still the stored one), so a failed send
 * neither kills a link already mailed nor holds off a retry as "fresh".
 */
async function issueResetLink(
  user: { id: string; resetToken: string | null; resetTokenExp: Date | null },
  normalizedEmail: string,
): Promise<void> {
  const { token: rawResetToken, tokenHash: resetTokenHash } = mintOneTimeToken();
  const resetTokenExp = new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS);
  const claimed = await prisma.user.updateMany({
    where: { id: user.id, resetToken: user.resetToken },
    data: { resetToken: resetTokenHash, resetTokenExp },
  });
  if (claimed.count === 0) return;

  const sent = await sendPasswordResetEmail(normalizedEmail, rawResetToken);
  if (sent) return;
  await prisma.user.updateMany({
    where: { id: user.id, resetToken: resetTokenHash },
    data: { resetToken: user.resetToken, resetTokenExp: user.resetTokenExp },
  });
}

/**
 * The 429 for a per-account lock (login-throttle.ts, register-throttle.ts):
 * the `{ error: "Rate limit exceeded, retry in …" }` shape the central error
 * handler renders for the per-IP limiter (the time here is whole minutes, and
 * only `retry-after` is set). It depends on the address's attempts alone, so
 * a lock never tells an address with an account from one without.
 */
function sendAccountThrottled(reply: FastifyReply, remainingMs: number) {
  const retryAfterSec = Math.ceil(remainingMs / 1000);
  const retryAfterMin = Math.ceil(retryAfterSec / 60);
  return reply
    .code(429)
    .header("retry-after", String(retryAfterSec))
    .send({
      error: `Rate limit exceeded, retry in ${retryAfterMin} minute${retryAfterMin === 1 ? "" : "s"}`,
    });
}

export function authRoutes(app: FastifyInstance) {
  // GET /api/auth/signup-status — Public probe so the login UI can hide the
  // sign-up tab when BETA_GATE_ENABLED is on. Returning a boolean keeps the
  // surface minimal — clients should not need to know the reason; they just
  // route to /early-access instead of /login when sign-ups are closed.
  app.get("/signup-status", async () => {
    const open = process.env.BETA_GATE_ENABLED !== "true";
    return { open };
  });

  // GET /api/auth/providers — Public probe so the login UI renders exactly the
  // sign-in buttons this deployment supports (signup-status precedent: values
  // only, never raw env). Google is always on; Apple/Naver appear once their
  // OFF-by-default flags flip (config.ts) — while dark they are also absent
  // here, so the login page is unchanged and nothing advertises the cloaked
  // /api/auth/apple|naver routes. Contract: AuthProvidersResponse.
  app.get("/providers", async () => {
    const providers = [
      { id: "google" },
      ...(appleLoginEnabled() ? [{ id: "apple" }] : []),
      ...(naverLoginEnabled() ? [{ id: "naver" }] : []),
    ];
    return { providers };
  });

  // POST /api/auth/register — Create account
  app.post(
    "/register",
    {
      schema: { body: registerBodySchema },
      schemaErrorFormatter: authBodyErrorFormatter,
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const { email, password, name, attribution } = request.body as {
        email: string;
        password: string;
        name?: string;
        attribution?: string;
      };
      const normalizedEmail = normalizeEmail(email);
      const normalizedName = hasMeaningfulText(name) ? name.trim() : undefined;

      if (!hasMeaningfulText(normalizedEmail) || !hasMeaningfulText(password)) {
        return reply.code(400).send({ error: "Email and password required" });
      }
      if (password.length < 8) {
        return reply.code(400).send({ error: "Password must be at least 8 characters" });
      }
      if (name !== undefined && !hasMeaningfulText(name)) {
        return reply.code(400).send({ error: "Name cannot be empty" });
      }

      // Beta gate: when BETA_GATE_ENABLED=true, registration is restricted to
      // waitlist entries that an admin has approved. Approval only opens the
      // door: every new account starts on FREE (the schema default), and Pro
      // comes from a paid subscription or an admin (founder decision
      // 2026-10-24, guarded by signup-plan-guard.test.ts).
      const betaGateEnabled = process.env.BETA_GATE_ENABLED === "true";
      const waitlistEntry = betaGateEnabled
        ? await prisma.waitlist.findUnique({
            where: { email: normalizedEmail },
            select: { status: true },
          })
        : null;
      if (betaGateEnabled && waitlistEntry?.status !== "APPROVED") {
        return reply.code(403).send({
          error: "Early access is invite-only. Request access at /early-access.",
        });
      }

      // Per-address window on top of the per-IP limit (register-throttle.ts):
      // checked and recorded with no await between, before the account
      // lookup, for every address alike, so the lock is no existence oracle of
      // its own. After the beta gate: an attempt it refuses is not counted.
      const registerThrottleMs = registerThrottleRemainingMs(normalizedEmail);
      if (registerThrottleMs > 0) {
        request.log.warn(
          { account: addressLogTag(normalizedEmail) },
          "per-address register throttle tripped",
        );
        return sendAccountThrottled(reply, registerThrottleMs);
      }
      recordRegisterAttempt(normalizedEmail);

      const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (existing) {
        return reply.code(409).send({ error: "Email already registered" });
      }

      // Only the hash is stored (one-time-token.ts); the raw token exists
      // only in the verification email.
      const { token: rawVerifyToken, tokenHash: verifyTokenHash } = mintOneTimeToken();
      const verifyTokenExp = new Date(Date.now() + EMAIL_VERIFY_TOKEN_TTL_MS);

      const user = await prisma.user.create({
        data: {
          email: normalizedEmail,
          passwordHash: await hashPassword(password),
          name: normalizedName || normalizedEmail.split("@")[0],
          ...(attribution ? { attribution } : {}),
          verifyToken: verifyTokenHash,
          verifyTokenExp,
        },
      });

      // Send verification email (non-blocking). Never silent: a swallowed
      // failure here strands the user unverified (and so never welcomed), so
      // leave a console signal even though the request still succeeds.
      sendVerificationEmail(normalizedEmail, rawVerifyToken).catch((err) =>
        logDbFailure("[AUTH] verification email failed", err, {
          level: "error",
          ids: { userId: user.id },
        }),
      );

      // Auto-create AutomationConfig with defaults. Fire-and-forget, but never
      // silent: without this row the scheduler never picks the user up, so a
      // failed create must leave a trace (login init-sync also self-heals it).
      prisma.automationConfig
        .create({ data: { userId: user.id } })
        .catch((err) =>
          logDbFailure("[AUTH] automationConfig create failed", err, { ids: { userId: user.id } }),
        );

      const token = signToken({ userId: user.id, email: user.email });

      // Register device session
      const ip = clientAddress(request);
      const ua = request.headers["user-agent"] || "";
      await registerDevice(user.id, token, {
        deviceName: parseDeviceName(ua),
        deviceType: parseDeviceType(ua),
        ipAddress: ip,
      });
      triggerDueLoginBriefing(user.id, 10_000);

      // entitled/paywalled from the effective plan, like /me (a Klorn Teams seat counts).
      const tier = await effectiveTierOrOwnPlan(user.id, user.plan);
      return reply.code(201).send({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          plan: user.plan,
          role: user.role,
          // Include entitled here too (not just /me) so the client paywall guard
          // never sees it undefined at session start and skips the check.
          entitled: isEntitled(tier, user.role),
          // Whether they may send mail they wrote themselves: what requireOwnSend
          // answers on the send routes. FREE_OWN_SEND_ENABLED opens it on Free.
          canSendOwnMail: canSendOwnMail(user.id, tier, user.role),
          // On Free under the new plans: tastes are counted, own key and calendar open.
          newFree: onNewFree({ userId: user.id, plan: tier, role: user.role }),
          // Hard-wall only pure subscriber-only mode; with the usable free tier
          // this is always false so free users get into the app.
          paywalled: isHardPaywalled(tier, user.role),
          // Whether the web (Stripe) checkout can complete (key + PRO price
          // configured). The web paywall disables its subscribe button when
          // false so a native-IAP-only launch never shows a dead button.
          webCheckoutAvailable: isWebCheckoutAvailable(),
          // UNIFIED_HOME, here as well as on /me: a password sign-in routes to
          // the home before /me is ever read, so it needs the flag to land
          // on Today rather than the legacy home.
          unifiedHome: unifiedHomeEnabled(),
          // ONBOARDING_V2, for the same reason: a fresh registration reaches
          // /onboarding on this user object, before /me is read.
          onboardingV2: onboardingV2Enabled(),
        },
      });
    },
  );

  // POST /api/auth/login — Sign in
  app.post(
    "/login",
    {
      schema: { body: loginBodySchema },
      schemaErrorFormatter: authBodyErrorFormatter,
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const { email, password } = request.body as { email: string; password: string };
      const normalizedEmail = normalizeEmail(email);

      if (!hasMeaningfulText(normalizedEmail) || !hasMeaningfulText(password)) {
        return reply.code(400).send({ error: "Email and password required" });
      }

      // Per-account window on top of the per-IP limit: a distributed brute
      // force rotating IPs still hits this. The check and the attempt record
      // run back-to-back with no await between them, so a concurrent wave
      // cannot slip past the threshold on a stale count. The 429 body matches
      // what the central error handler renders for the per-IP limiter
      // ({ error: <message> }) so the lockout is not an account-existence
      // oracle, and each locked attempt is logged for lockout-DoS detection
      // (the address as a keyed tag: a plain hash of it could be checked
      // against a list of guessed addresses).
      const throttleRemainingMs = loginThrottleRemainingMs(normalizedEmail);
      if (throttleRemainingMs > 0) {
        request.log.warn(
          { account: addressLogTag(normalizedEmail) },
          "per-account login throttle tripped",
        );
        return sendAccountThrottled(reply, throttleRemainingMs);
      }
      recordLoginAttempt(normalizedEmail);

      const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      if (!user?.passwordHash) {
        return reply.code(401).send({ error: "Invalid email or password" });
      }

      // The seeded demo account has a public, fixed password ("demo"). Outside an
      // explicitly demo-enabled non-prod environment it must never be a login
      // target — treat it as invalid credentials (no existence oracle). Defense
      // in depth alongside ensureDemoUser no longer seeding it in prod: this also
      // closes any demo row left over from an earlier build.
      if (isDemoUser(user.id) && !isDemoAccessEnabled()) {
        return reply.code(401).send({ error: "Invalid email or password" });
      }

      const valid = await comparePassword(password, user.passwordHash);
      if (!valid) {
        return reply.code(401).send({ error: "Invalid email or password" });
      }

      clearLoginAttempts(normalizedEmail);

      // Transparent hash upgrade (legacy cost 10 → BCRYPT_COST): rehash with
      // the just-verified password. Fire-and-forget so sign-in never waits on
      // the ~4x-cost hash, and CAS-guarded on the exact verified hash so a
      // concurrent password change is never clobbered (same updateMany idiom
      // as change-password). No sessionsInvalidatedAt — the password itself
      // is unchanged, so nothing gets revoked. The in-flight set caps the
      // background hash at 1 per user, so concurrent valid-credential logins
      // across IPs can't stack cost-12 hashes on the event loop. Known edge,
      // accepted: a change-password racing the rehash window can lose its CAS
      // and see a spurious 409 "changed elsewhere" — retry succeeds.
      if (passwordHashNeedsUpgrade(user.passwordHash) && !rehashInFlight.has(user.id)) {
        rehashInFlight.add(user.id);
        const verifiedHash = user.passwordHash;
        hashPassword(password)
          .then((newHash) =>
            prisma.user.updateMany({
              where: { id: user.id, passwordHash: verifiedHash },
              data: { passwordHash: newHash },
            }),
          )
          .catch((err) =>
            captureDbFailure("[AUTH] password rehash failed", err, {
              tags: { scope: "auth.rehash" },
              extra: { userId: user.id },
            }),
          )
          .finally(() => rehashInFlight.delete(user.id));
      }
      const token = signToken({ userId: user.id, email: user.email });

      // Register device session
      const ip = clientAddress(request);
      const ua = request.headers["user-agent"] || "";
      await registerDevice(user.id, token, {
        deviceName: parseDeviceName(ua),
        deviceType: parseDeviceType(ua),
        ipAddress: ip,
      });

      // entitled/paywalled from the effective plan, like /me (a Klorn Teams seat counts).
      const tier = await effectiveTierOrOwnPlan(user.id, user.plan);
      return reply.send({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          plan: user.plan,
          role: user.role,
          // Include entitled here too (not just /me) so the client paywall guard
          // never sees it undefined at session start and skips the check.
          entitled: isEntitled(tier, user.role),
          // Whether they may send mail they wrote themselves: what requireOwnSend
          // answers on the send routes. FREE_OWN_SEND_ENABLED opens it on Free.
          canSendOwnMail: canSendOwnMail(user.id, tier, user.role),
          // On Free under the new plans: tastes are counted, own key and calendar open.
          newFree: onNewFree({ userId: user.id, plan: tier, role: user.role }),
          // Hard-wall only pure subscriber-only mode; with the usable free tier
          // this is always false so free users get into the app.
          paywalled: isHardPaywalled(tier, user.role),
          // Whether the web (Stripe) checkout can complete (key + PRO price
          // configured). The web paywall disables its subscribe button when
          // false so a native-IAP-only launch never shows a dead button.
          webCheckoutAvailable: isWebCheckoutAvailable(),
          // UNIFIED_HOME, here as well as on /me: a password sign-in routes to
          // the home before /me is ever read, so it needs the flag to land
          // on Today rather than the legacy home.
          unifiedHome: unifiedHomeEnabled(),
          // ONBOARDING_V2, for the same reason: a fresh registration reaches
          // /onboarding on this user object, before /me is read.
          onboardingV2: onboardingV2Enabled(),
        },
      });
    },
  );

  // GET /api/auth/me — Get current user
  // requireAuth has already judged the token. Whatever fails after it is ours,
  // never a 401: that signs the client out over a database blip.
  app.get("/me", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    try {
      // Every page of the web app waits for this answer, so the reads that need
      // only the user id go out together.
      const [user, googleStatus, linkedInboxCount, importWayOut] = await Promise.all([
        withDbRetry(
          () =>
            prisma.user.findUnique({
              where: { id: userId },
              // The user's timezone lives on AutomationConfig (User has no such column).
              include: { automationConfig: { select: { timezone: true, timezoneMode: true } } },
            }),
          { label: "me.user" },
        ),
        withDbRetry(() => getGoogleConnectionStatus(userId), { label: "me.google_status" }),
        // Any non-primary mail source (linked Google inbox, Naver/iCloud IMAP)
        // also counts as "has mail" — see hasAnyMailSource below.
        withDbRetry(() => prisma.linkedInboxAccount.count({ where: { userId } }), {
          label: "me.linked_inbox_count",
        }),
        kakaoImportWayOut(userId),
      ]);
      if (!user) return reply.code(404).send({ error: "User not found" });

      // Keep an ADMIN_EMAILS operator's DB role in sync. Admin-ness was split:
      // ADMIN_EMAILS granted admin ROUTES, but feature gates (planHasFeature,
      // isEntitled) read User.role — which stayed "USER", so an env-admin was
      // silently gated as a free user (e.g. multi-inbox sync skipped). Promote
      // once on session bootstrap so User.role is the single source of truth.
      // Only promote a VERIFIED account: a self-serve unverified row on an
      // ADMIN_EMAILS address (pre-registration) must not auto-escalate to ADMIN
      // before the real owner proves ownership (security audit 2026-07-21).
      if (user.role !== "ADMIN" && user.emailVerified && isAdminEmail(user.email, user.id)) {
        await prisma.user
          .update({ where: { id: user.id }, data: { role: "ADMIN" } })
          .catch((err) => {
            logDbFailure("[AUTH] Failed to promote ADMIN_EMAILS user to role ADMIN", err, {
              level: "error",
              ids: { userId: user.id },
            });
            captureDbFailure("[AUTH] Failed to promote ADMIN_EMAILS user to role ADMIN", err, {
              tags: { scope: "auth.admin-promote", userId: user.id },
            });
          });
        user.role = "ADMIN";
      }

      // The plan the user actually gets: their own, or a Klorn Teams seat
      // derived from membership (org/effective-tier.ts, never written to
      // User.plan). No query while TEAMS_ENABLED is closed to the user.
      // The one trial of Pro starts here, when its owner opens Klorn; nothing while
      // PRO_TRIAL_ENABLED is closed to the user.
      user.proTrialEndsAt = await startTrialOrReport(user);
      const tier = await effectiveTierOrOwnPlan(user.id, user.plan);
      // No query while PROFILE_PHOTOS_ENABLED is closed to the user.
      const photosShown = await profilePhotosShownTo(user.id);

      return reply.send({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          plan: user.plan,
          role: user.role,
          // Whether the user may use paid features (active sub / trial / comped
          // / admin). Gates Pro-only capabilities. Always true while
          // PAYWALL_ENABLED is off, so nothing gates pre-launch.
          entitled: isEntitled(tier, user.role),
          // Whether they may send mail they wrote themselves: what requireOwnSend
          // answers on the send routes. FREE_OWN_SEND_ENABLED opens it on Free.
          canSendOwnMail: canSendOwnMail(user.id, tier, user.role),
          // On Free under the new plans: tastes are counted, own key and calendar open.
          newFree: onNewFree({ userId: user.id, plan: tier, role: user.role }),
          // The plans of 31 Dec 2026 are open to the user: their prices and words show.
          plansV2: plansV2OpenTo(user.id),
          // Same answer as `plan` unless a Klorn Teams seat raises it.
          effectiveTier: tier,
          // A team seat already covers this user's own paid Pro, which still
          // renews: Settings → Billing says so next to the personal cancel.
          // Klorn never cancels it (org/effective-tier.ts).
          teamSeatCoversPersonalPlan: seatCoversPersonalPlan(user.plan, tier, user),
          // Whether to hard-wall the app on entry (pure subscriber-only mode).
          // Always false with the usable free tier — free users get in and are
          // bounded by the free daily cost cap instead.
          paywalled: isHardPaywalled(tier, user.role),
          // Whether the web (Stripe) checkout can complete (key + PRO price
          // configured). The web paywall disables its subscribe button when
          // false so a native-IAP-only launch never shows a dead button.
          webCheckoutAvailable: isWebCheckoutAvailable(),
          // The personal Paddle subscription — status, trial end, whether it
          // renews — for the trial-ending banner and the onboarding plan line
          // (billing/trial-state.ts). Null when there has never been one.
          subscription: subscriptionSummary(user),
          // The trial of Pro without a card, while it runs (billing/pro-trial.ts).
          proTrialEndsAt: (tier === "PRO" && runningTrialEnd(user)?.toISOString()) || null,
          // Stored IANA timezone (AutomationConfig.timezone, default
          // "Asia/Seoul"), the same zone the server's briefing/receipt days
          // use. Surfaced so the web client renders calendar/briefing times in
          // the user's intended zone instead of the browser default (which can
          // disagree — e.g., iOS PWA falling back to UTC).
          timezone: normalizeTimeZone(user.automationConfig?.timezone),
          // "AUTO" (no saved choice) tells the client to render in the device
          // zone and sync it here; "MANUAL" pins `timezone` above.
          timezoneMode: normalizeTimeZoneMode(user.automationConfig?.timezoneMode),
          googleConnected: googleStatus.connected,
          googleNeedsReconnect: googleStatus.needsReconnect,
          // Whether ANY mail source is attached — the primary Google grant or
          // a linked/IMAP inbox. The web AuthGuard keys its onboarding
          // redirect on this instead of googleConnected alone, so an
          // Apple/Naver-login user who connected Naver IMAP is not bounced
          // out of the app forever.
          hasAnyMailSource: googleStatus.connected || linkedInboxCount > 0,
          // Server-driven client flag (KEYBOARD_TRIAGE, cohort-aware; productization plan P4):
          // the web turns its hotkey registry, shortcut sheet and optimistic
          // lane moves on only when this is true. An older client ignores it.
          keyboardTriage: keyboardTriageOpenTo(user.id),
          // Server-driven client flag (MAIL_V2, productization plan P5): the
          // web renders /email as the lane-first list only when this is true.
          mailV2: mailV2Enabled(),
          // Server-driven client flag (MAIL_V3, cohort-aware; redesign 2026-12 mail.md
          // §12 W1–W4): the web renders Mail's compact rows, lane switcher, Brief
          // and the From / undo-send compose only when this is true — the same
          // answer the MAIL_V3 routes give this user.
          mailV3: mailV3OpenTo(user.id),
          // Server-driven client flag (WEB_FORWARD_ENABLED): Settings lists the
          // Forward key only when this is true. The button itself follows each
          // mail's own `canForward`.
          webForward: webForwardOpenTo(user.id),
          // Mails that could not be sent stay on Home (FAILED_SEND_KEPT_ENABLED).
          failedSendKept: failedSendKeptFor(user.id),
          // Server-driven client flag (UNIFIED_HOME, productization plan P6):
          // the web makes Today the home and switches to the unified nav only
          // when this is true.
          unifiedHome: unifiedHomeEnabled(),
          // Server-driven client flag (ONBOARDING_V2, productization plan P8):
          // the web renders /onboarding as the multi-provider first run only
          // when this is true.
          onboardingV2: onboardingV2Enabled(),
          // Server-driven client flag (productization plan P12, FD-7): the
          // Files tab and Today's recent files show only while the drive is on
          // and at least one of its sources is (DRIVE_ENABLED plus a
          // connector's own flag), the same switch every drive reader honours.
          files: filesVisibleFor(user.id),
          // Server-driven client flag (TEAM_MODE_ENABLED, P12): the web offers
          // "When is everyone free?" only when this is true and the user has a
          // saved team. /api/teams answers 403 TEAM_REQUIRED while it is off.
          teamMode: teamModeEnabled(),
          // Server-driven client flag (SMART_ACTIONS_ENABLED, cohort-aware): the
          // web shows the briefing picks' and the reader's "Draft reply" / "Add
          // to calendar" only when this is true — the same answer the
          // /api/smart-actions routes give this user.
          smartActions: smartActionsOpenTo(user.id),
          // Server-driven client flag (DUE_DIGEST, cohort-aware): the web shows
          // Today's "Due soon" group only when this is true — the same answer
          // the /api/commitments/due-soon routes give this user.
          dueDigest: dueDigestOpenTo(user.id),
          // Server-driven client flag (DUE_HORIZON, cohort-aware): with MAIL_V3 the
          // web and the Mac show each mail's D-n chip and the reader's deadline
          // line — the same answer that adds the deadline fields to the v3 blocks.
          dueHorizon: isDueHorizonOpenTo(user.id),
          // Server-driven client flag (TEAMS_ENABLED, cohort-aware): the web
          // shows the organization pages only when this is true — the same
          // answer the /api/orgs routes give this user.
          teams: teamsOpenTo(user.id),
          // Server-driven client flag (TIME_ZONE_TRAVEL_PROMPT, cohort-aware):
          // the web offers "Use device time zone" to a pinned (MANUAL) account
          // whose device reports another zone only when this is true.
          timeZoneTravelPrompt: timeZoneTravelPromptOpenTo(user.id),
          // Server-driven client flag (VAULT_EXPORT_ENABLED, cohort-aware): the
          // web offers "Export as markdown" in Settings only when this is true
          // — the same answer GET /api/user/me/vault/export gives this user.
          vaultExport: vaultExportOpenTo(user.id),
          // Server-driven client flag (RULES_DSL_ENABLED, cohort-aware): the
          // web shows the rules text editor in Settings → Lanes only when this
          // is true — the same answer the /api/email/rules/dsl routes give.
          rulesDsl: rulesDslOpenTo(user.id),
          // Server-driven client flags (MAIL_CLEANUP_ENABLED and
          // MAIL_SPAM_ACTIONS_ENABLED, cohort-aware): the web shows the new
          // clean-up actions, and Report spam / Not spam, only when these are
          // true — the same answers the /api/email/actions routes give.
          mailCleanup: mailCleanupOpenTo(user.id),
          mailSpamActions: mailSpamActionsOpenTo(user.id),
          // PLANS_V2_ENABLED with MAIL_CLEANUP_ENABLED: "Clear all advertising" in
          // Mail and on Home, as /api/email/actions/ads answers.
          clearAds: clearAdsOpenTo(user.id),
          // Server-driven client flag (SENDER_BLOCK_ENABLED with the two above,
          // cohort-aware): the web shows "Block sender…" and Settings →
          // Blocked senders only when this is true — the same answer the
          // /api/email/senders/blocks routes give.
          senderBlock: senderBlockOpenTo(user.id),
          // MAIL_AUTO_TIDY_ENABLED: the web shows the auto-delete switches and
          // questions only when this is true, as /api/email/tidy answers.
          mailAutoTidy: mailAutoTidyOpenTo(user.id),
          // Klorn's own line above an open mail (GET /api/email/:id/notes): the web
          // asks for it only when this is true, as the route answers.
          mailNotes: mailNotesOpenTo(user.id),
          // COUPON_KEEP_ENABLED: Home shows the kept coupons, as /api/coupons answers.
          couponKeep: couponKeepOpenTo(user.id),
          // BILL_COMPARE_ENABLED: Home shows the higher bills, as /api/bills answers.
          billCompare: billCompareOpenTo(user.id),
          // Server-driven client flag (MAIL_CLEANUP_ENABLED and
          // LIST_UNSUBSCRIBE_ALL_PROVIDERS, cohort-aware): the web confirms an
          // unsubscribe with "also archive existing mail" and offers the
          // Subscriptions multi-select only when this is true — the same answer
          // the /api/email/senders routes give this user.
          unsubscribeActions: unsubscribeActionsOpenTo(user.id),
          // Server-driven client flag (CHAT_MAIL_ACTIONS_ENABLED with
          // MAIL_CLEANUP_ENABLED, cohort-aware): the assistant may propose mail
          // clean-ups as confirm cards — the same answer the
          // /api/chat/mail-plans routes give this user.
          chatMailActions: chatMailActionsOpenTo(user.id),
          // Server-driven client flag (SLACK_ENABLED, cohort-aware): the web
          // shows the Slack panel in Settings → Integrations only when this
          // is true — the same answer the /api/slack routes give this user.
          slack: slackOpenTo(user.id),
          // Server-driven client flag (KAKAO_IMPORT_ENABLED, cohort-aware): the
          // web shows the KakaoTalk import panel in Settings → Integrations
          // only when this is true — the same answer /api/kakao-import gives.
          kakaoImport: kakaoImportOpenTo(user.id),
          // True when the import is closed to this user but they still own an
          // import: Settings then shows the list and delete only, the routes'
          // way out (routes/kakao-import.ts), so a closed flag traps no chat.
          kakaoImportWayOut: importWayOut,
          // Server-driven client flag (SHELL_V3 on top of UNIFIED_HOME,
          // cohort-aware): the web, Windows and Mac shells switch to the v3
          // nav, the Assistant panel and Today's "Needs you" only when this is
          // true — the same answer GET /api/today/needs-you gives this user.
          shellV3: shellV3OpenTo(user.id),
          // Server-driven client flag (PEOPLE_HOME on top of SHELL_V3,
          // cohort-aware): the web and Windows shells switch to the people-first
          // home only when this is true — the same answer the answer-choices
          // and caution routes give this user.
          peopleHome: peopleHomeOpenTo(user.id),
          // LIQUID_GLASS on top of PEOPLE_HOME, cohort-aware: looks only.
          liquidGlass: liquidGlassOpenTo(user.id),
          // PROFILE_PHOTOS_ENABLED for people of a company on the team plan
          // (profile-photo/company.ts): Settings offers the photo, and senders'
          // photos are asked for.
          profilePhotos: photosShown,
          // Server-driven client flags (CALENDAR_V2 / SCHEDULING_PANEL,
          // cohort-aware): the web shows the week grid, calendars rail and event
          // composer, and the Find a time / Schedule panels, only when these are
          // true — the same answers the /api/calendar v2 routes give this user.
          calendarV2: calendarV2OpenTo(user.id),
          schedulingPanel: schedulingPanelOpenTo(user.id),
        },
      });
    } catch (err) {
      if (isDatabaseError(err)) return sendSessionCheckUnavailable(request, reply, err);
      // Our own fault: a retry would not help, so no 503.
      request.log.error({ failure: dbFailureFacts(err) }, "GET /api/auth/me failed");
      captureDbFailure("[AUTH] GET /me failed", err, { tags: { scope: "auth.me" } });
      return reply.code(500).send({ error: "Internal server error" });
    }
  });

  // PATCH /api/auth/me — Update profile
  app.patch(
    "/me",
    { preHandler: requireAuth, schema: { body: updateProfileBodySchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      if (isDemoUser(userId)) {
        return reply.code(403).send({ error: "Demo user cannot update profile" });
      }

      const { name } = request.body as { name?: string };
      if (name !== undefined && !hasMeaningfulText(name)) {
        return reply.code(400).send({ error: "Name cannot be empty" });
      }
      const user = await prisma.user.update({
        where: { id: userId },
        data: { ...(name !== undefined && { name: name.trim() }) },
      });

      // entitled/paywalled from the effective plan, like /me (a Klorn Teams seat counts).
      const tier = await effectiveTierOrOwnPlan(user.id, user.plan);
      return reply.send({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          plan: user.plan,
          role: user.role,
          // Include entitled here too (not just /me) so the client paywall guard
          // never sees it undefined at session start and skips the check.
          entitled: isEntitled(tier, user.role),
          // Whether they may send mail they wrote themselves: what requireOwnSend
          // answers on the send routes. FREE_OWN_SEND_ENABLED opens it on Free.
          canSendOwnMail: canSendOwnMail(user.id, tier, user.role),
          // On Free under the new plans: tastes are counted, own key and calendar open.
          newFree: onNewFree({ userId: user.id, plan: tier, role: user.role }),
          // Hard-wall only pure subscriber-only mode; with the usable free tier
          // this is always false so free users get into the app.
          paywalled: isHardPaywalled(tier, user.role),
          // Whether the web (Stripe) checkout can complete (key + PRO price
          // configured). The web paywall disables its subscribe button when
          // false so a native-IAP-only launch never shows a dead button.
          webCheckoutAvailable: isWebCheckoutAvailable(),
          // UNIFIED_HOME: a client that replaces its user with this response
          // must not lose the home it was told at sign-in.
          unifiedHome: unifiedHomeEnabled(),
          onboardingV2: onboardingV2Enabled(),
        },
      });
    },
  );

  // POST /api/auth/change-password — Change password
  app.post(
    "/change-password",
    {
      preHandler: requireAuth,
      schema: { headers: authHeaderSchema, body: changePasswordBodySchema },
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (isDemoUser(userId)) {
        return reply.code(403).send({ error: "Demo user cannot change password" });
      }

      const { currentPassword, newPassword } = request.body as {
        currentPassword: string;
        newPassword: string;
      };

      if (!hasMeaningfulText(currentPassword) || !hasMeaningfulText(newPassword)) {
        return reply.code(400).send({ error: "Current and new password required" });
      }
      if (newPassword.length < 8) {
        return reply.code(400).send({ error: "New password must be at least 8 characters" });
      }

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user?.passwordHash) {
        return reply.code(400).send({ error: "No password set" });
      }

      const valid = await comparePassword(currentPassword, user.passwordHash);
      if (!valid) {
        return reply.code(401).send({ error: "Current password is incorrect" });
      }

      // Compare-and-swap on the exact hash we validated against. If a parallel
      // request (reset-password, another change-password, account recovery) has
      // already rewritten the hash, our update affects 0 rows and we reject —
      // otherwise we would silently undo their write with a password the user
      // who just rotated credentials no longer expects.
      const passwordHash = await hashPassword(newPassword);
      const changed = await endAllSessions(userId, async (tx) => {
        const { count } = await tx.user.updateMany({
          where: { id: userId, passwordHash: user.passwordHash },
          // Stamp the session epoch so pre-change JWTs are revoked by the epoch
          // gate (not just the Device table) — same as the reset-password path.
          data: { passwordHash, sessionsInvalidatedAt: new Date() },
        });
        return count > 0;
      });
      if (!changed) {
        return reply
          .code(409)
          .send({ error: "Password was changed elsewhere. Please log in again." });
      }

      // Password change revokes ALL sessions, including the current one. The
      // epoch stamp above already invalidates every pre-change JWT (current
      // token included — its iat predates the new epoch), so "keep the current
      // session" is no longer achievable without re-issuing a token; the safe,
      // standard posture is a full revocation + fresh login on every device.
      // endAllSessions dropped the device rows, push tokens and web push
      // subscriptions with it. The web's 401 handler redirects the current
      // session to login on its next request.

      return reply.send({ success: true });
    },
  );

  // POST /api/auth/set-password — Set password for OAuth users who don't have one
  app.post(
    "/set-password",
    {
      preHandler: requireAuth,
      schema: { headers: authHeaderSchema, body: setPasswordBodySchema },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (isDemoUser(userId)) {
        return reply.code(403).send({ error: "Demo user cannot set password" });
      }

      const { newPassword } = request.body as { newPassword: string };
      if (!hasMeaningfulText(newPassword) || newPassword.length < 8) {
        return reply.code(400).send({ error: "Password must be at least 8 characters" });
      }

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        return reply.code(404).send({ error: "User not found" });
      }
      if (user.passwordHash) {
        return reply
          .code(400)
          .send({ error: "Password already set. Use change-password instead." });
      }

      // Atomic single-use: only set the hash if no other request has already
      // assigned one. Two concurrent set-password calls would otherwise both
      // pass the read-side check and the second writer would silently overwrite
      // the first user's freshly-set password.
      const updated = await prisma.user.updateMany({
        where: { id: userId, passwordHash: null },
        data: { passwordHash: await hashPassword(newPassword) },
      });
      if (updated.count === 0) {
        return reply
          .code(400)
          .send({ error: "Password already set. Use change-password instead." });
      }

      return reply.send({ success: true });
    },
  );

  // GET /api/auth/has-password — Check if user has a password set
  app.get("/has-password", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    return reply.send({ hasPassword: !!user?.passwordHash });
  });

  // In-memory store for desktop login (server-generated nonce → { jwt, expiresAt }).
  // Only nonces generated by /desktop-nonce are accepted — prevents arbitrary polling.
  // `relayed` marks a nonce whose OAuth already completed and whose JWT went to
  // the app by deep link. The entry deliberately outlives that handoff (it just
  // never gains a `jwt`): polling it is the app's only recovery path when the
  // browser refuses the scheme launch, and the flag still burns the nonce for
  // starting a SECOND login.

  // OAuth exchange codes moved to auth/exchange-codes.ts (module-level) so the
  // Apple/Naver callbacks in routes/social-auth.ts mint codes this file's
  // POST /exchange-code endpoint can redeem. Same map, same semantics.

  // GET /api/auth/desktop-nonce — Desktop app must call this FIRST to obtain a
  // server-generated nonce before opening the browser for Google login. Calling
  // /desktop-token with a nonce that was never issued here returns 404, so
  // attackers cannot enumerate or poll for arbitrary nonces.
  app.get(
    "/desktop-nonce",
    { schema: { querystring: desktopNonceQuerySchema } },
    async (request, reply) => {
      // PKCE: the client sends a SHA-256 challenge of a locally-held verifier that
      // never transits the browser/OAuth redirect. Binding token retrieval to that
      // verifier stops anyone who merely observes the nonce (browser history,
      // Referer, or server logs) from stealing the freshly minted session JWT.
      const { challenge } = request.query as { challenge?: string };
      // PKCE is now REQUIRED: every shipped client (desktop 0.4.80015+, mobile
      // native-auth) sends a SHA-256 base64url challenge (43 chars). Refusing a
      // challenge-less mint removes the legacy "no challenge -> skip verifier"
      // path that left an observed nonce redeemable (security audit 2026-07-20,
      // G4 closed). An out-of-date client that omits it is told to update.
      if (typeof challenge !== "string" || challenge.length < 32) {
        return reply
          .code(400)
          .send({ error: "Missing PKCE challenge. Please update your Klorn app." });
      }
      const nonce = crypto.randomBytes(32).toString("hex");
      const expiresAt = Date.now() + 10 * 60 * 1000; // 10 min window for user to complete login
      desktopLoginTokens.set(nonce, { expiresAt, challenge });
      setTimeout(() => desktopLoginTokens.delete(nonce), 10 * 60 * 1000);
      return reply.send({ nonce });
    },
  );

  // GET /api/auth/google/login — Start Google social login flow
  // Desktop flow: call /desktop-nonce first, then open this URL with ?source=desktop&nonce=
  app.get(
    "/google/login",
    { schema: { querystring: googleLoginQuerySchema } },
    async (request, reply) => {
      const { source, nonce, appScheme, attr, lb } = request.query as {
        source?: string;
        nonce?: string;
        appScheme?: string;
        attr?: string;
        lb?: string;
      };
      const isDesktop = source === "desktop" && nonce;
      // A web sign-in must say which browser started it, or its session could
      // be completed in another (login CSRF; auth/exchange-codes.ts). A page
      // loaded before this shipped sends none: back to /login, which loads
      // the current page, and the next attempt works.
      if (!isDesktop && !isLoginBinding(lb)) {
        const webUrl = process.env.WEB_URL || "http://localhost:8001";
        return reply.redirect(`${webUrl}/login?error=session_expired`);
      }
      if (isDesktop) {
        const entry = desktopLoginTokens.get(nonce as string);
        if (!entry || entry.jwt !== undefined || entry.relayed || entry.expiresAt < Date.now()) {
          return reply
            .code(400)
            .send({ error: "Invalid or expired nonce. Call /api/auth/desktop-nonce first." });
        }
      }
      const loginState = signToken(
        {
          userId: isDesktop ? nonce : "__login__",
          email: isDesktop ? "__google_login_desktop__" : "__google_login__",
          // Carry an allowlisted native scheme so the callback can deep-link the
          // token back to the user's own app instead of parking it for polling.
          ...(isDesktop && isAllowedNativeScheme(appScheme) ? { appScheme } : {}),
          ...(!isDesktop ? { lb } : {}),
          ...(attr ? { attr } : {}),
        },
        // Same short replay window as every other OAuth-initiating route — an
        // intercepted state URL must not be honored for the default 7-day
        // token lifetime (security audit 2026-07-20, consistency with link flows).
        "10m",
      );
      const url = getLoginAuthUrl(loginState);
      return reply.redirect(url);
    },
  );

  // POST /api/auth/desktop-confirm — the browser that completed a desktop poll
  // sign-in confirms it; only now is the session parked for the app's poller
  // (auth/desktop-confirm.ts). The confirm form is a plain urlencoded POST, so
  // the parser lives in this route's own scope: every other auth route stays
  // JSON-only, which a cross-site HTML form cannot send.
  app.register(async (scope) => {
    await scope.register(formbody);
    scope.post(
      "/desktop-confirm",
      { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
      async (request, reply) => {
        const { confirm } = (request.body ?? {}) as { confirm?: unknown };
        const pending = takeDesktopConfirmation(confirm);
        const entry = pending ? desktopLoginTokens.get(pending.nonce) : undefined;
        reply.header("Cache-Control", "no-store");
        reply.type("text/html");
        if (
          !pending ||
          !entry ||
          entry.expiresAt < Date.now() ||
          entry.jwt !== undefined ||
          entry.relayed
        ) {
          return reply.code(400).send(desktopConfirmExpiredPage());
        }
        desktopLoginTokens.set(pending.nonce, { ...entry, jwt: pending.jwt });
        return reply.send(DESKTOP_LOGIN_DONE_PAGE);
      },
    );
  });

  // GET /api/auth/desktop-token/:nonce — Desktop app polls this after login.
  // Returns 404 for nonces that were not issued by /desktop-nonce so attackers
  // cannot extract tokens by enumerating arbitrary nonces.
  app.get(
    "/desktop-token/:nonce",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { nonce } = request.params as { nonce: string };
      const entry = desktopLoginTokens.get(nonce);
      if (!entry) return reply.code(404).send({ error: "Not found" });
      if (entry.expiresAt < Date.now()) {
        desktopLoginTokens.delete(nonce);
        return reply.code(410).send({ error: "Expired" });
      }
      // PKCE gate (always enforced — every nonce now carries a challenge, see
      // /desktop-nonce): the caller must present the matching verifier via a
      // header, so it never lands in a URL/access log. The verifier never went
      // through the browser, so an observer of the nonce cannot satisfy this.
      if (entry.challenge) {
        const header = request.headers["x-desktop-verifier"];
        const verifier = Array.isArray(header) ? header[0] : header;
        const ok =
          typeof verifier === "string" &&
          crypto.createHash("sha256").update(verifier).digest("base64url") === entry.challenge;
        if (!ok) return reply.code(403).send({ error: "Invalid verifier" });
      }
      if (!entry.jwt) return reply.code(202).send({ status: "pending" });
      desktopLoginTokens.delete(nonce);
      return { status: "ok", token: entry.jwt };
    },
  );

  // POST /api/auth/exchange-code — One-time exchange of the short-lived OAuth code
  // for the actual JWT. Eliminates JWT exposure in redirect URLs / browser history.
  app.post(
    "/exchange-code",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { code, nonce, web } = (request.body ?? {}) as {
        code?: string;
        nonce?: unknown;
        web?: unknown;
      };
      if (!code || typeof code !== "string") {
        return reply.code(400).send({ error: "Missing code" });
      }
      const entry = exchangeCodes.get(code);
      if (!entry) return reply.code(404).send({ error: "Invalid code" });
      if (entry.expiresAt < Date.now()) {
        exchangeCodes.delete(code);
        return reply.code(410).send({ error: "Code expired" });
      }
      exchangeCodes.delete(code);
      // A web sign-in's code redeems only in the browser that started it
      // (login CSRF). Deleted either way: a wrong browser never gets a retry.
      if (entry.binding && !loginBindingMatches(entry.binding, nonce)) {
        return reply.code(403).send({ error: "This sign-in was started in another browser" });
      }
      // An unbound code is a native app's deep-link relay. The web callback
      // page says it is the web (body.web): without this, an attacker could
      // run the desktop flow for their own account and hand the victim
      // /auth/callback?code=<relay code>, the same login CSRF by another door.
      // Native apps send no `web`, so their relay works unchanged.
      if (!entry.binding && web === true) {
        return reply.code(403).send({ error: "This sign-in was started in another browser" });
      }
      return { token: entry.jwt };
    },
  );

  // POST /api/auth/google/start — Build Google OAuth URL using header auth.
  // Web clients fetch this and then set window.location.href, which keeps
  // the user's session JWT out of URLs, browser history, server logs, and
  // Referer. This replaces the older GET /api/auth/google?token=… flow,
  // which was removed in PR #410.
  app.post("/google/start", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    if (isDemoUser(userId)) {
      return reply.code(403).send({ error: "Authentication required to connect Google" });
    }
    // The primary Gmail inbox is a mail account like any other: free as the
    // first one, Pro as a second (after an iCloud/Naver/linked one). Repairing
    // an existing primary is the same slot and always allowed. The callback
    // re-checks.
    if (!(await mayConnectPrimaryGoogle(userId))) {
      return reply.code(403).send(SECOND_MAIL_ACCOUNT_REFUSAL);
    }
    // Short-lived (10m), matching link-calendar/link-inbox: the callback attaches
    // a credential-bearing Google token to this user's row, so an intercepted
    // state URL (access logs, Referer) must not be replayable for the default
    // 7-day token window.
    const signedState = signToken(
      { userId, email: "__oauth_state__", ...linkStartScheme(request) },
      "10m",
    );
    const url = getAuthUrl(signedState);
    return reply.send({ url });
  });

  // POST /api/auth/google/link-calendar — Start OAuth to link a SECONDARY Google
  // account for calendar free/busy ONLY (calendar.readonly, no Gmail). Pro-gated.
  // Returns {url} like /google/start so the session JWT never enters the redirect.
  app.post(
    "/google/link-calendar",
    {
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (isDemoUser(userId)) {
        return reply.code(403).send({ error: "Authentication required to link a calendar" });
      }
      // Short-lived state (10 min): the link callback attaches a credential-
      // bearing row, so an intercepted state URL must not be replayable for the
      // default 7-day token window.
      const signedState = signToken(
        { userId, email: "__link_calendar__", ...linkStartScheme(request) },
        "10m",
      );
      return reply.send({ url: getLinkCalendarAuthUrl(signedState) });
    },
  );

  // POST /api/auth/google/link-inbox — Start OAuth to link a SECONDARY Google
  // account as a FULL INBOX (gmail read/send/modify) so the firewall runs across
  // it too. The first mailbox is free, a second one Pro (mail-account-
  // entitlement.ts; the callback re-checks with the real address). Mirrors
  // /google/link-calendar —
  // short-lived signed state so an intercepted URL can't be replayed for the
  // default 7-day token window; the session JWT never enters the redirect.
  app.post(
    "/google/link-inbox",
    {
      preHandler: [requireAuth, requireMailLinkStart("GOOGLE")],
      // OAuth-start endpoint on a public repo: cap starts so a valid token
      // can't spam consent redirects. (Calendar link lacks this today — worth a
      // follow-up to add there too; adding it to the new surface regardless.)
      config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (isDemoUser(userId)) {
        return reply.code(403).send({ error: "Authentication required to link an inbox" });
      }
      const signedState = signToken(
        { userId, email: "__link_inbox__", ...linkStartScheme(request) },
        "10m",
      );
      return reply.send({ url: getLinkInboxAuthUrl(signedState) });
    },
  );

  // GET /api/auth/google/callback — OAuth callback (handles both login and integration)
  app.get(
    "/google/callback",
    { schema: { querystring: googleCallbackQuerySchema } },
    async (request, reply) => {
      const {
        code,
        state,
        error: oauthError,
      } = request.query as { code?: string; state?: string; error?: string };

      const webUrl = process.env.WEB_URL || "http://localhost:8001";

      // Consent denied (or any provider-side error): Google redirects back with
      // ?error=access_denied and no code. A raw JSON 400 here strands the user on
      // an API URL — send them to the login page instead, where a friendly toast
      // explains and retry is one click. The error value is attacker-influenced
      // (it rides the redirect), so it is never reflected or logged verbatim —
      // every variant maps to the fixed google_denied marker.
      if (oauthError) {
        console.warn(
          `[OAUTH] callback returned provider error (access_denied=${oauthError === "access_denied"})`,
        );
        return reply.redirect(`${webUrl}/login?error=google_denied`);
      }

      if (!code) {
        return reply.code(400).send({ error: "Missing authorization code" });
      }

      // Validate state parameter — must be a valid server-signed JWT
      if (!state) {
        return reply.code(400).send({ error: "Missing state parameter" });
      }
      let statePayload: {
        userId: string;
        email: string;
        appScheme?: string;
        attr?: string;
        lb?: string;
      };
      try {
        statePayload = verifyToken(state);
      } catch {
        return reply.code(400).send({ error: "Invalid or expired OAuth state" });
      }

      // --- Google Drive link (D5b, __link_drive__): parked like the flows below,
      // and finished by POST /api/auth/link/complete for the session that
      // started it (routes/link-complete.ts, then drive/providers/google-auth.ts).
      // Only the dark POST /api/drive/google/link signs this marker. While the
      // drive is off nothing is parked: the code is never held, never exchanged.
      if (statePayload.email === DRIVE_LINK_STATE_MARKER) {
        if (!googleDriveRoutesEnabled(driveProvidersFor(statePayload.userId))) {
          return reply.redirect(`${webUrl}${LINK_FLOW_PATHS[DRIVE_LINK_STATE_MARKER].failed}`);
        }
        return handOffAccountLink(reply, {
          userId: statePayload.userId,
          marker: DRIVE_LINK_STATE_MARKER,
          code,
          appScheme: statePayload.appScheme,
          webUrl,
        });
      }

      // --- Account-link flows (__oauth_state__, __link_calendar__, __link_inbox__) ---
      // The state proves only which user STARTED the flow, not that this
      // browser is theirs: a consent URL sent to someone else would otherwise
      // store THEIR grant on the starter's account. So the code is not
      // exchanged here. It is parked for the starter's own session, which
      // finishes the link through POST /api/auth/link/complete
      // (routes/google-link-finish.ts holds the branches that used to run here).
      if (isGoogleLinkMarker(statePayload.email)) {
        return handOffAccountLink(reply, {
          userId: statePayload.userId,
          marker: statePayload.email,
          code,
          appScheme: statePayload.appScheme,
          webUrl,
        });
      }

      // A web sign-in without a login binding is refused before Google's code
      // is spent or any account touched (login CSRF; auth/exchange-codes.ts).
      if (statePayload.email === "__google_login__" && !isLoginBinding(statePayload.lb)) {
        return reply.redirect(`${webUrl}/login?error=session_expired`);
      }

      try {
        const oauth2 = getOAuth2Client();
        const { tokens } = await oauth2.getToken(code);

        // --- Google Social Login flow (state signed with __google_login__ or __google_login_desktop__ marker) ---
        const isGoogleLogin =
          statePayload.email === "__google_login__" ||
          statePayload.email === "__google_login_desktop__";
        const isDesktopLogin = statePayload.email === "__google_login_desktop__";
        if (isGoogleLogin) {
          if (!tokens.access_token) {
            return reply.redirect(`${webUrl}/login?error=google_failed`);
          }

          const profile = await getGoogleUserInfo(tokens.access_token);

          // Trust this Google identity to resolve/link an account ONLY when
          // Google itself verified the email. Without this, an OAuth token for an
          // account whose (unverified) email equals a victim's existing
          // password-based account would log straight in as the victim and stamp
          // emailVerified:true — the same check the OIDC push path already
          // enforces (gmail-push.ts). Consumer @gmail.com is always verified;
          // this closes the Workspace/custom-domain unverified-alias vector.
          if (profile.verified_email !== true) {
            return reply.redirect(`${webUrl}/login?error=google_unverified`);
          }

          // Normalize to trimmed-lowercase like every email/password path — else a
          // Workspace/custom-domain user whose Google email casing differs from
          // their password-account email resolves to a DIFFERENT (or duplicate)
          // row than the case-insensitive password lookups.
          const email = normalizeEmail(profile.email);

          // Find or create user by email. Wrapped with withDbRetry so a Neon
          // cold-start during sign-in (suspended compute waking up) does not
          // surface as a hard "Can't reach database server" failure to the
          // user — silent retry covers the wake-up window.
          let user = await withDbRetry(() => prisma.user.findUnique({ where: { email } }), {
            label: "oauth.find_user_by_email",
          });
          const isNewGoogleUser = !user;
          // Defense in depth: never let Google login resolve INTO the shared demo
          // account (a legacy demo-user row left from before the demo lockout
          // shipped). The password /login guard only covers its own path; the demo
          // email is on the operator's own domain, so this is belt-and-suspenders.
          if (user && isDemoUser(user.id) && !isDemoAccessEnabled()) {
            return reply.redirect(`${webUrl}/login?error=google_failed`);
          }
          if (!user) {
            // Beta gate: when BETA_GATE_ENABLED=true, the Google sign-in path
            // can only create a new user if they have an APPROVED waitlist
            // entry. This mirrors the email/password register endpoint so the
            // two paths cannot diverge. Existing users always pass through.
            const betaGateEnabled = process.env.BETA_GATE_ENABLED === "true";
            if (betaGateEnabled) {
              const waitlistEntry = await prisma.waitlist.findUnique({
                where: { email },
                select: { status: true },
              });
              if (waitlistEntry?.status !== "APPROVED") {
                return reply.redirect(`${webUrl}/login?error=invite_only`);
              }
            }
            user = await withDbRetry(
              () =>
                prisma.user.create({
                  data: {
                    email,
                    name: profile.name || email.split("@")[0],
                    passwordHash: null, // Google-only user, no password
                    emailVerified: true, // Google accounts are pre-verified
                    ...(statePayload.attr ? { attribution: statePayload.attr } : {}),
                  },
                }),
              { label: "oauth.create_user" },
            );
          } else if (!user.emailVerified) {
            // A Google login proves ownership of this address. If the existing row
            // was created via self-serve password registration but never verified,
            // it may be a pre-registration takeover — an attacker who set a
            // password on the victim's address before they signed in with Google
            // (security audit 2026-07-21). Invalidate that password AND all its
            // sessions so only the Google-verified owner keeps control; the
            // attacker can no longer log in with the password they set.
            const wasUnverifiedPassword = Boolean(user!.passwordHash);
            await withDbRetry(
              async () =>
                wasUnverifiedPassword
                  ? await endAllSessions(user!.id, async (tx) => {
                      await tx.user.update({
                        where: { id: user!.id },
                        data: {
                          emailVerified: true,
                          passwordHash: null,
                          sessionsInvalidatedAt: new Date(),
                        },
                      });
                      return true;
                    })
                  : await prisma.user.update({
                      where: { id: user!.id },
                      data: { emailVerified: true },
                    }),
              { label: "oauth.verify_user" },
            );
          }

          // Incremental auth: login requests identity scopes only, so there is
          // no Gmail/Calendar grant to persist here. The primary Google token is
          // stored exclusively by the connect flow (__oauth_state__, finished
          // in routes/google-link-finish.ts) — saving the identity-only token would make every
          // "has a UserToken row ⇒ has Gmail" consumer (connection status,
          // watch renewal, sync schedulers) treat this user as connected and
          // 403 forever.

          // Auto-create AutomationConfig with defaults
          await withDbRetry(
            () =>
              prisma.automationConfig.upsert({
                where: { userId: user!.id },
                create: { userId: user!.id },
                update: {},
              }),
            { label: "oauth.upsert_automation_config" },
          );

          // First Google sign-in for this address → founder welcome (once per
          // user, enforced inside the helper). Google profiles are pre-verified,
          // so the address is real. Fire-and-forget so it never delays the
          // redirect, but log on rejection — never silent.
          if (isNewGoogleUser) {
            void maybeSendWelcomeEmail({ id: user.id, email: user.email, name: user.name }).catch(
              (err) =>
                logDbFailure("[WELCOME] google sign-in welcome failed", err, {
                  level: "error",
                  ids: { userId: user!.id },
                }),
            );
          }

          const token = signToken({ userId: user.id, email: user.email });

          // Register device session for Google login
          const ip = clientAddress(request);
          const ua = request.headers["user-agent"] || "";
          await registerDevice(user.id, token, {
            deviceName: parseDeviceName(ua),
            deviceType: parseDeviceType(ua),
            ipAddress: ip,
          });
          triggerDueLoginBriefing(user.id, 10_000);

          // Desktop app: update the server-side nonce entry with the JWT
          if (isDesktopLogin) {
            const nonce = statePayload.userId; // nonce was stored in userId field
            // App-scheme relay (RFC 8252): when the client registered an
            // allowlisted native scheme, deliver the JWT via a one-time exchange
            // code deep-linked to THAT app on the user's device. This closes
            // login-CSRF — the token reaches whoever holds the app on the device
            // that completed OAuth, not whoever polls the nonce. No scheme → the
            // legacy poll flow (kept for clients that haven't adopted the relay).
            if (isAllowedNativeScheme(statePayload.appScheme)) {
              // Unbound: redeemable only outside the web callback (see /exchange-code).
              const relayCode = mintExchangeCode(token);
              // Keep the entry, still WITHOUT a jwt — deleting it made the app's
              // poll answer "nonce not recognized" (404) the moment the browser
              // blocked the scheme launch, turning a recoverable state into a
              // hard sign-in failure. `relayed` burns the nonce for starting
              // another login; the JWT is still never parked, so an attacker who
              // knows the nonce can never poll out the victim's session.
              const relayedEntry = desktopLoginTokens.get(nonce);
              if (relayedEntry) {
                desktopLoginTokens.set(nonce, { ...relayedEntry, relayed: true });
              }
              reply.header("Cache-Control", "no-store");
              reply.type("text/html");
              return reply.send(
                desktopHandoffPage(`${statePayload.appScheme}://oauth-callback?code=${relayCode}`),
              );
            }
            // Poll flow: parked only once this browser confirms, against the
            // pairing code the app shows (auth/desktop-confirm.ts). Parking at
            // once let whoever minted the nonce poll a lured victim's session.
            // A nonce that expired or was used meanwhile gets the expired page now,
            // not after the person clicks confirm.
            const live = desktopLoginTokens.get(nonce);
            if (!live || live.expiresAt < Date.now() || live.jwt !== undefined || live.relayed) {
              reply.header("Cache-Control", "no-store");
              reply.type("text/html");
              return reply.code(400).send(desktopConfirmExpiredPage());
            }
            const confirmId = beginDesktopConfirmation(nonce, token);
            reply.header("Cache-Control", "no-store");
            reply.type("text/html");
            return reply.send(desktopConfirmPage(confirmId, pairingCode(nonce)));
          }

          // Issue a short-lived exchange code instead of putting the JWT in the URL.
          // The frontend exchanges it via POST /api/auth/exchange-code (60 s window).
          // No integration flag: login is identity-only now, so it has nothing
          // truthful to say about the Gmail/Calendar connection state.
          // Bound to the browser that started the sign-in (checked above).
          const xcode = mintExchangeCode(token, statePayload.lb);
          return reply.redirect(`${webUrl}/auth/callback?code=${xcode}`);
        }

        // No other marker is a valid state here: the Gmail/Calendar connect
        // (__oauth_state__) was parked above, before any exchange.
        return reply.code(400).send({ error: "Invalid OAuth state" });
      } catch (err) {
        // Never reflect the raw provider/library error to the client — it can leak
        // internal infrastructure detail (hostnames, library internals, stack
        // fragments). Log the real error server-side; show a generic message. The
        // message is now a constant, so the desktop HTML needs no escaping.
        logDbFailure("[OAUTH] callback failed", err, { level: "error" });
        captureDbFailure("[OAUTH] callback failed", err, {
          tags: { scope: "auth.oauth.callback" },
        });
        const message = "Google authorization failed. Please try again.";
        if (statePayload.email === "__google_login__") {
          return reply.redirect(`${webUrl}/login?error=${encodeURIComponent(message)}`);
        }
        if (statePayload.email === "__google_login_desktop__") {
          reply.type("text/html");
          return reply.send(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Klorn Login</title>
<style>body{font-family:system-ui;background:#0a0a0a;color:#e5e7eb;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.box{text-align:center;padding:40px}.err{font-size:48px;margin-bottom:16px;color:#ef4444}.t{font-size:14px;color:#9ca3af;margin-top:12px}</style>
</head><body><div class="box"><div class="err">✕</div><h2>Login Failed</h2>
<p class="t">${message}<br>Please try again in Klorn Desktop.</p>
</div></body></html>`);
        }
        return reply.code(500).send({ error: message });
      }
    },
  );

  // DELETE /api/auth/google — Disconnect Google account
  app.delete("/google", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    // Approvals for the primary inbox end first (epic #1844): a reconnected
    // account, even the same one, starts with none. A failure stops it.
    await revokeGrantsBeforeUnlink(userId, [PRIMARY_INBOX]);
    // Revoked at Google too, unless another row holds the same Google account.
    await removeAndRevokeGoogle(
      userId,
      { primary: true },
      () => prisma.userToken.deleteMany({ where: { userId, provider: "google" } }),
      (removed) => removed.count > 0,
    );
    return reply.code(204).send();
  });

  // DELETE /api/auth/account — Self-service account deletion. Removes the user
  // and ALL their data (Google restricted-scope review requires a user-facing
  // way to request full deletion). Shares deleteUserAndAllData with the admin
  // route so the deletion is identical and complete. Irreversible.
  // Each attempt may call Paddle twice (cancel, then a read), so it gets the
  // same per-IP ceiling as the other sensitive auth routes, on top of the
  // app-wide one.
  app.delete(
    "/account",
    { preHandler: requireAuth, config: { rateLimit: { max: 5, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      try {
        await deleteUserAndAllData(userId);
      } catch (err) {
        // The subscription still renews, so the account was kept: say so.
        if (err instanceof SubscriptionCancelError) return reply.code(502).send(err.responseBody);
        throw err;
      }
      return reply.code(204).send();
    },
  );

  // GET /api/auth/google/linked-calendars — list the user's linked secondary
  // calendar accounts (never returns tokens — id + email + connectedAt only).
  // Pro-gated to match the connect route, so a lapsed user can't read the paid
  // feature's data. DELETE below stays auth-only so off-boarding always works.
  app.get(
    "/google/linked-calendars",
    { preHandler: [requireAuth, requireEntitled] },
    async (request) => {
      const userId = getUserId(request);
      const accounts = await prisma.linkedCalendarAccount.findMany({
        // GOOGLE only: this is the Google linked-calendars surface.
        where: { userId, provider: "GOOGLE" },
        select: { id: true, email: true, createdAt: true, needsReconnect: true },
        orderBy: { createdAt: "asc" },
      });
      return { accounts };
    },
  );

  // DELETE /api/auth/google/linked-calendars/:id — unlink one secondary calendar.
  // Scoped by userId so a token can only remove its OWN linked accounts. Auth-only
  // (not Pro-gated) so a downgraded user can always disconnect. The events synced
  // from the account are deleted in the same transaction (C2): /api/calendar has
  // no source filter, so they would otherwise keep showing.
  app.delete(
    "/google/linked-calendars/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const removed = await unlinkCalendarAccount(userId, id);
      if (!removed) {
        return reply.code(404).send({ error: "Linked calendar not found" });
      }
      return { success: true };
    },
  );

  // GET /api/auth/google/linked-inboxes — list the user's linked secondary
  // inboxes (never returns tokens — id + email + connectedAt + last-sync only).
  // Auth-only (like the IMAP /status): a Free user's FIRST mailbox may be a
  // linked Google one, and a downgraded user must still see what they can
  // remove. canConnect tells the UI whether a NEW one may be added.
  // lastSyncedAt lets the UI confirm an inbox is actually syncing after
  // MULTI_INBOX_SYNC_ENABLED flips (null until the first sync tick).
  app.get("/google/linked-inboxes", { preHandler: requireAuth }, async (request) => {
    const userId = getUserId(request);
    const accounts = await prisma.linkedInboxAccount.findMany({
      // This is the GOOGLE linked-inboxes surface; NAVER rows share the
      // table since Phase 0b and list on /api/naver-imap/status instead.
      where: { userId, provider: "GOOGLE" },
      select: {
        id: true,
        email: true,
        createdAt: true,
        lastSyncedAt: true,
        needsReconnect: true,
      },
      orderBy: { createdAt: "asc" },
    });
    return { accounts, canConnect: await canConnectNewMailAccount(userId) };
  });

  // DELETE /api/auth/google/linked-inboxes/:id — unlink one secondary inbox.
  // Scoped by userId so a token can only remove its OWN linked accounts. Auth-only
  // (not Pro-gated) so a downgraded user can always disconnect. Past synced mail
  // is intentionally kept (AttentionItem/DecisionLabel reference it) — mirrors how
  // disconnecting a calendar leaves past events intact.
  app.delete("/google/linked-inboxes/:id", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    const { id } = request.params as { id: string };
    // Approvals on this inbox end first (epic #1844); a failure stops the unlink.
    await revokeGrantsBeforeUnlink(userId, [id]);
    // Revoked at Google too, unless another row holds the same Google account.
    const result = await removeAndRevokeGoogle(
      userId,
      { inboxIds: [id] },
      () =>
        prisma.linkedInboxAccount.deleteMany({
          // provider-scoped so this Google-surface endpoint can never remove a
          // NAVER row by id — Naver disconnects live on /api/naver-imap.
          where: { id, userId, provider: "GOOGLE" },
        }),
      (removed) => removed.count > 0,
    );
    if (result.count === 0) {
      return reply.code(404).send({ error: "Linked inbox not found" });
    }
    return { success: true };
  });

  // GET /api/auth/google/status — Check if Gmail is connected and token is valid
  app.get("/google/status", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    return reply.send(await getGoogleConnectionStatus(userId));
  });

  // POST /api/auth/forgot-password — Request password reset
  app.post(
    "/forgot-password",
    {
      schema: { body: forgotPasswordBodySchema },
      schemaErrorFormatter: authBodyErrorFormatter,
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const { email } = request.body as { email: string };
      const normalizedEmail = normalizeEmail(email);
      if (!hasMeaningfulText(normalizedEmail))
        return reply.code(400).send({ error: "Email required" });

      // Per-address window on top of the per-IP limit (password-reset-throttle.ts):
      // counted for every address alike, before the lookup and before any
      // await. A locked address gets the same answer as any other and no mail.
      if (passwordResetThrottleRemainingMs(normalizedEmail) > 0) {
        return reply.send({ success: true });
      }
      recordPasswordResetRequest(normalizedEmail);

      const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
      // Always return success to prevent email enumeration
      if (!user) return reply.send({ success: true });

      // A link mailed moments ago stays the live one: no second mail that
      // would retire the first (password-reset-throttle.ts).
      if (!resetLinkIsFresh(user)) await issueResetLink(user, normalizedEmail);

      return reply.send({ success: true });
    },
  );

  // POST /api/auth/reset-password — Reset password with token
  app.post(
    "/reset-password",
    {
      schema: { body: resetPasswordBodySchema },
      // Rate-limit token-grinding, matching /forgot-password and /resend-verification.
      config: { rateLimit: { max: 5, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const { token, newPassword } = request.body as {
        token: string;
        newPassword: string;
      };

      if (!hasMeaningfulText(token) || !hasMeaningfulText(newPassword)) {
        return reply.code(400).send({ error: "Token and new password required" });
      }
      if (newPassword.length < 8) {
        return reply.code(400).send({ error: "Password must be at least 8 characters" });
      }

      // The DB holds only the SHA-256 hash; hash the presented token to look it up.
      const presentedHash = hashOneTimeToken(token);
      const user = await prisma.user.findFirst({
        where: {
          resetToken: presentedHash,
          resetTokenExp: { gte: new Date() },
        },
        select: { id: true },
      });

      if (!user) {
        return reply.code(400).send({ error: "Invalid or expired reset token" });
      }

      // Atomic single-use: only succeed if resetToken still matches and is unexpired.
      // Two concurrent calls with the same token: one wins, the other affects 0 rows.
      const passwordHash = await hashPassword(newPassword);
      const reset = await endAllSessions(user.id, async (tx) => {
        const { count } = await tx.user.updateMany({
          where: {
            id: user.id,
            resetToken: presentedHash,
            resetTokenExp: { gte: new Date() },
          },
          data: {
            passwordHash,
            resetToken: null,
            resetTokenExp: null,
            // Stamp the session-revocation epoch atomically with the password
            // change. Any JWT issued before now is rejected at the auth gate
            // (auth.ts isTokenRevokedByEpoch), independently of the Device table.
            sessionsInvalidatedAt: new Date(),
          },
        });
        return count > 0;
      });

      if (!reset) {
        return reply.code(400).send({ error: "Invalid or expired reset token" });
      }

      return reply.send({ success: true });
    },
  );

  // GET /api/auth/verify-email — Verify email with token
  app.get(
    "/verify-email",
    {
      schema: { querystring: tokenQuerySchema },
      // 1.3.4: the last token-consuming route without its own limit. Looser
      // than the 5/15min of reset/forgot-password on purpose — this is a GET
      // that corporate mail scanners (Safe Links etc.) prefetch and that NAT'd
      // users hit from one egress IP, so 5 would trip legitimate flows.
      // Tokens are 256-bit; the limit prices probing, it isn't the defense.
      config: { rateLimit: { max: 30, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const { token } = request.query as { token?: string };

      if (!token) {
        return reply.code(400).send({ error: "Missing verification token" });
      }

      // The DB holds only the SHA-256 hash; hash the presented token to look it up.
      const presentedHash = hashOneTimeToken(token);
      const user = await prisma.user.findFirst({
        where: {
          verifyToken: presentedHash,
          verifyTokenExp: { gte: new Date() },
        },
        select: { id: true, email: true, name: true },
      });

      if (!user) {
        return reply.code(400).send({ error: "Invalid or expired verification token" });
      }

      // Atomic single-use verification.
      const updated = await prisma.user.updateMany({
        where: {
          id: user.id,
          verifyToken: presentedHash,
          verifyTokenExp: { gte: new Date() },
        },
        data: {
          emailVerified: true,
          verifyToken: null,
          verifyTokenExp: null,
        },
      });

      if (updated.count === 0) {
        return reply.code(400).send({ error: "Invalid or expired verification token" });
      }

      // Email is now verified → the address is real and owned. Send the founder
      // welcome (once per user, enforced inside the helper). Fire-and-forget so
      // it never delays the redirect, but log on rejection — never silent.
      void maybeSendWelcomeEmail({ id: user.id, email: user.email, name: user.name }).catch((err) =>
        logDbFailure("[WELCOME] post-verify welcome failed", err, {
          level: "error",
          ids: { userId: user.id },
        }),
      );

      // Validate WEB_URL to prevent open redirect — only allow http(s) origins
      const rawUrl = process.env.WEB_URL || "http://localhost:8001";
      let webOrigin: string;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new Error("Invalid protocol");
        }
        webOrigin = parsed.origin;
      } catch {
        webOrigin = "http://localhost:8001";
      }
      return reply.redirect(`${webOrigin}/login?verified=true`);
    },
  );

  // POST /api/auth/resend-verification — Resend verification email
  app.post(
    "/resend-verification",
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 3, timeWindow: "15 minutes" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (isDemoUser(userId)) {
        return reply.code(403).send({ error: "Demo user" });
      }

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) return reply.code(404).send({ error: "User not found" });
      if (user.emailVerified) return reply.send({ success: true, alreadyVerified: true });

      // Only the hash is stored (one-time-token.ts); the raw token exists
      // only in the verification email.
      const { token: rawVerifyToken, tokenHash: verifyTokenHash } = mintOneTimeToken();
      const verifyTokenExp = new Date(Date.now() + EMAIL_VERIFY_TOKEN_TTL_MS);

      // Compare-and-swap on the link this request read, as issueResetLink
      // does: of two overlapping requests only one replaces it and mails, so
      // a failed send's restore below cannot kill a link the other mailed.
      const claimed = await prisma.user.updateMany({
        where: { id: user.id, verifyToken: user.verifyToken },
        data: { verifyToken: verifyTokenHash, verifyTokenExp },
      });
      if (claimed.count === 0) return reply.send({ success: true });

      const sent = await sendVerificationEmail(user.email, rawVerifyToken);
      if (sent) return reply.send({ success: true });
      // Nobody holds the new link: put the previous one back while the new
      // one is still the stored one (issueResetLink does the same), and do
      // not claim a mail went out.
      await prisma.user.updateMany({
        where: { id: user.id, verifyToken: verifyTokenHash },
        data: { verifyToken: user.verifyToken, verifyTokenExp: user.verifyTokenExp },
      });
      return reply
        .code(502)
        .send({ error: "The verification email could not be sent. Try again." });
    },
  );

  // POST /api/auth/init-sync — Trigger initial sync after login (calendar + email contacts)
  app.post("/init-sync", { preHandler: requireAuth }, async (request) => {
    const userId = getUserId(request);
    if (isDemoUser(userId)) {
      return { synced: false, reason: "demo-user" };
    }

    const results: { calendar: number; contacts: number; emails: number } = {
      calendar: 0,
      contacts: 0,
      emails: 0,
    };

    // Login/reload is the product's bootstrap moment: make sure the daily
    // briefing scheduler can see this user even if the account predates
    // AutomationConfig defaults.
    await prisma.automationConfig.upsert({
      where: { userId },
      create: { userId },
      update: {},
    });

    // Check if Google is connected
    const auth = await getAuthedClient(userId);
    if (!auth) {
      triggerDueLoginBriefing(userId);
      return { synced: false, reason: "google_not_connected" };
    }

    // Sync the user's LINKED secondary inboxes on this bootstrap call. The app
    // hits init-sync on every login/reload but never POST /email/sync, and the
    // scheduler can lag on the free tier (the service hibernates), so this is the
    // reliable app-triggered path for linked mail to appear. Gated + per-account
    // isolated inside the helper; a failure is logged (and surfaces here), never fatal.
    await syncLinkedInboxesForUser(userId).catch((err) => {
      logDbFailure("[INIT-SYNC] linked inbox fan-out failed", err, { ids: { userId } });
      captureDbFailure("[INIT-SYNC] linked inbox fan-out failed", err, {
        tags: { scope: "auth.init-sync.linked" },
        extra: { userId },
      });
    });

    // 1. Sync Google Calendar events (next 30 days)
    try {
      // Parse event times against the user's timezone, exactly as the 60s
      // scheduler does — otherwise first-login writes land at a different UTC
      // instant than every subsequent scheduler write (off by the UTC offset).
      const userTimezone = await readSyncTimezone(userId);
      results.calendar = await syncPrimaryCalendarWindow(
        googleSessionFromClient(auth),
        userId,
        userTimezone,
      );
    } catch (err) {
      if (isGoogleAuthError(err)) await markGoogleTokenForReconnect(userId);
      logDbFailure("[AUTH] init-sync calendar sync failed (non-auth)", err, { ids: { userId } });
      // Calendar sync failed — continue with other syncs
    }

    // 2. Auto-add contacts from recent Gmail senders
    try {
      const { google } = await import("googleapis");
      const gmail = google.gmail({ version: "v1", auth });
      const res = await gmail.users.messages.list({
        userId: "me",
        maxResults: 30,
        labelIds: ["INBOX"],
      });

      const seenEmails = new Set<string>();
      for (const msg of res.data.messages || []) {
        const detail = await gmail.users.messages.get({
          userId: "me",
          id: msg.id ?? "",
          format: "metadata",
          metadataHeaders: ["From"],
        });
        const fromHeader =
          detail.data.payload?.headers?.find((h) => h.name === "From")?.value || "";
        const email = extractEmailAddress(fromHeader);
        if (!email || seenEmails.has(email)) continue;
        seenEmails.add(email);

        // Skip automated senders
        if (/noreply|no-reply|newsletter|mailer-daemon|notifications?@/i.test(email)) continue;

        // Extract name
        const namePart = boundedFromValue(fromHeader)
          .replace(/<[^>]+>/, "")
          .replace(/"/g, "")
          .trim();
        const name = namePart || email.split("@")[0];

        // Only add if not already exists
        const exists = await prisma.contact.findFirst({
          where: { userId, email },
        });
        if (!exists) {
          try {
            await prisma.contact.create({
              data: { userId, name, email, tags: "auto-added" },
            });
            results.contacts++;
          } catch {
            // Race condition or duplicate — skip
          }
        }
      }
    } catch (err) {
      if (isGoogleAuthError(err)) await markGoogleTokenForReconnect(userId);
      logDbFailure("[AUTH] init-sync Gmail contact sync failed (non-auth)", err, {
        ids: { userId },
      });
      // Gmail contact sync failed — skip
    }

    // 3. Sync emails from Gmail (latest INIT_SYNC_EMAIL_COUNT). This first-sync
    // snapshot is what the onboarding "review your classifications" step shows,
    // so the count doubles as the onboarding sample size (env-tunable).
    try {
      const { syncEmails, summarizeUnsummarizedEmails } = await import("../mail/email-sync.js");
      const emailResult = await syncEmails(userId, INIT_SYNC_EMAIL_COUNT);
      results.emails = emailResult.newCount;
      // Summarize in the background so freshly-synced mail doesn't sit as
      // "Klorn has not analyzed this email yet" until the user finds the manual
      // Sync button. Sweep a floor of 10 (not just newCount): mail ingested by
      // an earlier login that never got summarized must not be stranded forever.
      summarizeUnsummarizedEmails(userId, Math.max(emailResult.newCount, 10)).catch((err) => {
        logDbFailure("[AUTH] init-sync background summarize failed", err, { ids: { userId } });
        // The daily budget line is expected back-pressure, not a fault.
        if (err instanceof Error && err.name === "DailyCostCapExceededError") return;
        captureDbFailure("[AUTH] init-sync background summarize failed", err, {
          tags: { scope: "auth.init-sync.summarize" },
          extra: { userId },
        });
      });
    } catch (err) {
      logDbFailure("[AUTH] init-sync email sync failed", err, { ids: { userId } });
      // Email sync failed — skip
    }

    triggerDueLoginBriefing(userId);
    return { synced: true, ...results };
  });

  // POST /api/auth/logout — Invalidate device session
  app.post("/logout", async (request, reply) => {
    const auth = request.headers.authorization;
    if (auth?.startsWith("Bearer ")) {
      // The browser names its own push subscription; never required, and a
      // malformed value must not stop a sign-out.
      const { pushDeviceId } = (request.body ?? {}) as { pushDeviceId?: unknown };
      const named =
        typeof pushDeviceId === "string" && pushDeviceId.length > 0 && pushDeviceId.length <= 128;
      await removeDeviceSession(auth.slice(7), named ? pushDeviceId : undefined);
    }
    return reply.send({ success: true });
  });
}

/** Parse a human-readable device name from User-Agent */
export function parseDeviceName(ua: string): string {
  if (!ua) return "Unknown device";

  let browser = "Browser";
  if (ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Edg/")) browser = "Edge";
  else if (ua.includes("Chrome")) browser = "Chrome";
  else if (ua.includes("Safari")) browser = "Safari";

  let os = "";
  if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("Macintosh") || ua.includes("Mac OS")) os = "macOS";
  else if (ua.includes("Linux")) os = "Linux";
  else if (ua.includes("iPhone")) os = "iPhone";
  else if (ua.includes("iPad")) os = "iPad";
  else if (ua.includes("Android")) os = "Android";

  return os ? `${browser} on ${os}` : browser;
}

/** Parse device type from User-Agent */
export function parseDeviceType(ua: string): string {
  if (!ua) return "web";
  if (/iPhone|iPad|Android|Mobile/i.test(ua)) return "mobile";
  if (/Electron/i.test(ua)) return "desktop";
  return "web";
}

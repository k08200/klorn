import type { LinkedCalendarAccount, Prisma } from "@prisma/client";
import { type gmail_v1, google } from "googleapis";
import { MULTI_INBOX_SYNC_ENABLED } from "../config.js";
import { decryptOptional, decryptToken, encryptOptional, encryptToken } from "../crypto-tokens.js";
import { prisma } from "../db.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import {
  ensureGmailReconnectNotification,
  type ReconnectProvider,
} from "../notify/reconnect-notification.js";
import { spamIntakeEnabled } from "../ops/feature-flags.js";
import { classifyFailure, type ProviderFailureCode } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { Semaphore } from "../semaphore.js";
import { captureError } from "../sentry.js";
import { wrapUntrusted } from "../untrusted.js";
import { findUserEmail } from "./email-lookup.js";
import { endReadsOnStop } from "./google-reads.js";
import { googleTokenRow } from "./google-token-row.js";
import { type ParsedMailQuery, parseMailQuery, searchLocalMail } from "./mail-local-search.js";
import {
  type BodyFormat,
  capText,
  extractGmailText,
  headerValue,
  storedBodyText,
} from "./mime-text.js";
import {
  buildMimeWithFiles,
  buildPlainTextRawEmail,
  checkExtraRecipients,
  checkSendRecipient,
  invalidAddressMessage,
  isNoReplyAddress,
  looksLikeEmailAddress,
} from "./outbound-message.js";
import { SendOutcomeUnknownError, sendOutcomeIsOpen } from "./providers/send-outcome-unknown.js";
import type { CreateDraftInput, SendMailOptions } from "./providers/types.js";

// The recipient helpers and the MIME builder moved to ./outbound-message.ts so
// the IMAP providers share them (step B3). Re-exported: other modules and tests
// import these two from here.
export { isNoReplyAddress, safeMimeType } from "./outbound-message.js";

const CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const REDIRECT_URI =
  process.env.GOOGLE_REDIRECT_URI || "http://localhost:3001/api/auth/google/callback";

export interface GmailDraftAttachment {
  filename: string;
  mimeType: string;
  content: Buffer;
}

export interface GoogleConnectionStatus {
  connected: boolean;
  hasRefreshToken: boolean;
  expired: boolean;
  needsReconnect: boolean;
  reason:
    | "not_connected"
    | "missing_refresh_token"
    | "token_decryption_failed"
    | "provider_auth_failed"
    | null;
  gmailPushConfigured: boolean;
  gmailPushEnabled: boolean;
  gmailPushExpiresAt: Date | null;
}

export function getOAuth2Client(): InstanceType<typeof google.auth.OAuth2> {
  return endReadsOnStop(new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI));
}

export function getAuthUrl(userId?: string) {
  const oauth2 = getOAuth2Client();
  return oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    state: userId || undefined,
    scope: [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.modify",
      "https://www.googleapis.com/auth/calendar.events",
      // Read-only across ALL calendars: needed for calendarList.list + freebusy
      // (multi-calendar conflict detection). Existing tokens lack it and degrade
      // to primary-only until the user reconnects.
      "https://www.googleapis.com/auth/calendar.readonly",
    ],
  });
}

/**
 * Google login OAuth URL — identity scopes ONLY (incremental auth).
 * Sign-in must not request Gmail/Calendar: the restricted-scope grant happens
 * through the dedicated connect flow (getAuthUrl, POST /api/auth/google/start)
 * at the point of feature use, per Google's incremental-authorization
 * guidance for restricted-scope verification. No offline access here — the
 * login callback stores no Google tokens.
 */
export function getLoginAuthUrl(signedState: string) {
  const oauth2 = getOAuth2Client();
  return oauth2.generateAuthUrl({
    prompt: "select_account",
    state: signedState,
    scope: [
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/userinfo.profile",
    ],
  });
}

/**
 * OAuth URL to link a SECONDARY Google account for calendar free/busy only.
 * Least-privilege: requests just calendar.readonly (+ openid/email to identify
 * which account was linked) — no Gmail, no calendar.events. This is what makes
 * the consent screen non-scary for a work account and keeps the linked token
 * unable to read mail or write events.
 */
export function getLinkCalendarAuthUrl(signedState: string) {
  const oauth2 = getOAuth2Client();
  return oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    state: signedState,
    scope: [
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/calendar.readonly",
    ],
  });
}

/**
 * OAuth URL to link a SECONDARY Google account as a FULL INBOX (Pro feature).
 * Requests the same gmail scopes as the primary login (readonly/send/modify) so
 * the firewall can read, classify, and act on this account's mail — plus
 * openid/email to identify which account was linked. NO calendar scopes here:
 * an inbox link is mail-only (calendar linking is a separate least-privilege
 * flow). Reuses the app's already-verified scope set, so linking a second inbox
 * does NOT request any new Google scope and does not reopen CASA verification.
 */
export function getLinkInboxAuthUrl(signedState: string) {
  const oauth2 = getOAuth2Client();
  return oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    state: signedState,
    scope: [
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.modify",
    ],
  });
}

/** Get Google user profile from access token */
export async function getGoogleUserInfo(
  accessToken: string,
): Promise<{ email: string; verified_email: boolean; name: string; picture: string }> {
  const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error("Failed to fetch Google user info");
  // verified_email gates account linking on the login path — an unverified
  // Google email must NOT be trusted to resolve/link an existing account.
  return res.json() as Promise<{
    email: string;
    verified_email: boolean;
    name: string;
    picture: string;
  }>;
}

async function invalidateGoogleToken(
  token: { id: string; userId: string },
  reason: GoogleConnectionStatus["reason"],
): Promise<void> {
  // Guard — never mutate the prod token row from a non-prod environment.
  //
  // Why: this function is called whenever decryptToken() throws, and the
  // most common cause of that is a developer running a one-off script
  // (or a CI job) that hits the *prod* DATABASE_URL with a *local*
  // TOKEN_ENCRYPTION_KEY. The decrypt fails 100% of the time and the
  // function used to wipe the prod row, forcing the founder to reconnect
  // Google. Real cause was the env mismatch, not a stale token.
  //
  // Incident: 2026-06-01. A diagnostic script (klorn-briefing-prove.ts)
  // hit prod with a local key and silently invalidated the founder's
  // token at the moment of dogfood; google/status returned 500 and
  // every dependent surface (Run agent now, briefing push, learned
  // signals panel) broke for hours.
  //
  // Production keeps the original behaviour. Anywhere else we just log
  // loudly and leave the row alone — let the env owner notice and fix
  // their key, instead of breaking the real user.
  if (process.env.NODE_ENV !== "production" && process.env.RENDER !== "true") {
    console.warn(
      `[GOOGLE] invalidateGoogleToken called from non-prod env for user ${token.userId} (reason=${reason}) — SKIPPING DB write to avoid corrupting prod token. Check your TOKEN_ENCRYPTION_KEY matches the DB you're pointed at.`,
    );
    return;
  }

  await prisma.userToken
    .update({
      where: { id: token.id },
      data: {
        accessToken: "",
        refreshToken: null,
        expiresAt: new Date(0),
        gmailWatchExpiresAt: null,
      },
    })
    .catch(() => null);
  console.warn(`[GOOGLE] Token for user ${token.userId} marked for reconnect: ${reason}`);

  // Actively tell the user (in-app bell + web push → /settings). Without this
  // the 7-day Testing-mode token death is silent for anyone with the app
  // closed — the old websocket-only broadcast never reached them. Best-effort:
  // an alert failure must never fail the invalidation itself.
  await notifyGmailReconnect(token.userId);
}

/**
 * Best-effort reconnect alert (see notify/reconnect-notification.ts). Deduped
 * to once per account per day; failures are logged, never thrown — the mark-*
 * callers run inside sync/error paths that must not gain a new failure mode.
 */
async function notifyGmailReconnect(
  userId: string,
  linkedInboxAccountId?: string,
  provider: ReconnectProvider = "GOOGLE",
  stoppedAt?: Date,
): Promise<void> {
  const pending = linkedInboxAccountId
    ? ensureGmailReconnectNotification(userId, {
        linkedInboxAccountId,
        provider,
        ...(stoppedAt ? { stoppedAt } : {}),
      })
    : ensureGmailReconnectNotification(userId, { provider });
  await pending.catch((err) => {
    logDbFailure("[GOOGLE] reconnect notification failed", err, { ids: { userId } });
  });
}

export function isGoogleAuthError(err: unknown): boolean {
  const gaxiosErr = err as {
    response?: {
      status?: number;
      data?: { error?: string | { message?: string; status?: string } };
    };
    code?: string | number;
    message?: string;
  };
  const status = gaxiosErr.response?.status;
  const rawError = gaxiosErr.response?.data?.error;
  const errorCode =
    typeof rawError === "string" ? rawError : rawError?.status || String(gaxiosErr.code ?? "");
  const message =
    (typeof rawError === "object" ? rawError?.message : "") || gaxiosErr.message || "";
  return (
    status === 401 ||
    /invalid[_ ]grant|invalid[_ ]token|unauthorized|expired|revoked/i.test(errorCode) ||
    /invalid[_ ]grant|invalid[_ ]token|unauthorized|expired|revoked/i.test(message)
  );
}

/**
 * A 404/410 from the Gmail API for a single message: it was deleted, trashed,
 * or expunged between a `messages.list` and the follow-up `messages.get`. This
 * is an expected race during sync/reconcile — skip that message, don't treat it
 * as a failure or abort the surrounding batch.
 */
export function isGoogleNotFoundError(err: unknown): boolean {
  const gaxiosErr = err as { response?: { status?: number }; code?: string | number };
  const status = gaxiosErr.response?.status ?? gaxiosErr.code;
  return status === 404 || status === 410;
}

export async function markGoogleTokenForReconnect(
  userId: string,
  reason: GoogleConnectionStatus["reason"] = "provider_auth_failed",
): Promise<void> {
  const token = await prisma.userToken.findFirst({
    where: { userId, provider: "google" },
    select: { id: true, userId: true },
  });
  if (token) await invalidateGoogleToken(token, reason);
}

export async function getGoogleConnectionStatus(userId: string): Promise<GoogleConnectionStatus> {
  const token = await googleTokenRow(userId);
  const gmailPushConfigured = !!process.env.GMAIL_PUBSUB_TOPIC;
  if (!token) {
    return {
      connected: false,
      hasRefreshToken: false,
      expired: false,
      needsReconnect: false,
      reason: "not_connected",
      gmailPushConfigured,
      gmailPushEnabled: false,
      gmailPushExpiresAt: null,
    };
  }

  try {
    if (token.accessToken) decryptToken(token.accessToken);
    if (token.refreshToken) decryptOptional(token.refreshToken);
  } catch {
    await invalidateGoogleToken(token, "token_decryption_failed");
    return {
      connected: false,
      hasRefreshToken: false,
      expired: true,
      needsReconnect: true,
      reason: "token_decryption_failed",
      gmailPushConfigured,
      gmailPushEnabled: false,
      gmailPushExpiresAt: null,
    };
  }

  const hasRefreshToken = !!token.refreshToken;
  const expired = token.expiresAt ? token.expiresAt.getTime() < Date.now() : false;
  const watchExpiresAt = token.gmailWatchExpiresAt;
  const gmailPushEnabled = !!(watchExpiresAt && watchExpiresAt.getTime() > Date.now());

  return {
    connected: hasRefreshToken,
    hasRefreshToken,
    expired,
    needsReconnect: !hasRefreshToken,
    reason: hasRefreshToken ? null : "missing_refresh_token",
    gmailPushConfigured,
    gmailPushEnabled,
    gmailPushExpiresAt: watchExpiresAt ?? null,
  };
}

/**
 * `markUnusable: false` is for a read that must not change the user's
 * connection (the strict busy read, the read-only customer-reply queue): an
 * unusable token answers null and is left as it is, with no reconnect flag and
 * no reconnect notification. An ordinary OAuth refresh still persists.
 */
export interface ClientBuildOptions {
  markUnusable?: boolean;
}

export async function getAuthedClient(
  userId: string,
  options: ClientBuildOptions = {},
): Promise<InstanceType<typeof google.auth.OAuth2> | null> {
  const token = await googleTokenRow(userId);

  if (!token) return null;

  let accessTokenPlain = "";
  let refreshTokenPlain: string | null = null;
  try {
    accessTokenPlain = token.accessToken ? decryptToken(token.accessToken) : "";
    refreshTokenPlain = decryptOptional(token.refreshToken);
  } catch {
    if (options.markUnusable !== false) {
      await invalidateGoogleToken(token, "token_decryption_failed");
    }
    return null;
  }

  // Must have a refresh_token to maintain long-lived connection
  if (!refreshTokenPlain) {
    const isExpired = token.expiresAt && token.expiresAt.getTime() < Date.now();
    if (isExpired || !accessTokenPlain) {
      console.warn(
        `[GOOGLE] No refresh_token and token expired for user ${userId} — needs reconnect`,
      );
      return null;
    }
    console.warn(
      `[GOOGLE] No refresh_token for user ${userId} — token will expire and sync will fail`,
    );
  }

  const oauth2 = getOAuth2Client();
  oauth2.setCredentials({
    access_token: accessTokenPlain,
    refresh_token: refreshTokenPlain,
    expiry_date: token.expiresAt ? token.expiresAt.getTime() : undefined,
  });

  // Auto-refresh expired tokens — persist BOTH access and refresh tokens (encrypted at rest).
  // Uses optimistic locking against expiresAt so a slower concurrent refresh cannot clobber
  // a newer one already written by a parallel request. Refresh-token rotation writes
  // unconditionally because Google revokes the old refresh_token the moment a new one is issued.
  oauth2.on("tokens", async (newTokens) => {
    try {
      await persistRefreshedGoogleToken(token.id, userId, newTokens);
    } catch (err) {
      logDbFailure("[GOOGLE] Failed to persist refreshed token", err, {
        level: "error",
        ids: { userId },
      });
    }
  });

  return oauth2;
}

export type RefreshTokenDecision =
  | { write: false; reason: "noop_empty_callback" | "noop_no_expiry" }
  | {
      write: true;
      mode: "rotate";
      accessTokenPlain: string;
      refreshTokenPlain: string;
      expiresAt: Date | null;
    }
  | {
      write: true;
      mode: "optimistic";
      accessTokenPlain: string;
      expiresAt: Date;
    };

/**
 * Pure decision function — given a Google `oauth2.on("tokens")` payload, decide
 * what (if anything) should be persisted. Exported for unit tests.
 *
 * - Rotation (new refresh_token present) MUST be persisted unconditionally; the
 *   old refresh_token is revoked the instant Google issues a new one.
 * - Otherwise we treat the write as optimistic against the stored expiry —
 *   skipped if a later expiry has already been written, so a stale concurrent
 *   refresh cannot win the race.
 */
export function decideRefreshTokenWrite(newTokens: {
  access_token?: string | null;
  refresh_token?: string | null;
  expiry_date?: number | null;
}): RefreshTokenDecision {
  if (!newTokens.access_token && !newTokens.refresh_token) {
    return { write: false, reason: "noop_empty_callback" };
  }

  const expiresAt = newTokens.expiry_date ? new Date(newTokens.expiry_date) : null;
  const access = newTokens.access_token ?? "";

  if (newTokens.refresh_token) {
    return {
      write: true,
      mode: "rotate",
      accessTokenPlain: access,
      refreshTokenPlain: newTokens.refresh_token,
      expiresAt,
    };
  }

  if (!expiresAt) {
    return { write: false, reason: "noop_no_expiry" };
  }

  return {
    write: true,
    mode: "optimistic",
    accessTokenPlain: access,
    expiresAt,
  };
}

async function persistRefreshedGoogleToken(
  tokenId: string,
  userId: string,
  newTokens: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
  },
): Promise<void> {
  const decision = decideRefreshTokenWrite(newTokens);
  if (!decision.write) return;

  if (decision.mode === "rotate") {
    await prisma.userToken.update({
      where: { id: tokenId },
      data: {
        accessToken: encryptToken(decision.accessTokenPlain),
        refreshToken: encryptOptional(decision.refreshTokenPlain),
        expiresAt: decision.expiresAt,
      },
    });
    console.log(`[GOOGLE] Token refreshed for user ${userId} (new refresh_token saved)`);
    return;
  }

  // optimistic: only overwrite when our new expiry is strictly later than what's stored
  const result = await prisma.userToken.updateMany({
    where: {
      id: tokenId,
      OR: [{ expiresAt: null }, { expiresAt: { lt: decision.expiresAt } }],
    },
    data: {
      accessToken: encryptToken(decision.accessTokenPlain),
      expiresAt: decision.expiresAt,
    },
  });

  if (result.count === 0) {
    console.log(
      `[GOOGLE] Skipped stale token write for user ${userId} (newer token already stored)`,
    );
  } else {
    console.log(`[GOOGLE] Token refreshed for user ${userId}`);
  }
}

/**
 * The OAuth2 client of ONE SECONDARY calendar account the user linked, built from
 * the LinkedCalendarAccount row the provider seam's dispatcher already loaded (so
 * a conflict check costs no read per account beyond the listing). Mirrors
 * getAuthedClient (decrypt + auto-refresh), tagged with the row's id and email. A
 * row whose token can't be decrypted, or that holds no token at all, answers null
 * and is flagged for reconnect: the primary account and the other linked accounts
 * still work. Only called for GOOGLE rows (the dispatcher routes by provider): a
 * CalDAV row has no OAuth token and an OUTLOOK row is not a Google client.
 */
export function buildLinkedCalendarClient(
  userId: string,
  row: Pick<LinkedCalendarAccount, "id" | "email" | "accessToken" | "refreshToken" | "expiresAt">,
  options: ClientBuildOptions = {},
): { client: InstanceType<typeof google.auth.OAuth2>; id: string; email: string } | null {
  const flag = () => {
    if (options.markUnusable !== false) flagLinkedCalendarForReconnect(userId, row.id);
  };
  let accessTokenPlain = "";
  let refreshTokenPlain: string | null = null;
  try {
    accessTokenPlain = row.accessToken ? decryptToken(row.accessToken) : "";
    refreshTokenPlain = decryptOptional(row.refreshToken);
  } catch {
    // Undecryptable token can only be fixed by a re-link — flag it (fire-and-
    // forget) so the UI prompts a reconnect, then report it unusable.
    console.warn(`[GOOGLE] Skipping linked calendar ${row.id} — token decrypt failed`);
    flag();
    return null;
  }
  if (!accessTokenPlain && !refreshTokenPlain) {
    // Empty tokens (corruption / prior invalidation): flag for reconnect so the
    // calendar surfaces a re-link prompt instead of silently dropping out of
    // free/busy (mirror of the decrypt-failure branch above).
    console.warn(`[GOOGLE] Linked calendar ${row.id} has empty tokens — flagging for reconnect`);
    flag();
    return null;
  }

  const oauth2 = getOAuth2Client();
  oauth2.setCredentials({
    access_token: accessTokenPlain,
    refresh_token: refreshTokenPlain,
    expiry_date: row.expiresAt ? row.expiresAt.getTime() : undefined,
  });
  oauth2.on("tokens", async (newTokens) => {
    try {
      await persistRefreshedLinkedToken(row.id, userId, newTokens);
    } catch (err) {
      logDbFailure("[GOOGLE] Failed to persist refreshed linked-calendar token", err, {
        level: "error",
        ids: { userId },
      });
    }
  });
  return { client: oauth2, id: row.id, email: row.email };
}

function flagLinkedCalendarForReconnect(userId: string, linkedAccountId: string): void {
  void markLinkedCalendarForReconnect(userId, linkedAccountId).catch((markErr) => {
    logDbFailure("[GOOGLE] Failed to flag linked calendar for reconnect", markErr, {
      level: "error",
      ids: { linkedAccountId },
    });
    captureDbFailure("[GOOGLE] Failed to flag linked calendar for reconnect", markErr, {
      tags: { scope: "gmail.linked-calendar.mark-reconnect" },
    });
  });
}

async function persistRefreshedLinkedToken(
  rowId: string,
  userId: string,
  newTokens: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
  },
): Promise<void> {
  const decision = decideRefreshTokenWrite(newTokens);
  if (!decision.write) {
    // A "tokens" callback with a usable access_token means the token is healthy
    // again even when we skip the DB persist (no expiry to reason about
    // staleness). Clear any stale needsReconnect so a re-authorized calendar
    // doesn't stay stuck showing "Reconnect needed". Best-effort.
    if (newTokens.access_token) {
      await prisma.linkedCalendarAccount
        .updateMany({ where: { id: rowId, userId }, data: { needsReconnect: false } })
        .catch((err) => {
          logDbFailure("[GOOGLE] Failed to clear reconnect flag for linked calendar", err, {
            level: "error",
            ids: { rowId },
          });
        });
    }
    return;
  }

  // Both writes are scoped by { id, userId } (not id alone): the row id is a
  // UUID already filtered by userId by the dispatcher, but scoping the
  // write too makes this function safe to reuse from any future call site and
  // can never touch another user's row.
  // A successful refresh means the token is healthy again — clear any stale
  // needsReconnect flag (mirror of persistRefreshedInboxToken).
  if (decision.mode === "rotate") {
    await prisma.linkedCalendarAccount.updateMany({
      where: { id: rowId, userId },
      data: {
        accessToken: encryptToken(decision.accessTokenPlain),
        refreshToken: encryptOptional(decision.refreshTokenPlain),
        expiresAt: decision.expiresAt,
        needsReconnect: false,
      },
    });
    return;
  }

  const result = await prisma.linkedCalendarAccount.updateMany({
    where: {
      id: rowId,
      userId,
      OR: [{ expiresAt: null }, { expiresAt: { lt: decision.expiresAt } }],
    },
    data: {
      accessToken: encryptToken(decision.accessTokenPlain),
      expiresAt: decision.expiresAt,
      needsReconnect: false,
    },
  });
  if (result.count === 0) {
    console.log(`[GOOGLE] Skipped stale linked-calendar token write for user ${userId}`);
  }
}

// ─── Linked (secondary) full inboxes — multi-account sync ─────────────────────
// Mirrors the linked-calendar client helpers above, but for LinkedInboxAccount
// (full gmail scopes). Kept separate from the primary getAuthedClient so the
// single-account UserToken path is never touched.

async function persistRefreshedInboxToken(
  rowId: string,
  userId: string,
  newTokens: {
    access_token?: string | null;
    refresh_token?: string | null;
    expiry_date?: number | null;
  },
): Promise<void> {
  const decision = decideRefreshTokenWrite(newTokens);
  if (!decision.write) {
    // A "tokens" callback with a usable access_token means the token is healthy
    // again even when we skip the DB persist. Clear any stale needsReconnect so a
    // re-authorized inbox doesn't stay stuck showing "Reconnect needed".
    if (newTokens.access_token) {
      await prisma.linkedInboxAccount
        .updateMany({ where: { id: rowId, userId }, data: { needsReconnect: false } })
        .catch((err) => {
          logDbFailure("[GOOGLE] Failed to clear reconnect flag for linked inbox", err, {
            level: "error",
            ids: { rowId },
          });
        });
    }
    return;
  }
  // A successful refresh means the token is healthy again — clear any stale
  // needsReconnect flag so a previously-revoked inbox that the user re-authorized
  // stops showing the reconnect prompt without needing a full re-link.
  if (decision.mode === "rotate") {
    await prisma.linkedInboxAccount.updateMany({
      where: { id: rowId, userId },
      data: {
        accessToken: encryptToken(decision.accessTokenPlain),
        refreshToken: encryptOptional(decision.refreshTokenPlain),
        expiresAt: decision.expiresAt,
        needsReconnect: false,
      },
    });
    return;
  }
  const result = await prisma.linkedInboxAccount.updateMany({
    where: {
      id: rowId,
      userId,
      OR: [{ expiresAt: null }, { expiresAt: { lt: decision.expiresAt } }],
    },
    data: {
      accessToken: encryptToken(decision.accessTokenPlain),
      expiresAt: decision.expiresAt,
      needsReconnect: false,
    },
  });
  if (result.count === 0) {
    console.log(`[GOOGLE] Skipped stale linked-inbox token write for user ${userId}`);
  }
}

function flagLinkedInboxForReconnect(userId: string, linkedInboxAccountId: string): void {
  void markLinkedInboxForReconnect(userId, linkedInboxAccountId).catch((markErr) => {
    logDbFailure("[GOOGLE] Failed to flag linked inbox for reconnect", markErr, {
      level: "error",
      ids: { linkedInboxAccountId },
    });
    captureDbFailure("[GOOGLE] Failed to flag linked inbox for reconnect", markErr, {
      tags: { scope: "gmail.linked-inbox.mark-reconnect" },
    });
  });
}

function buildInboxOAuthClient(
  // accessToken is nullable since the provider column landed: IMAP rows never
  // carry one. A null here means "not an OAuth-usable row" — same treatment as
  // an undecryptable token below: flag for reconnect, return null, never throw.
  row: {
    id: string;
    accessToken: string | null;
    refreshToken: string | null;
    expiresAt: Date | null;
  },
  userId: string,
  options: ClientBuildOptions = {},
): InstanceType<typeof google.auth.OAuth2> | null {
  // markUnusable: false (a read-only caller) answers null for an unusable row
  // without flagging it or sending a reconnect notification.
  const flag = () => {
    if (options.markUnusable !== false) flagLinkedInboxForReconnect(userId, row.id);
  };
  let accessTokenPlain = "";
  let refreshTokenPlain: string | null = null;
  try {
    accessTokenPlain = row.accessToken ? decryptToken(row.accessToken) : "";
    refreshTokenPlain = decryptOptional(row.refreshToken);
  } catch (err) {
    // A permanently undecryptable linked token (key rotation / at-rest
    // corruption) can only be fixed by a re-link, so flag it for reconnect AND
    // surface it to an operator. Fire-and-forget (this fn is sync) but never
    // silent on failure of the flag write itself.
    console.warn(`[GOOGLE] Skipping linked inbox ${row.id} — token decrypt failed`);
    captureDbFailure("[GOOGLE] Skipping linked inbox — token decrypt failed", err, {
      tags: { scope: "gmail.linked-inbox.decrypt" },
      extra: { rowId: row.id, userId },
    });
    flag();
    return null;
  }
  if (!accessTokenPlain && !refreshTokenPlain) {
    // Both tokens decrypted to empty (at-rest corruption / prior invalidation):
    // the inbox can't sync and only a re-link fixes it. Flag it so the UI prompts
    // a reconnect instead of the inbox silently vanishing from the sync fan-out
    // (mirror of the decrypt-failure branch above).
    console.warn(`[GOOGLE] Linked inbox ${row.id} has empty tokens — flagging for reconnect`);
    flag();
    return null;
  }

  const oauth2 = getOAuth2Client();
  oauth2.setCredentials({
    access_token: accessTokenPlain,
    refresh_token: refreshTokenPlain,
    expiry_date: row.expiresAt ? row.expiresAt.getTime() : undefined,
  });
  oauth2.on("tokens", async (newTokens) => {
    try {
      await persistRefreshedInboxToken(row.id, userId, newTokens);
    } catch (err) {
      logDbFailure("[GOOGLE] Failed to persist refreshed linked-inbox token", err, {
        level: "error",
        ids: { userId },
      });
    }
  });
  return oauth2;
}

/**
 * One OAuth2 client per LINKED (secondary) full inbox, for multi-account sync.
 * A corrupt/undecryptable row is skipped, never fatal, so one bad linked inbox
 * can't break sync for the primary or the other linked accounts. Returns the
 * row id + email alongside the client so the caller can attribute synced mail
 * (EmailMessage.linkedInboxAccountId).
 */
export async function getLinkedInboxClients(
  userId: string,
): Promise<Array<{ client: InstanceType<typeof google.auth.OAuth2>; id: string; email: string }>> {
  // provider: GOOGLE — this fan-out builds OAuth clients; once IMAP rows share
  // the table (Phase 0b) they must not land here or the empty-token branch in
  // buildInboxOAuthClient would flag every one of them for "reconnect".
  const rows = await prisma.linkedInboxAccount.findMany({
    where: { userId, provider: "GOOGLE" },
  });
  const clients: Array<{
    client: InstanceType<typeof google.auth.OAuth2>;
    id: string;
    email: string;
  }> = [];
  for (const row of rows) {
    const client = buildInboxOAuthClient(row, userId);
    if (client) clients.push({ client, id: row.id, email: row.email });
  }
  return clients;
}

/**
 * OAuth2 client for ONE linked inbox (by row id, scoped to userId). Used to act
 * on mail that was synced from a specific secondary inbox (e.g. archive/reply).
 * Returns null if the row is missing or its token is unusable.
 */
export async function getAuthedInboxClient(
  userId: string,
  linkedInboxAccountId: string,
  options: ClientBuildOptions = {},
): Promise<InstanceType<typeof google.auth.OAuth2> | null> {
  const row = await prisma.linkedInboxAccount.findFirst({
    // provider-scoped for the same reason as getLinkedInboxClients: this
    // function's contract is "an OAuth2 client or null", which only a GOOGLE
    // row can satisfy.
    where: { id: linkedInboxAccountId, userId, provider: "GOOGLE" },
  });
  if (!row) return null;
  return buildInboxOAuthClient(row, userId, options);
}

/**
 * Resolve ONE linked inbox's OAuth client together with its address and id, for
 * a single-message re-sync (undo after untrash/unarchive) that must fetch from
 * and stamp against the linked account — not the primary, where the message id
 * does not exist. Returns null if the row is missing or its token is unusable.
 */
export async function getAuthedInboxAccount(
  userId: string,
  linkedInboxAccountId: string,
): Promise<{ client: InstanceType<typeof google.auth.OAuth2>; id: string; email: string } | null> {
  const row = await prisma.linkedInboxAccount.findFirst({
    // provider-scoped like getAuthedInboxClient: the contract is an OAuth2
    // client, which only a GOOGLE row can satisfy (NAVER rows share the table
    // since Phase 0b).
    where: { id: linkedInboxAccountId, userId, provider: "GOOGLE" },
  });
  if (!row) return null;
  const client = buildInboxOAuthClient(row, userId);
  if (!client) return null;
  return { client, id: row.id, email: row.email };
}

/**
 * Resolve the Gmail OAuth client to ACT on a message: the primary account by
 * default, or a specific linked secondary inbox when the message belongs to one
 * (EmailMessage.linkedInboxAccountId). This is what makes multi-account actions
 * (archive/read/star/trash) hit the right account instead of always the primary.
 * `options` (ClientBuildOptions) passes through to either builder, so a
 * read-only caller can ask that an unusable token not be marked for reconnect.
 */
export async function resolveMailClient(
  userId: string,
  linkedInboxAccountId?: string | null,
  options: ClientBuildOptions = {},
): Promise<InstanceType<typeof google.auth.OAuth2> | null> {
  return linkedInboxAccountId
    ? getAuthedInboxClient(userId, linkedInboxAccountId, options)
    : getAuthedClient(userId, options);
}

/**
 * The reconnect alert for a linked inbox whose `needsReconnect` flag the caller
 * has just set itself (the IMAP poll, which flags conditionally on the stored
 * password). Same once-a-day dedupe and best-effort contract as the mark-* paths,
 * except with `stoppedAt` (the poll's 4th refused login stopped it): then once per
 * stop, under that stop's own key (notify/reconnect-notification.ts).
 */
export async function notifyLinkedInboxReconnect(
  userId: string,
  linkedInboxAccountId: string,
  provider: ReconnectProvider,
  opts?: { stoppedAt?: Date },
): Promise<void> {
  await notifyGmailReconnect(userId, linkedInboxAccountId, provider, opts?.stoppedAt);
}

/**
 * Durably flag ONE linked inbox as needing a re-link (its token is revoked or
 * undecryptable). Scoped by {id, userId} so it can only touch the caller's own
 * linked account. Cleared on a successful token refresh or re-link. This is what
 * turns a silently-rotting linked inbox into a visible "Reconnect" prompt — at
 * scale, revoked linked tokens are routine, not an edge case.
 */
export async function markLinkedInboxForReconnect(
  userId: string,
  linkedInboxAccountId: string,
  // Which product name the reconnect alert speaks (Phase 3B): the DB write
  // is provider-agnostic, the notification copy is not. GOOGLE default keeps
  // every existing caller unchanged.
  provider: ReconnectProvider = "GOOGLE",
): Promise<void> {
  const { count } = await prisma.linkedInboxAccount.updateMany({
    where: { id: linkedInboxAccountId, userId },
    data: { needsReconnect: true },
  });
  // Same active alert as the primary token path, scoped per linked account.
  // Only when the {id, userId} scope actually matched — a miss means the
  // account isn't this user's (or is gone), so there is nothing to reconnect.
  if (count > 0) await notifyGmailReconnect(userId, linkedInboxAccountId, provider);
}

/**
 * Durably flag ONE linked CALENDAR as needing a re-link (token revoked or
 * undecryptable). Scoped by {id, userId}. Cleared on a successful token refresh
 * or re-link. Mirror of markLinkedInboxForReconnect — a revoked linked calendar
 * would otherwise silently drop out of free/busy with no user-visible signal.
 */
export async function markLinkedCalendarForReconnect(
  userId: string,
  linkedCalendarAccountId: string,
): Promise<void> {
  await prisma.linkedCalendarAccount.updateMany({
    where: { id: linkedCalendarAccountId, userId },
    data: { needsReconnect: true },
  });
}

/**
 * Route a Gmail auth error to the RIGHT account. A linked-inbox failure must
 * never poison the primary connection (markGoogleTokenForReconnect is
 * userId-keyed) — it flags only that linked row; a primary failure flags the
 * primary token. Used by every mail action so a revoked account of either kind
 * surfaces a reconnect prompt instead of failing silently.
 */
export async function markInboxForReconnect(
  userId: string,
  linkedInboxAccountId?: string | null,
): Promise<void> {
  if (linkedInboxAccountId) await markLinkedInboxForReconnect(userId, linkedInboxAccountId);
  else await markGoogleTokenForReconnect(userId);
}

// ── Assistant read tools (list_emails / read_email / read_thread) ───────────
//
// These answer questions about the user's mail across EVERY connected inbox:
// the primary Google account, each linked Gmail account (searched live through
// its own OAuth client — never the primary's), and the mailboxes Klorn mirrors
// locally (IMAP presets, Outlook, the Klorn address), searched in the database.
// A failure on one account is reported in `accounts[]` and never fails the call.

type OAuthClient = InstanceType<typeof google.auth.OAuth2>;

/** One connected mailbox the read tools can search or read from. */
interface MailAccountRef {
  /** LinkedInboxAccount id; null = the primary Google account. */
  linkedInboxAccountId: string | null;
  /** The mailbox address, as the tool results label it. */
  email: string;
  provider: string;
  /** true = searched/read live through the Gmail API; false = the local mirror. */
  live: boolean;
  /** Gmail accounts only: the OAuth client, or null when its token is unusable. */
  client: OAuthClient | null;
}

export interface MailAccountStatus {
  account: string;
  provider: string;
  status: "ok" | "error";
  count: number;
  error?: string;
  note?: string;
}

export interface ListedEmail {
  id: string;
  threadId: string | null;
  account: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
  labels: string[];
}

/** Hard ceiling on list_emails results (the tool advertises 50). */
export const LIST_EMAILS_MAX = 50;
/** Concurrent messages.get calls for one list_emails, across all accounts. */
const LIST_DETAIL_CONCURRENCY = 6;
/** read_email body cap, in characters. */
export const READ_BODY_MAX_CHARS = 20_000;
/** read_thread keeps the newest this-many messages. */
export const THREAD_MAX_MESSAGES = 25;
/** read_thread total body budget, shared by its messages. */
const THREAD_TOTAL_BODY_CHARS = 48_000;
const THREAD_MESSAGE_MIN_CHARS = 1_500;
const THREAD_MESSAGE_MAX_CHARS = 8_000;

const PRIMARY_LABEL = "primary";

/** Every mailbox the user has connected, primary first, in link order. */
async function listMailAccounts(userId: string): Promise<MailAccountRef[]> {
  const [primaryToken, linkedRows] = await Promise.all([
    prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { googleEmail: true },
    }),
    prisma.linkedInboxAccount.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ]);
  const accounts: MailAccountRef[] = [];
  if (primaryToken) {
    accounts.push({
      linkedInboxAccountId: null,
      email: primaryToken.googleEmail || PRIMARY_LABEL,
      provider: "GOOGLE",
      live: true,
      client: await getAuthedClient(userId),
    });
  }
  for (const row of linkedRows ?? []) {
    const isGoogle = row.provider === "GOOGLE";
    accounts.push({
      linkedInboxAccountId: row.id,
      email: row.email,
      provider: row.provider,
      live: isGoogle,
      // Same per-row builder the sync fan-out uses: an unusable token flags
      // only THIS linked row for reconnect and yields null.
      client: isGoogle ? buildInboxOAuthClient(row, userId) : null,
    });
  }
  return accounts;
}

/**
 * The accounts an `account` hint names: "primary", an exact address, part of an
 * address ("usc.edu", "naver"), or a provider name ("icloud"). Empty = no match.
 */
function matchAccounts(accounts: MailAccountRef[], hint: string): MailAccountRef[] {
  const h = hint.trim().toLowerCase();
  if (!h) return accounts;
  if (h === PRIMARY_LABEL) return accounts.filter((a) => a.linkedInboxAccountId === null);
  const exact = accounts.filter((a) => a.email.toLowerCase() === h);
  if (exact.length > 0) return exact;
  const partial = accounts.filter((a) => a.email.toLowerCase().includes(h));
  if (partial.length > 0) return partial;
  return accounts.filter((a) => a.provider.toLowerCase() === h);
}

/** `accounts` with the ones `hint` names moved to the front. */
function preferAccounts(accounts: MailAccountRef[], hint?: string): MailAccountRef[] {
  if (!hint?.trim()) return accounts;
  const preferred = matchAccounts(accounts, hint);
  return [...preferred, ...accounts.filter((a) => !preferred.includes(a))];
}

function httpStatus(err: unknown): number | undefined {
  const e = err as { response?: { status?: number }; code?: unknown; status?: unknown };
  const status = e.response?.status ?? e.code ?? e.status;
  return typeof status === "number" ? status : undefined;
}

/** 404/410 = gone; 400 = an id this account doesn't recognize (another account's id). */
function isMissingOnAccount(err: unknown): boolean {
  if (isGoogleNotFoundError(err)) return true;
  return httpStatus(err) === 400;
}

const RECONNECT_ERROR = "This Gmail account needs to be reconnected.";

/** Auth failure → flag the RIGHT account (linked row or primary) for reconnect. */
async function noteGmailAuthFailure(userId: string, account: MailAccountRef): Promise<void> {
  try {
    await markInboxForReconnect(userId, account.linkedInboxAccountId);
  } catch (err) {
    logDbFailure("[gmail] read-tool reconnect flag failed", err, { ids: { userId } });
  }
}

function timestampOf(internalDate: string | null | undefined, dateHeader: string): number {
  const fromInternal = Number(internalDate);
  if (Number.isFinite(fromInternal) && fromInternal > 0) return fromInternal;
  const parsed = Date.parse(dateHeader);
  return Number.isNaN(parsed) ? 0 : parsed;
}

type TimedEmail = ListedEmail & { ts: number };

interface AccountListing {
  emails: TimedEmail[];
  status: MailAccountStatus;
}

function failedListing(account: MailAccountRef, error: string): AccountListing {
  return {
    emails: [],
    status: {
      account: account.email,
      provider: account.provider,
      status: "error",
      count: 0,
      error,
    },
  };
}

async function listGmailAccount(
  userId: string,
  account: MailAccountRef,
  max: number,
  q: string | undefined,
  sem: Semaphore,
): Promise<AccountListing> {
  if (!account.client) return failedListing(account, RECONNECT_ERROR);
  const gmail = google.gmail({ version: "v1", auth: account.client });
  try {
    // No query → the inbox, as before. A query searches like Gmail's own search
    // box (every folder but spam/trash), so in:sent / in:anywhere / to: work;
    // forcing labelIds INBOX here made every sent-mail search return nothing.
    const res = await gmail.users.messages.list({
      userId: "me",
      maxResults: max,
      ...(q ? { q } : { labelIds: ["INBOX"] }),
    });
    const ids = (res.data.messages ?? [])
      .map((m) => m.id)
      .filter((id): id is string => Boolean(id))
      .slice(0, max);
    const fetched = await Promise.all(
      ids.map((id) =>
        sem.run(async (): Promise<TimedEmail | null> => {
          try {
            const detail = await gmail.users.messages.get({
              userId: "me",
              id,
              format: "metadata",
              metadataHeaders: ["From", "To", "Cc", "Subject", "Date"],
            });
            const headers = detail.data.payload?.headers ?? [];
            const date = headerValue(headers, "Date");
            return {
              id,
              threadId: detail.data.threadId ?? null,
              account: account.email,
              from: headerValue(headers, "From"),
              to: headerValue(headers, "To"),
              subject: wrapUntrusted(headerValue(headers, "Subject"), "email:subject"),
              date,
              snippet: wrapUntrusted(detail.data.snippet, "email:snippet"),
              // Gmail's labelIds carries SENT / INBOX / UNREAD / CATEGORY_* —
              // tells the model which side of a conversation a hit is on.
              labels: detail.data.labelIds ?? [],
              ts: timestampOf(detail.data.internalDate, date),
            };
          } catch (err) {
            // Deleted between list and get: skip. Auth: abort this account.
            if (isGoogleNotFoundError(err)) return null;
            if (isGoogleAuthError(err)) throw err;
            logDbFailure("[gmail] list_emails detail skipped", err, { ids: { userId } });
            return null;
          }
        }),
      ),
    );
    const emails = fetched.filter((e): e is TimedEmail => e !== null);
    return {
      emails,
      status: {
        account: account.email,
        provider: account.provider,
        status: "ok",
        count: emails.length,
      },
    };
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await noteGmailAuthFailure(userId, account);
      return failedListing(account, RECONNECT_ERROR);
    }
    logDbFailure("[gmail] list_emails account search failed", err, { ids: { userId } });
    return failedListing(account, "Search failed for this inbox; try again shortly.");
  }
}

async function listLocalAccount(
  userId: string,
  account: MailAccountRef,
  max: number,
  parsed: ParsedMailQuery,
): Promise<AccountListing> {
  const linkedId = account.linkedInboxAccountId;
  if (!linkedId) return failedListing(account, "Not searchable.");
  const notes: string[] = [];
  if (parsed.folder === "sent") {
    notes.push("Sent mail is not synced for this inbox; only received mail is searchable.");
  }
  if (parsed.ignored.length > 0) {
    notes.push(
      `Ignored search operators not supported for this inbox: ${parsed.ignored.join(" ")}`,
    );
  }
  try {
    const rows = await searchLocalMail(userId, linkedId, parsed, max);
    const emails: TimedEmail[] = rows.map((row) => ({
      id: row.id,
      threadId: row.threadId,
      account: account.email,
      from: row.from,
      to: row.to,
      subject: wrapUntrusted(row.subject, "email:subject"),
      date: row.receivedAt.toISOString(),
      snippet: wrapUntrusted(row.snippet, "email:snippet"),
      labels: row.labels,
      ts: row.receivedAt.getTime(),
    }));
    return {
      emails,
      status: {
        account: account.email,
        provider: account.provider,
        status: "ok",
        count: emails.length,
        ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
      },
    };
  } catch (err) {
    logDbFailure("[gmail] list_emails local search failed", err, { ids: { userId } });
    return failedListing(account, "Search failed for this inbox; try again shortly.");
  }
}

function clampListMax(maxResults: number): number {
  const n = Number.isFinite(maxResults) ? Math.floor(maxResults) : 10;
  return Math.min(Math.max(n, 1), LIST_EMAILS_MAX);
}

/**
 * Search (or, with no query, list the inbox of) every connected mailbox, merged
 * newest first and tagged with the account each hit came from. `query` uses
 * Gmail search syntax; `opts.account` restricts to the mailbox(es) it names.
 */
export async function listEmails(
  userId: string,
  maxResults = 10,
  query?: string,
  opts: { account?: string } = {},
): Promise<
  | { error: string; accounts?: MailAccountStatus[] }
  | { emails: ListedEmail[]; accounts: MailAccountStatus[]; query?: string }
> {
  const max = clampListMax(maxResults);
  const q = query?.trim() || undefined;
  const all = await listMailAccounts(userId);
  if (all.length === 0) {
    return { error: "No mail account connected. Please connect Gmail or another inbox first." };
  }
  const accounts = opts.account?.trim() ? matchAccounts(all, opts.account) : all;
  if (accounts.length === 0) {
    return {
      error: `No connected inbox matches "${opts.account}". Connected inboxes: ${all.map((a) => a.email).join(", ")}`,
    };
  }

  const parsed = parseMailQuery(q);
  const sem = new Semaphore(LIST_DETAIL_CONCURRENCY);
  const listings = await Promise.all(
    accounts.map((account) =>
      account.live
        ? listGmailAccount(userId, account, max, q, sem)
        : listLocalAccount(userId, account, max, parsed),
    ),
  );
  const statuses = listings.map((l) => l.status);
  if (statuses.every((s) => s.status === "error")) {
    return { error: "Could not search any connected inbox.", accounts: statuses };
  }
  const emails = listings
    .flatMap((l) => l.emails)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, max)
    .map(({ ts: _ts, ...email }) => email);
  return { emails, accounts: statuses, ...(q ? { query: q } : {}) };
}

/** One message as the read tools return it (subject/body wrapped as untrusted). */
export interface MessageView {
  id: string;
  threadId: string | null;
  from: string;
  to: string;
  cc: string;
  date: string;
  subject: string;
  labels: string[];
  /** true when the user sent it (Gmail SENT label). */
  sent: boolean;
  attachments: string[];
  body: string;
  bodyFormat: BodyFormat;
  truncated: boolean;
}

function gmailMessageView(message: gmail_v1.Schema$Message, maxChars: number): MessageView {
  const headers = message.payload?.headers ?? [];
  const extracted = extractGmailText(message.payload);
  const capped = capText(extracted.text, maxChars);
  const labels = message.labelIds ?? [];
  const internal = Number(message.internalDate);
  const date =
    headerValue(headers, "Date") ||
    (Number.isFinite(internal) && internal > 0 ? new Date(internal).toISOString() : "");
  return {
    id: message.id ?? "",
    threadId: message.threadId ?? null,
    from: headerValue(headers, "From"),
    to: headerValue(headers, "To"),
    cc: headerValue(headers, "Cc"),
    date,
    subject: wrapUntrusted(headerValue(headers, "Subject"), "email:subject"),
    labels,
    sent: labels.includes("SENT"),
    attachments: extracted.attachments,
    body: wrapUntrusted(capped.text, "email:body"),
    bodyFormat: extracted.format,
    truncated: capped.truncated,
  };
}

const STORED_ROW_SELECT = {
  id: true,
  gmailId: true,
  threadId: true,
  linkedInboxAccountId: true,
  from: true,
  to: true,
  cc: true,
  subject: true,
  body: true,
  htmlBody: true,
  labels: true,
  receivedAt: true,
  attachments: { select: { filename: true }, take: 30 },
} satisfies Prisma.EmailMessageSelect;

type StoredRow = Prisma.EmailMessageGetPayload<{ select: typeof STORED_ROW_SELECT }>;

function storedMessageView(row: StoredRow, maxChars: number): MessageView {
  const stored = storedBodyText(row.body, row.htmlBody);
  const capped = capText(stored.text, maxChars);
  const labels = row.labels ?? [];
  return {
    id: row.id,
    threadId: row.threadId,
    from: row.from,
    to: row.to,
    cc: row.cc ?? "",
    date: row.receivedAt.toISOString(),
    subject: wrapUntrusted(row.subject, "email:subject"),
    labels,
    sent: labels.includes("SENT"),
    attachments: (row.attachments ?? []).map((a) => a.filename),
    body: wrapUntrusted(capped.text, "email:body"),
    bodyFormat: stored.format,
    truncated: capped.truncated,
  };
}

type GmailFetch<T> = { ok: true; value: T } | { ok: false; reason: "missing" | "auth" | "error" };

async function gmailCall<T>(
  userId: string,
  account: MailAccountRef,
  call: (gmail: gmail_v1.Gmail) => Promise<T>,
): Promise<GmailFetch<T>> {
  if (!account.client) return { ok: false, reason: "auth" };
  try {
    return { ok: true, value: await call(google.gmail({ version: "v1", auth: account.client })) };
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await noteGmailAuthFailure(userId, account);
      return { ok: false, reason: "auth" };
    }
    if (isMissingOnAccount(err)) return { ok: false, reason: "missing" };
    logDbFailure("[gmail] read tool fetch failed", err, { ids: { userId } });
    return { ok: false, reason: "error" };
  }
}

function fetchGmailMessage(userId: string, account: MailAccountRef, id: string) {
  return gmailCall(userId, account, async (gmail) => {
    const res = await gmail.users.messages.get({ userId: "me", id, format: "full" });
    return res.data;
  });
}

const STALE_COPY_NOTE: Record<"missing" | "auth" | "error", string> = {
  missing:
    "This message is no longer in the mailbox (deleted or moved); showing Klorn's synced copy.",
  auth: "This account needs to be reconnected; showing Klorn's synced copy.",
  error: "The mailbox could not be reached; showing Klorn's synced copy.",
};

/**
 * The full content of one email, from the mailbox it belongs to. A message in
 * Klorn's mirror is read from its own account (a linked Gmail inbox through its
 * own client; an IMAP/Outlook/Klorn mailbox from the synced copy). An id Klorn
 * never synced (sent mail, older mail, a search hit) is looked up live in each
 * Gmail account, the `opts.account` one first.
 */
export async function readEmail(
  userId: string,
  emailId: string,
  opts: { account?: string } = {},
): Promise<
  | { error: string }
  | (MessageView & { account: string; provider: string; source: "live" | "synced"; note?: string })
> {
  const id = emailId.trim();
  if (!id) return { error: "email_id is required." };
  const [row, accounts] = await Promise.all([
    findUserEmail(userId, id, STORED_ROW_SELECT),
    listMailAccounts(userId),
  ]);

  if (row) {
    const account = accounts.find((a) => a.linkedInboxAccountId === row.linkedInboxAccountId);
    let note: string | undefined;
    if (account?.live) {
      const live = await fetchGmailMessage(userId, account, row.gmailId);
      if (live.ok) {
        return {
          ...gmailMessageView(live.value, READ_BODY_MAX_CHARS),
          account: account.email,
          provider: account.provider,
          source: "live",
        };
      }
      note = STALE_COPY_NOTE[live.reason];
    }
    return {
      ...storedMessageView(row, READ_BODY_MAX_CHARS),
      account: account?.email ?? (row.linkedInboxAccountId ? "unlinked inbox" : PRIMARY_LABEL),
      provider: account?.provider ?? "GOOGLE",
      source: "synced",
      ...(note ? { note } : {}),
    };
  }

  const candidates = preferAccounts(
    accounts.filter((a) => a.live),
    opts.account,
  );
  if (candidates.length === 0) return { error: "Email not found." };
  for (const account of candidates) {
    const live = await fetchGmailMessage(userId, account, id);
    if (live.ok) {
      return {
        ...gmailMessageView(live.value, READ_BODY_MAX_CHARS),
        account: account.email,
        provider: account.provider,
        source: "live",
      };
    }
  }
  return { error: "Email not found in any connected inbox." };
}

export interface ThreadView {
  threadId: string | null;
  account: string;
  provider: string;
  source: "live" | "synced";
  /** Messages in the conversation (before the THREAD_MAX_MESSAGES cut). */
  messageCount: number;
  omittedOlderMessages: number;
  messages: MessageView[];
  note?: string;
}

function threadBudget(count: number): number {
  if (count <= 0) return THREAD_MESSAGE_MAX_CHARS;
  const share = Math.floor(THREAD_TOTAL_BODY_CHARS / count);
  return Math.min(Math.max(share, THREAD_MESSAGE_MIN_CHARS), THREAD_MESSAGE_MAX_CHARS);
}

function gmailThreadView(thread: gmail_v1.Schema$Thread, account: MailAccountRef): ThreadView {
  const all = [...(thread.messages ?? [])].sort(
    (a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0),
  );
  const kept = all.slice(-THREAD_MAX_MESSAGES);
  const budget = threadBudget(kept.length);
  return {
    threadId: thread.id ?? kept[0]?.threadId ?? null,
    account: account.email,
    provider: account.provider,
    source: "live",
    messageCount: all.length,
    omittedOlderMessages: all.length - kept.length,
    messages: kept.map((m) => gmailMessageView(m, budget)),
  };
}

/** A Gmail conversation by message id (resolved to its thread) or by thread id. */
async function fetchGmailThreadById(
  userId: string,
  account: MailAccountRef,
  id: string,
  knownThreadId: string | null,
): Promise<GmailFetch<gmail_v1.Schema$Thread>> {
  const getThread = (threadId: string) =>
    gmailCall(userId, account, async (gmail) => {
      const res = await gmail.users.threads.get({ userId: "me", id: threadId, format: "full" });
      return res.data;
    });
  if (knownThreadId) return getThread(knownThreadId);
  const message = await gmailCall(userId, account, async (gmail) => {
    const res = await gmail.users.messages.get({ userId: "me", id, format: "minimal" });
    return res.data;
  });
  if (message.ok) return getThread(message.value.threadId || id);
  if (message.reason !== "missing") return message;
  // Not a message id on this account — it may be a thread id.
  return getThread(id);
}

async function storedThreadView(
  userId: string,
  row: StoredRow,
  account: MailAccountRef | undefined,
  note: string | undefined,
): Promise<ThreadView> {
  const rows = row.threadId
    ? (
        await prisma.emailMessage.findMany({
          where: {
            userId,
            linkedInboxAccountId: row.linkedInboxAccountId,
            threadId: row.threadId,
          },
          orderBy: { receivedAt: "desc" },
          take: THREAD_MAX_MESSAGES,
          select: STORED_ROW_SELECT,
        })
      ).reverse()
    : [row];
  const budget = threadBudget(rows.length);
  const notes = [
    note,
    account && !account.live
      ? "Only received mail is synced for this inbox; your own replies are not included."
      : undefined,
  ].filter(Boolean);
  return {
    threadId: row.threadId,
    account: account?.email ?? (row.linkedInboxAccountId ? "unlinked inbox" : PRIMARY_LABEL),
    provider: account?.provider ?? "GOOGLE",
    source: "synced",
    messageCount: rows.length,
    omittedOlderMessages: 0,
    messages: rows.map((r) => storedMessageView(r, budget)),
    ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
  };
}

/**
 * The whole conversation an email belongs to — every message, oldest first,
 * INCLUDING the user's own sent replies (Gmail), each with its full readable
 * body — from the account the email lives in. Accepts a message id (Klorn's or
 * the provider's) or a Gmail thread id.
 */
export async function readThread(
  userId: string,
  emailIdOrThreadId: string,
  opts: { account?: string } = {},
): Promise<{ error: string } | ThreadView> {
  const id = emailIdOrThreadId.trim();
  if (!id) return { error: "email_id is required." };
  const [byId, accounts] = await Promise.all([
    findUserEmail(userId, id, STORED_ROW_SELECT),
    listMailAccounts(userId),
  ]);
  const row =
    byId ??
    (await prisma.emailMessage.findFirst({
      where: { userId, threadId: id },
      orderBy: { receivedAt: "desc" },
      select: STORED_ROW_SELECT,
    }));

  if (row) {
    const account = accounts.find((a) => a.linkedInboxAccountId === row.linkedInboxAccountId);
    let note: string | undefined;
    if (account?.live) {
      const live = await fetchGmailThreadById(userId, account, row.gmailId, row.threadId);
      if (live.ok) return gmailThreadView(live.value, account);
      note = STALE_COPY_NOTE[live.reason];
    }
    return storedThreadView(userId, row, account, note);
  }

  const candidates = preferAccounts(
    accounts.filter((a) => a.live),
    opts.account,
  );
  for (const account of candidates) {
    const live = await fetchGmailThreadById(userId, account, id, null);
    if (live.ok) return gmailThreadView(live.value, account);
  }
  return { error: "Conversation not found in any connected inbox." };
}

/**
 * Whether a failed `messages.send` may still have delivered the mail. The library
 * refreshes an expired token before the send, inside the same call: a failure of
 * that request (another URL), or an auth error raised without any request, came
 * before the mail left.
 */
function gmailSendMayHaveLeft(err: unknown): boolean {
  const { config, response } = (err ?? {}) as {
    config?: { url?: unknown };
    response?: { status?: number };
  };
  if (config?.url === undefined) {
    if (response === undefined && isGoogleAuthError(err)) return false;
  } else if (!/\/messages\/send(?:$|\?)/.test(String(config.url))) {
    return false;
  }
  return sendOutcomeIsOpen(err, response?.status);
}

export async function sendEmail(
  userId: string,
  to: string,
  subject: string,
  body: string,
  attachments: GmailDraftAttachment[] = [],
  options?: SendMailOptions,
) {
  // Single recipient only, a real address, not a no-reply sender — one guard
  // shared with the IMAP providers (outbound-message.ts `checkSendRecipient`).
  const recipientError = checkSendRecipient(to);
  if (recipientError) return { error: recipientError };
  // Cc / Bcc (COMPOSE_V2): each one address, checked the same way.
  const extra = checkExtraRecipients(to, { cc: options?.cc, bcc: options?.bcc });
  if ("error" in extra) return { error: extra.error };

  // A message that arrived via a linked secondary inbox lives on THAT
  // account's Gmail, not the primary — sending/threading against the
  // primary account rejects the mismatched threadId (#757).
  const auth = await resolveMailClient(userId, options?.linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });

  const headers = {
    inReplyTo: options?.inReplyTo,
    references: options?.references,
    autoSubmitted: options?.autoSubmitted,
    cc: extra.cc,
    bcc: extra.bcc,
  };
  const raw =
    options?.filesAsBytes && attachments.length > 0
      ? buildMimeWithFiles(to, subject, body, attachments, headers).toString("base64url")
      : buildPlainTextRawEmail(to, subject, body, attachments, headers);

  let res: { data: { id?: string | null; threadId?: string | null } };
  try {
    res = await gmail.users.messages.send(
      {
        userId: "me",
        requestBody: { raw, ...(options?.threadId ? { threadId: options.threadId } : {}) },
      },
      // The client does not repeat a POST by default; pinned, since a repeat is a second mail.
      { retry: false },
    );
  } catch (err) {
    if (gmailSendMayHaveLeft(err)) throw new SendOutcomeUnknownError({ cause: err });
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, options?.linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  // threadId rides along so a compose can be tracked as a thread I am
  // waiting on (sent-messages.ts) without a second Gmail call.
  return { success: true as const, messageId: res.data.id, threadId: res.data.threadId ?? null };
}

/**
 * The Drafts folder of this account. A bare address opens whichever account
 * signed in first in that browser, where the draft is not. `authuser` asks for
 * this one, as the web app's link to Sent does (people-home/unsent-mail.tsx).
 */
function gmailDraftsUrl(address: string | null): string {
  const account = address ? `?authuser=${encodeURIComponent(address)}` : "";
  return `https://mail.google.com/mail/${account}#drafts`;
}

/** The address of the acting Google account. The draft is made: a failed read only costs the link its account. */
async function googleAddressOf(
  userId: string,
  linkedInboxAccountId?: string | null,
): Promise<string | null> {
  try {
    if (linkedInboxAccountId) {
      const row = await prisma.linkedInboxAccount.findFirst({
        where: { id: linkedInboxAccountId, userId },
        select: { email: true },
      });
      return row?.email || null;
    }
    const token = await prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { googleEmail: true },
    });
    return token?.googleEmail || null;
  } catch (err) {
    logDbFailure("[GMAIL] account of a draft not read", err, { ids: { userId } });
    return null;
  }
}

export async function createEmailDraft(userId: string, draft: CreateDraftInput) {
  const { to, subject, body, threadId, attachments = [], linkedInboxAccountId, reply } = draft;
  if (!looksLikeEmailAddress(to)) return { error: invalidAddressMessage(to) };
  if (isNoReplyAddress(to)) {
    return {
      error: `This address (${to}) is a no-reply system sender. Klorn will not create a Gmail draft.`,
    };
  }

  // Same fix as sendEmail (#757): a draft threaded against a linked-inbox
  // message must be created on THAT account, not the primary.
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  const raw = buildPlainTextRawEmail(to, subject, body, attachments, reply);
  let res: { data: { id?: string | null; message?: { id?: string | null } | null } };
  try {
    res = await gmail.users.drafts.create({
      userId: "me",
      requestBody: {
        message: {
          raw,
          ...(threadId ? { threadId } : {}),
        },
      },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  return {
    success: true as const,
    draftId: res.data.id,
    messageId: res.data.message?.id,
    url: gmailDraftsUrl(await googleAddressOf(userId, linkedInboxAccountId)),
  };
}

/**
 * Fetch the RFC822 `Message-ID` (and any existing `References` chain) of a Gmail
 * message so a reply can set correct `In-Reply-To` / `References` headers. The DB
 * stores only Gmail's internal id + threadId, not the RFC822 Message-ID, so this
 * reads it live (metadata only). Returns `{}` on any failure — the caller can
 * still thread by `threadId` alone.
 */
export async function getReplyHeaders(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
): Promise<{ messageId?: string; references?: string }> {
  try {
    const auth = await resolveMailClient(userId, linkedInboxAccountId);
    if (!auth) return {};
    const gmail = google.gmail({ version: "v1", auth });
    const res = await gmail.users.messages.get({
      userId: "me",
      id: gmailMessageId,
      format: "metadata",
      metadataHeaders: ["Message-ID", "References"],
    });
    const headers = res.data.payload?.headers ?? [];
    const find = (name: string): string | undefined =>
      headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? undefined;
    return { messageId: find("Message-ID"), references: find("References") };
  } catch (err) {
    // Non-fatal — reply still threads by threadId. Log a signal, don't swallow.
    logDbFailure("[gmail] getReplyHeaders failed", err, {
      ids: { userId, gmailMessageId, linkedInboxAccountId },
    });
    return {};
  }
}

/** Mark a Gmail message as read (remove UNREAD label) */
export async function markAsRead(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.modify({
      userId: "me",
      id: gmailMessageId,
      requestBody: { removeLabelIds: ["UNREAD"] },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  // Also update local DB
  await prisma.emailMessage.updateMany({
    where: { userId, gmailId: gmailMessageId },
    data: { isRead: true },
  });

  return { success: true as const };
}

/** Trash a Gmail message (move to Trash) */
export async function trashEmail(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.trash({ userId: "me", id: gmailMessageId });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  await prisma.emailMessage.deleteMany({
    where: { userId, gmailId: gmailMessageId },
  });

  return { success: true as const };
}

/** Archive a Gmail message (remove INBOX label) */
export async function archiveEmail(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.modify({
      userId: "me",
      id: gmailMessageId,
      requestBody: { removeLabelIds: ["INBOX"] },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  await prisma.emailMessage.deleteMany({
    where: { userId, gmailId: gmailMessageId },
  });

  return { success: true as const };
}

/** Restore a Gmail message to the inbox */
export async function unarchiveEmail(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.modify({
      userId: "me",
      id: gmailMessageId,
      requestBody: { addLabelIds: ["INBOX"] },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  return { success: true as const };
}

/** Restore a Gmail message from trash */
export async function untrashEmail(
  userId: string,
  gmailMessageId: string,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.untrash({ userId: "me", id: gmailMessageId });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  return { success: true as const };
}

/** Toggle star on Gmail (add/remove STARRED label) */
export async function toggleStarGmail(
  userId: string,
  gmailMessageId: string,
  starred: boolean,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.modify({
      userId: "me",
      id: gmailMessageId,
      requestBody: starred ? { addLabelIds: ["STARRED"] } : { removeLabelIds: ["STARRED"] },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  await prisma.emailMessage.updateMany({
    where: { userId, gmailId: gmailMessageId },
    data: { isStarred: starred },
  });

  return { success: true as const };
}

/** Toggle read/unread on Gmail */
export async function toggleReadGmail(
  userId: string,
  gmailMessageId: string,
  isRead: boolean,
  linkedInboxAccountId?: string | null,
) {
  const auth = await resolveMailClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Gmail not connected." };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.messages.modify({
      userId: "me",
      id: gmailMessageId,
      requestBody: isRead ? { removeLabelIds: ["UNREAD"] } : { addLabelIds: ["UNREAD"] },
    });
  } catch (err) {
    if (isGoogleAuthError(err)) {
      await markInboxForReconnect(userId, linkedInboxAccountId);
      return { error: "Gmail not connected. Please reconnect your Google account." };
    }
    throw err;
  }

  await prisma.emailMessage.updateMany({
    where: { userId, gmailId: gmailMessageId },
    data: { isRead },
  });

  return { success: true as const };
}

export async function classifyEmails(userId: string, maxResults = 10) {
  const result = await listEmails(userId, maxResults);
  if ("error" in result) return result;

  const { classifyEmailBatch, sortByPriority } = await import("../judge/email-classifier.js");
  // BYOK: this user's classify-tool run bills their own key when set.
  const credentials = await getUserLlmCredentials(userId);
  const labels = await classifyEmailBatch(
    result.emails.map((e) => ({
      id: e.id,
      from: e.from || "",
      subject: e.subject || "",
      snippet: e.snippet || "",
      labels: e.labels,
    })),
    userId,
    credentials,
  );

  const classified = result.emails.map((email, i) => ({
    ...email,
    priority: labels[i].priority,
    category: labels[i].category,
    needsReply: labels[i].needsReply,
    reason: labels[i].reason,
  }));

  const sorted = sortByPriority(classified);

  const summary = {
    high: sorted.filter((e) => e.priority === "high").length,
    medium: sorted.filter((e) => e.priority === "medium").length,
    low: sorted.filter((e) => e.priority === "low").length,
  };

  return { emails: sorted, summary };
}

// ─── Push Notifications (Gmail watch + Pub/Sub) ──────────────────────────

/**
 * Register a Gmail push watch so Google posts INBOX changes to the configured
 * Pub/Sub topic. Requires GMAIL_PUBSUB_TOPIC env var in the form
 * "projects/<gcp-project>/topics/<topic>". The Gmail service account
 * (gmail-api-push@system.gserviceaccount.com) must have
 * roles/pubsub.publisher on the topic — see ops docs / GCP console.
 *
 * Watches expire after 7 days and must be renewed by calling this again.
 * The expiration is persisted on UserToken.gmailWatchExpiresAt so the
 * renewal cron can find watches approaching expiry.
 * Returns { historyId, expiration } on success.
 */
/**
 * Labels the Gmail watch subscribes to. SPAM joins when the spam-lane intake
 * flag is on so arrivals there also trigger a push; existing watches pick the
 * new filter up at their next renewal (<=24h before expiry, hourly sweep).
 */
export function gmailWatchLabelIds(): string[] {
  return spamIntakeEnabled() ? ["INBOX", "SPAM"] : ["INBOX"];
}

/**
 * A failed watch or stop call: a fixed sentence plus its code. The renewal
 * loop and the self-heal log it, and POST /api/gmail/watch/{enable,disable}
 * answer it to the client as is, so it never carries the API's message,
 * which can quote the request (public-failure.ts).
 */
interface WatchFailure {
  error: string;
  code?: ProviderFailureCode;
}

function watchFailure(label: string, err: unknown): { error: string; code: ProviderFailureCode } {
  // The facts (class, status, code) go to the log here; callers only see the code.
  logDbFailure("[GMAIL-WATCH] watch or stop call failed", err);
  return { error: label, code: classifyFailure(err) };
}

/** "Gmail watch failed (PROVIDER_UNAVAILABLE)": the fixed sentence plus its code, for a log line. */
function describeWatchFailure(failure: WatchFailure): string {
  return failure.code ? `${failure.error} (${failure.code})` : failure.error;
}

export async function registerGmailWatch(
  userId: string,
): Promise<{ historyId: string; expiration: string } | WatchFailure> {
  const topic = process.env.GMAIL_PUBSUB_TOPIC;
  if (!topic) return { error: "GMAIL_PUBSUB_TOPIC not configured" };

  const auth = await getAuthedClient(userId);
  if (!auth) return { error: "Gmail not connected" };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    const res = await gmail.users.watch({
      userId: "me",
      requestBody: {
        topicName: topic,
        // SPAM rides along so the spam-lane sweep gets push-fresh signal too;
        // harmless while SPAM_INTAKE_ENABLED is off (the push handler's
        // history sync stays INBOX-scoped and simply finds nothing new).
        labelIds: gmailWatchLabelIds(),
        labelFilterBehavior: "INCLUDE",
      },
    });
    const expirationMs = res.data.expiration ? Number(res.data.expiration) : null;
    if (expirationMs && !Number.isNaN(expirationMs)) {
      await prisma.userToken.updateMany({
        where: { userId, provider: "google" },
        data: { gmailWatchExpiresAt: new Date(expirationMs) },
      });
    }
    return {
      historyId: String(res.data.historyId ?? ""),
      expiration: String(res.data.expiration ?? ""),
    };
  } catch (err: unknown) {
    return watchFailure("Gmail watch failed", err);
  }
}

/** Stop the Gmail push watch for a user. Idempotent. */
export async function stopGmailWatch(
  userId: string,
): Promise<{ ok: boolean; error?: string; code?: ProviderFailureCode }> {
  const auth = await getAuthedClient(userId);
  if (!auth) return { ok: false, error: "Gmail not connected" };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.stop({ userId: "me" });
    await prisma.userToken.updateMany({
      where: { userId, provider: "google" },
      data: { gmailWatchExpiresAt: null },
    });
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, ...watchFailure("Gmail watch stop failed", err) };
  }
}

/**
 * Renew Gmail watches that are about to expire (within 24h). Safe to call
 * repeatedly — users.watch is idempotent and extends the expiration.
 * Skipped when GMAIL_PUBSUB_TOPIC is not configured.
 */
export async function renewExpiringGmailWatches(): Promise<{ renewed: number; failed: number }> {
  if (!process.env.GMAIL_PUBSUB_TOPIC) return { renewed: 0, failed: 0 };

  const cutoff = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const tokens = await prisma.userToken.findMany({
    where: {
      provider: "google",
      // Must have a usable refresh token — a revoked/partial token can only 401,
      // so don't retry it every hour.
      refreshToken: { not: null },
      OR: [
        // FIRST-TIME register: users connected before watch-on-connect existed
        // (or before this sweep covered them) have a null expiry and were being
        // silently skipped — Gmail never pushed, so their mail was poll-only.
        // Registering here is what turns real-time on for the existing base.
        { gmailWatchExpiresAt: null },
        // Renew the ones about to lapse (Gmail watches expire ~7 days).
        { gmailWatchExpiresAt: { lte: cutoff } },
      ],
    },
    select: { userId: true },
  });

  let renewed = 0;
  let failed = 0;
  for (const t of tokens) {
    endIfStopping();
    const result = await registerGmailWatch(t.userId);
    if ("error" in result) {
      console.warn(`[GMAIL-WATCH] Renew failed for ${t.userId}: ${describeWatchFailure(result)}`);
      // A lapsed watch means real-time email push silently dies for this
      // user — that must page the operator, not vanish into stdout.
      captureError(new Error(`Gmail watch renew failed: ${describeWatchFailure(result)}`), {
        tags: { scope: "gmail-watch.renew" },
        extra: { userId: t.userId },
      });
      failed++;
    } else {
      renewed++;
    }
  }

  // Multi-account: renew (and first-time register, when gmailWatchExpiresAt is
  // null) real-time push watches for LINKED secondary inboxes too. Without this
  // a linked inbox's watch silently expires after ~7 days and it degrades to
  // polling-only with no signal. Gated on MULTI_INBOX_SYNC_ENABLED so no linked
  // watches exist while the feature is off.
  if (MULTI_INBOX_SYNC_ENABLED) {
    const linked = await prisma.linkedInboxAccount.findMany({
      // Skip inboxes already flagged for reconnect: their token is revoked, so a
      // watch call can only 401. Without this a revoked inbox retries every hour
      // forever (the primary path self-limits because invalidateGoogleToken nulls
      // its gmailWatchExpiresAt; a linked flag doesn't touch that column). They
      // re-enter this query once a re-link clears needsReconnect.
      where: {
        // GOOGLE only: NAVER rows (in this table since Phase 0b) always have
        // gmailWatchExpiresAt null and would match the first-register arm
        // forever, burning a doomed watch attempt every renewal tick.
        provider: "GOOGLE",
        needsReconnect: false,
        OR: [{ gmailWatchExpiresAt: null }, { gmailWatchExpiresAt: { lte: cutoff } }],
      },
      select: { id: true, userId: true },
    });
    for (const row of linked) {
      endIfStopping();
      const result = await registerLinkedInboxWatch(row.userId, row.id);
      if ("error" in result) {
        console.warn(
          `[GMAIL-WATCH] Linked renew failed for ${row.userId}/${row.id}: ${describeWatchFailure(result)}`,
        );
        captureError(
          new Error(`Linked inbox watch renew failed: ${describeWatchFailure(result)}`),
          {
            tags: { scope: "gmail-watch.renew-linked" },
            extra: { userId: row.userId, linkedInboxAccountId: row.id },
          },
        );
        failed++;
      } else {
        renewed++;
      }
    }
  }

  return { renewed, failed };
}

/**
 * Register a Gmail push watch for ONE linked secondary inbox, storing the
 * expiration on its LinkedInboxAccount row. Mirrors registerGmailWatch but via
 * the linked account's own OAuth client. Idempotent (users.watch extends).
 */
export async function registerLinkedInboxWatch(
  userId: string,
  linkedInboxAccountId: string,
): Promise<{ historyId: string; expiration: string } | WatchFailure> {
  const topic = process.env.GMAIL_PUBSUB_TOPIC;
  if (!topic) return { error: "GMAIL_PUBSUB_TOPIC not configured" };

  const auth = await getAuthedInboxClient(userId, linkedInboxAccountId);
  if (!auth) return { error: "Linked inbox not connected" };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    const res = await gmail.users.watch({
      userId: "me",
      requestBody: {
        topicName: topic,
        labelIds: gmailWatchLabelIds(),
        labelFilterBehavior: "INCLUDE",
      },
    });
    const expirationMs = res.data.expiration ? Number(res.data.expiration) : null;
    if (expirationMs && !Number.isNaN(expirationMs)) {
      await prisma.linkedInboxAccount.updateMany({
        where: { id: linkedInboxAccountId, userId },
        data: { gmailWatchExpiresAt: new Date(expirationMs) },
      });
    }
    return {
      historyId: String(res.data.historyId ?? ""),
      expiration: String(res.data.expiration ?? ""),
    };
  } catch (err: unknown) {
    // A revoked linked token 401s here. Flag it for reconnect so (a) the UI
    // prompts a re-link and (b) renewExpiringGmailWatches skips it next tick —
    // otherwise a revoked inbox retries watch registration every hour forever,
    // spamming Sentry + burning Gmail quota as revoked inboxes accumulate.
    // Best-effort: a DB blip in the flag-write must not prevent the {error}
    // return (the renewal loop reads it to count/continue per account).
    if (isGoogleAuthError(err)) {
      await markLinkedInboxForReconnect(userId, linkedInboxAccountId).catch((markErr) => {
        logDbFailure("[GMAIL-WATCH] Failed to flag linked inbox for reconnect", markErr, {
          level: "error",
          ids: { linkedInboxAccountId },
        });
        captureDbFailure("[GMAIL-WATCH] Failed to flag linked inbox for reconnect", markErr, {
          tags: { scope: "gmail-watch.mark-reconnect" },
        });
      });
    }
    return watchFailure("Linked inbox watch failed", err);
  }
}

/** Stop the Gmail push watch for one linked inbox. Idempotent. */
export async function stopLinkedInboxWatch(
  userId: string,
  linkedInboxAccountId: string,
): Promise<{ ok: boolean; error?: string; code?: ProviderFailureCode }> {
  const auth = await getAuthedInboxClient(userId, linkedInboxAccountId);
  if (!auth) return { ok: false, error: "Linked inbox not connected" };

  const gmail = google.gmail({ version: "v1", auth });
  try {
    await gmail.users.stop({ userId: "me" });
    await prisma.linkedInboxAccount.updateMany({
      where: { id: linkedInboxAccountId, userId },
      data: { gmailWatchExpiresAt: null },
    });
    return { ok: true };
  } catch (err: unknown) {
    return { ok: false, ...watchFailure("Linked inbox watch stop failed", err) };
  }
}

// ── Activity-driven watch self-heal ────────────────────────────────────────
// The hourly renewal tick lives in the in-process scheduler, which freezes
// whenever a free-tier dyno sleeps. If the process sleeps through the renewal
// window, the watch expires SILENTLY and Gmail stops pushing — the failure
// mode behind "my phone got no notifications for a week". This hook runs on
// user activity (firewall GET) instead, so the watch heals the moment the
// user opens the app, scheduler or not.
const watchEnsureLastRun = new Map<string, number>();
const WATCH_ENSURE_DEBOUNCE_MS = 10 * 60 * 1000;
const WATCH_RENEW_MARGIN_MS = 24 * 60 * 60 * 1000;

/**
 * Re-register the Gmail watch when it is expired, expiring within 24h, or
 * missing while a live refresh token exists (the post-reconnect state:
 * invalidateGoogleToken nulls the expiry, and the connect-time registration
 * can be lost to a dyno sleep — treating null as "stopped" made this hook a
 * permanent no-op in exactly the scenario it was built for). A row with NO
 * refresh token stays untouched — that is the genuinely-disconnected case.
 * Fire-and-forget safe: never throws, debounced per user (10 min, in-memory).
 * `register` is injectable for tests only.
 */
export async function ensureFreshGmailWatch(
  userId: string,
  register: typeof registerGmailWatch = registerGmailWatch,
): Promise<void> {
  try {
    if (!process.env.GMAIL_PUBSUB_TOPIC) return;
    const last = watchEnsureLastRun.get(userId);
    if (last && Date.now() - last < WATCH_ENSURE_DEBOUNCE_MS) return;
    watchEnsureLastRun.set(userId, Date.now());

    const token = await prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { gmailWatchExpiresAt: true, refreshToken: true },
    });
    const row = token as { gmailWatchExpiresAt?: Date | null; refreshToken?: string | null } | null;
    const expiresAt = row?.gmailWatchExpiresAt;
    if (!expiresAt && !row?.refreshToken) return;
    if (expiresAt && expiresAt.getTime() > Date.now() + WATCH_RENEW_MARGIN_MS) return;

    const result = await register(userId);
    if ("error" in result) {
      captureError(new Error(`Gmail watch self-heal failed: ${describeWatchFailure(result)}`), {
        tags: { scope: "gmail-watch.ensure" },
        extra: { userId },
      });
    } else {
      console.log(`[GMAIL-WATCH] Self-healed expiring watch for ${userId}`);
    }
  } catch (err) {
    captureDbFailure("[GMAIL-WATCH] self-heal failed", err, {
      tags: { scope: "gmail-watch.ensure" },
      extra: { userId },
    });
  }
}

// Tool definitions for function calling
export const GMAIL_TOOLS: {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}[] = [
  {
    type: "function" as const,
    function: {
      name: "list_emails",
      description:
        "Search or list the user's mail across ALL connected inboxes (every Gmail account plus Naver/iCloud/Outlook/IMAP inboxes), merged newest first. Each result carries `account` (the inbox it came from), `threadId` and `labels` (SENT marks mail the user sent). Without a query it lists the inboxes; with a query it searches every folder, so SENT mail is searchable: use 'in:sent to:recruiting@acme.com' to check whether the user wrote to someone, 'in:anywhere' for all folders. Results only have a snippet — read_email or read_thread before summarizing or judging what an email says. `accounts` reports per-inbox status; one inbox failing doesn't hide the others.",
      parameters: {
        type: "object",
        properties: {
          max_results: {
            type: "number",
            description: "Number of emails to return in total (default 10, max 50)",
          },
          query: {
            type: "string",
            description:
              "Optional Gmail search query (e.g. 'from:kim@x.com', 'subject:invoice newer_than:7d', 'in:sent newer_than:30d', 'from:(greenhouse OR lever) application'). Non-Gmail inboxes understand from:, to:, subject:, in:, is:unread, newer_than:, after:, before: and plain words.",
          },
          account: {
            type: "string",
            description:
              "Optional. Restrict to one inbox: its address (e.g. 'me@usc.edu'), part of it ('usc.edu'), a provider ('naver', 'icloud') or 'primary'. Omit to search every inbox.",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read_email",
      description:
        "Read the full content of one email by its id, from whichever connected inbox it belongs to: headers (from/to/cc/date), the complete readable body (HTML converted to text), attachment names and the thread id. Use this before summarizing an email or answering what it says; use read_thread to see the replies around it.",
      parameters: {
        type: "object",
        properties: {
          email_id: {
            type: "string",
            description: "The email id as returned by list_emails (or from context)",
          },
          account: {
            type: "string",
            description:
              "Optional. The `account` list_emails returned for this email; speeds up the lookup.",
          },
        },
        required: ["email_id"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read_thread",
      description:
        "Read a whole email conversation, oldest first, including the user's own sent replies (each message has `sent: true` when the user sent it), with every message's from/to/date and full body. Use it to answer 'did I reply?', 'what did they say back?', or to summarize an exchange.",
      parameters: {
        type: "object",
        properties: {
          email_id: {
            type: "string",
            description: "Any email id in the conversation (from list_emails) or its threadId",
          },
          account: {
            type: "string",
            description: "Optional. The `account` list_emails returned for this email.",
          },
        },
        required: ["email_id"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "classify_emails",
      description:
        "Classify and prioritize inbox emails by urgency (high/medium/low) and category (billing, meeting, engineering, conversation, automated, other). Returns sorted list with high-priority first.",
      parameters: {
        type: "object",
        properties: {
          max_results: {
            type: "number",
            description: "Number of emails to classify (default 10)",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "send_email",
      description:
        "Send an email on behalf of the user. When replying to an email from the provided context, pass its id as in_reply_to_email_id so the message is sent from the inbox account that email arrived on (not always the primary).",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "Recipient email address" },
          subject: { type: "string", description: "Email subject line" },
          body: { type: "string", description: "Email body text" },
          in_reply_to_email_id: {
            type: "string",
            description:
              "Optional. The id of the email being replied to (from context). Routes the send through the linked inbox account that email belongs to; omit for a brand-new message.",
          },
        },
        required: ["to", "subject", "body"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "mark_read",
      description: "Mark an email as read in Gmail and local DB",
      parameters: {
        type: "object",
        properties: {
          email_id: {
            type: "string",
            description: "The Gmail message ID to mark as read",
          },
        },
        required: ["email_id"],
      },
    },
  },
];

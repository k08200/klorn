/**
 * Whether the user's own AI key works, and telling them when it stops.
 *
 * A key that fails does not stop anything: the call goes on on Klorn's key,
 * within the plan's limit (openai.ts). Until OWN_KEY_STATUS_ENABLED that
 * happened without a word. With it on, the first failure is kept on the account
 * (since when, and which of our three reasons), shown next to the key in
 * Settings, and said once in the app. The key's next successful call clears it.
 *
 * "Once" is a claim on User.aiKeyNoticeAt, so two API processes cannot both
 * tell. A key that comes and goes is not announced each time: after a notice
 * the next trouble is told only once NOTICE_REST_MS has passed. A limit
 * is often over in minutes, so it is told only when it has lasted.
 *
 * Nothing here throws, and nothing of the provider's text or the key is kept.
 */

import { ownKeyStatusOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { announceOwnKeyFailure } from "../notify/own-key-notice.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { clearFallbackState } from "./model-fallback.js";
import { isOwnKeyFailure, type OwnKeyFailure } from "./own-key-failure.js";

const MINUTE_MS = 60_000;
/** A failing key fails on every call; the account row is written this often at most. */
export const RECORD_EVERY_MS = 5 * MINUTE_MS;
/** How long a limit must last before the user is told. */
export const LIMIT_LASTS_MS = 60 * MINUTE_MS;
/** After a notice, new trouble is not announced again this soon. */
export const NOTICE_REST_MS = 7 * 24 * 60 * MINUTE_MS;
const REMEMBERED_MAX = 10_000;

/** Per user: the reason last written, and when. */
const lastRecorded = new Map<string, { failure: OwnKeyFailure; at: number }>();

function recentlyRecorded(userId: string, failure: OwnKeyFailure, now: number): boolean {
  const last = lastRecorded.get(userId);
  if (last && last.failure === failure && now - last.at < RECORD_EVERY_MS) return true;
  if (lastRecorded.size >= REMEMBERED_MAX) lastRecorded.clear();
  lastRecorded.set(userId, { failure, at: now });
  return false;
}

interface OwnKeyRow {
  aiKeyFailingSince: Date | null;
  aiKeyNoticeAt: Date | null;
}

function noticeIsDue(row: OwnKeyRow, failure: OwnKeyFailure, now: Date): boolean {
  const since = row.aiKeyFailingSince;
  if (!since) return false;
  if (failure === "limit" && now.getTime() - since.getTime() < LIMIT_LASTS_MS) return false;
  const told = row.aiKeyNoticeAt;
  if (!told) return true;
  return told < since && now.getTime() - told.getTime() >= NOTICE_REST_MS;
}

/** The user's own key failed for a reason that is the key's own. */
export async function recordOwnKeyFailure(
  userId: string,
  failure: OwnKeyFailure,
  now: Date = new Date(),
): Promise<void> {
  if (!ownKeyStatusOpenTo(userId) || recentlyRecorded(userId, failure, now.getTime())) return;
  try {
    // A key removed while the call ran has no trouble to keep.
    const withKey = {
      id: userId,
      OR: [{ anthropicApiKey: { not: null } }, { geminiApiKey: { not: null } }],
    };
    await prisma.user.updateMany({
      where: { ...withKey, aiKeyFailingSince: null },
      data: { aiKeyFailingSince: now },
    });
    await prisma.user.updateMany({ where: withKey, data: { aiKeyFailure: failure } });
    const row = await prisma.user.findUnique({
      where: { id: userId },
      select: { aiKeyFailingSince: true, aiKeyNoticeAt: true },
    });
    if (!row || !noticeIsDue(row, failure, now)) return;
    const claimed = await prisma.user.updateMany({
      where: { id: userId, aiKeyFailingSince: { not: null }, aiKeyNoticeAt: row.aiKeyNoticeAt },
      data: { aiKeyNoticeAt: now },
    });
    if (claimed.count === 1) await announceOwnKeyFailure(userId, failure);
  } catch (err) {
    lastRecorded.delete(userId);
    logDbFailure("[BYOK] own-key failure not recorded", err, { ids: { userId } });
    captureDbFailure("[BYOK] own-key failure not recorded", err, {
      tags: { scope: "byok.own-key-status" },
      extra: { userId },
    });
  }
}

/** The key served a call again. */
export async function recordOwnKeyServed(userId: string): Promise<void> {
  if (!ownKeyStatusOpenTo(userId)) return;
  lastRecorded.delete(userId);
  try {
    await prisma.user.updateMany({
      where: { id: userId, aiKeyFailingSince: { not: null } },
      data: { aiKeyFailingSince: null, aiKeyFailure: null },
    });
  } catch (err) {
    logDbFailure("[BYOK] own-key recovery not recorded", err, { ids: { userId } });
    captureDbFailure("[BYOK] own-key recovery not recorded", err, {
      tags: { scope: "byok.own-key-status" },
      extra: { userId },
    });
  }
}

/** What the account row starts from when a key is saved or removed. */
export const FRESH_OWN_KEY = {
  aiKeyFailingSince: null,
  aiKeyFailure: null,
  aiKeyNoticeAt: null,
} as const;

/**
 * Call after a key was saved or removed: the old key's trouble is not the new
 * one's. Also ends a cooldown the old key earned, which is kept per user and
 * would leave the new key unused for up to a day.
 */
export function forgetOwnKeyTrouble(userId: string): void {
  lastRecorded.delete(userId);
  clearFallbackState(`anthropic:user:${userId}`);
  clearFallbackState(`gemini:user:${userId}`);
}

/** GET /api/billing/models `ownKey`: what Settings shows next to the key. */
export type OwnKeyState =
  | { state: "working" }
  | { state: "failing"; since: string; reason: OwnKeyFailure };

/** Null while the flag is closed to the user or no key is stored. */
export function ownKeyStateOf(user: {
  id: string;
  anthropicApiKey: string | null;
  geminiApiKey: string | null;
  aiKeyFailingSince: Date | null;
  aiKeyFailure: string | null;
}): OwnKeyState | null {
  if (!ownKeyStatusOpenTo(user.id)) return null;
  if (!user.anthropicApiKey && !user.geminiApiKey) return null;
  if (!user.aiKeyFailingSince) return { state: "working" };
  return {
    state: "failing",
    since: user.aiKeyFailingSince.toISOString(),
    reason: isOwnKeyFailure(user.aiKeyFailure) ? user.aiKeyFailure : "rejected",
  };
}

/** Test seam: forget what was recorded lately. */
export function __resetOwnKeyStatusForTest(): void {
  lastRecorded.clear();
}

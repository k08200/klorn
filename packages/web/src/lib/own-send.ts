/**
 * Whether the user may send a mail they wrote themselves, and what to say when
 * their day on Free is full. The server decides both (api billing/own-send.ts,
 * mail/free-send-limit.ts); nothing here guesses. No React in here, so the api
 * vitest suite can pin it.
 */

import type { FreeSendLimitError } from "@klorn/contract";
import { apiErrorField } from "./entitlement";
import { translateIn } from "./translate";
import type { UiLocale } from "./ui-locale";

const LIMIT: FreeSendLimitError["code"] = "FREE_SEND_LIMIT";
/** The count could not be read, so the server sent nothing. */
const UNAVAILABLE = "FREE_SEND_UNAVAILABLE";

type Sender = { entitled?: boolean; canSendOwnMail?: boolean } | null | undefined;

/**
 * False only when the server said so. An older API does not say: then nothing is
 * told beforehand, and its refusal of the send is shown as ever.
 */
export function maySendOwnMail(user: Sender): boolean {
  return user?.canSendOwnMail !== false;
}

/** On Free, and the server lets them send: what drafts for them stays Pro. */
export function sendsOnFree(user: Sender): boolean {
  return user?.entitled === false && user.canSendOwnMail === true;
}

/** The fields of a refused send that decide what is said. */
export interface SendRefusal {
  code?: unknown;
  limit?: unknown;
  opensAt?: unknown;
}

/** The refusal in an apiFetch Error. */
export function sendRefusalOf(err: unknown): SendRefusal {
  return {
    code: apiErrorField(err, "code"),
    limit: apiErrorField(err, "limit"),
    opensAt: apiErrorField(err, "opensAt"),
  };
}

const MINUTE_MS = 60_000;

/** The day and time a mail can go, rounded up, so that it does go at the time named. */
function opensAtText(opensAt: unknown, locale: UiLocale, timeZone: string): string | null {
  const at = typeof opensAt === "string" ? Date.parse(opensAt) : Number.NaN;
  if (Number.isNaN(at)) return null;
  try {
    return new Date(Math.ceil(at / MINUTE_MS) * MINUTE_MS).toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    });
  } catch {
    // An unknown zone name: say it without the time rather than throw.
    return null;
  }
}

/** A full day on Free: nothing is broken, so it has a heading of its own. */
export function isSendLimit(refusal: SendRefusal | null): boolean {
  return refusal?.code === LIMIT;
}

/** What to say when the daily limit on Free stopped a mail, or null for any other answer. */
export function ownSendRefusal(
  refusal: SendRefusal | null,
  locale: UiLocale,
  timeZone: string,
): string | null {
  if (refusal?.code === UNAVAILABLE) return translateIn(locale, "ownSend.unavailable");
  if (!refusal || !isSendLimit(refusal)) return null;
  const limit = String(refusal.limit);
  const time = opensAtText(refusal.opensAt, locale, timeZone);
  return time === null
    ? translateIn(locale, "ownSend.limitNoTime", { limit })
    : translateIn(locale, "ownSend.limit", { limit, time });
}

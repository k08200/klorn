/**
 * Telegram confirm buttons for chat mail clean-up cards
 * (docs/design/mail-cleanup-actions.md, PR6).
 *
 * A clean-up the Telegram chat proposed is a MailActionPlan with source
 * TELEGRAM. Its card goes out as plain text with two inline buttons,
 * `mpl:<planId>:y` and `mpl:<planId>:n` (42 bytes; Telegram's limit is 64).
 * The data carries the plan id only — never an address — so a button confirms
 * the plan's own pinned hash.
 *
 * A press runs only when:
 *   - the chat is linked to a Klorn user (the webhook resolves it), and the
 *     presser IS that private chat (from.id === chat.id): a group's other
 *     members can't press it;
 *   - the plan is that user's, proposed on Telegram, and its kind is open to
 *     them now (confirmChatPlan: anything else is NOT_FOUND).
 * Single use and the 15-minute expiry are the plan service's. A redelivered
 * press runs once (dedupe on the callback id).
 */

import { track } from "../handover/running-work.js";
import { cancelChatPlan, confirmChatPlan } from "../mail/chat-mail-confirm.js";
import type { MailActionDraft } from "../mail/chat-mail-plan.js";
import {
  telegramButtonLabels,
  telegramCancelledText,
  telegramCrashedText,
  telegramOutcomeText,
  telegramPlanText,
  telegramUndoText,
} from "../mail/chat-mail-text.js";
import { getUserNotificationLanguage } from "../notify/notification-strings.js";
import {
  answerTelegramCallback,
  sendTelegramMessage,
  type TelegramCallResult,
} from "../notify/telegram.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { type ShippedLanguage, toShippedLanguage } from "../shipped-languages.js";
import { recordDedupKey, wasRecentlyDeduped } from "./agent-dedup.js";

const CALLBACK_DATA_MAX_BYTES = 64;
/** Telegram redelivers unanswered updates; a press is remembered this long. */
const PRESS_DEDUP_TTL_MS = 10 * 60_000;

export const MAIL_PLAN_CALLBACK_PREFIX = "mpl:";
export const MAIL_PLAN_CALLBACK_RE =
  /^mpl:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(y|n)$/;

/** Fixed English, like the webhook's other callback answers. */
const UNSUPPORTED = "Unsupported action.";

/** The button data for a plan, or null when it isn't a plan id (or wouldn't fit). */
export function buildMailPlanCallbackData(planId: string, choice: "y" | "n"): string | null {
  const data = `${MAIL_PLAN_CALLBACK_PREFIX}${planId}:${choice}`;
  if (Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) return null;
  return MAIL_PLAN_CALLBACK_RE.test(data) ? data : null;
}

export async function telegramLanguageOf(userId: string): Promise<ShippedLanguage> {
  return toShippedLanguage(await getUserNotificationLanguage(userId).catch(() => "en"));
}

/**
 * Send the card after the chat reply: a plan with Confirm / Cancel, or (the
 * undo of the last clean-up) a line pointing to Recently cleaned.
 */
export async function sendTelegramMailCard(
  chatId: string,
  language: ShippedLanguage,
  draft: MailActionDraft,
): Promise<TelegramCallResult> {
  if (draft.type === "undo") {
    return sendTelegramMessage(chatId, telegramUndoText(language), { noLinkPreview: true });
  }
  const yes = buildMailPlanCallbackData(draft.planId, "y");
  const no = buildMailPlanCallbackData(draft.planId, "n");
  // Unreachable for a stored plan (its id is a uuid); a card nobody can
  // confirm is not worth sending.
  if (!yes || !no) return { ok: false, description: "mail-plan-callback-data" };
  const labels = telegramButtonLabels(language);
  return sendTelegramMessage(chatId, telegramPlanText(language, draft), {
    noLinkPreview: true,
    inlineKeyboard: [
      [
        { text: labels.confirm, callback_data: yes },
        { text: labels.cancel, callback_data: no },
      ],
    ],
  });
}

export interface MailPlanPress {
  callbackId: string;
  /** The chat the button was pressed in (linked to `userId`). */
  chatId: string;
  /** Who pressed it (callback_query.from.id). */
  fromId: string | null;
  data: string;
  /** The Klorn user the chat is linked to. */
  userId: string;
}

async function confirmAndReport(
  userId: string,
  chatId: string,
  planId: string,
  language: ShippedLanguage,
): Promise<void> {
  let text: string;
  try {
    const outcome = await confirmChatPlan(userId, planId, { source: "TELEGRAM", idsHash: null });
    text = telegramOutcomeText(language, outcome);
  } catch (err) {
    logDbFailure("[TELEGRAM] mail plan confirm failed", err, { level: "error" });
    captureDbFailure("[TELEGRAM] mail plan confirm failed", err, {
      tags: { scope: "telegram.mail-plan" },
      extra: { userId },
    });
    text = telegramCrashedText(language);
  }
  const sent = await sendTelegramMessage(chatId, text, { noLinkPreview: true });
  if (!sent.ok) console.warn(`[TELEGRAM] mail plan outcome send failed: ${sent.description}`);
}

/**
 * A press on a card button. The webhook has already resolved the linked user
 * and checked the flags; this answers the press and never throws.
 */
export async function handleMailPlanCallback(press: MailPlanPress): Promise<void> {
  const match = press.data.match(MAIL_PLAN_CALLBACK_RE);
  if (!match || press.fromId === null || press.fromId !== press.chatId) {
    await answerTelegramCallback(press.callbackId, UNSUPPORTED);
    return;
  }
  const [, planId, choice] = match;
  const language = await telegramLanguageOf(press.userId);

  if (choice === "n") {
    const cancelled = await cancelChatPlan(press.userId, planId, "TELEGRAM");
    await answerTelegramCallback(
      press.callbackId,
      cancelled.ok ? telegramCancelledText(language) : telegramOutcomeText(language, cancelled),
    );
    return;
  }

  const dedupKey = `tg-mpl:${press.callbackId}`;
  if (wasRecentlyDeduped(press.userId, dedupKey)) {
    await answerTelegramCallback(press.callbackId);
    return;
  }
  recordDedupKey(press.userId, dedupKey, PRESS_DEDUP_TTL_MS);
  // Answer now (clears the spinner); the clean-up can take longer than
  // Telegram waits for the webhook, so it runs after and reports in the chat.
  await answerTelegramCallback(press.callbackId);
  void track(
    "telegram-plan",
    confirmAndReport(press.userId, press.chatId, planId, language),
    "request",
  ).catch((err) =>
    captureDbFailure("[TELEGRAM] mail plan report failed", err, {
      tags: { scope: "telegram.mail-plan" },
    }),
  );
}

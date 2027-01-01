/**
 * Unsubscribe from a sender, and by default archive its existing mail
 * (docs/design/mail-cleanup-actions.md, PR5): the client of /api/email/senders.
 * Offered only when the server opened it to this user (`/me` user.unsubscribeActions:
 * MAIL_CLEANUP_ENABLED + LIST_UNSUBSCRIBE_ALL_PROVIDERS); the bulk multi-select
 * also needs the Subscriptions page itself (BULK_UNSUBSCRIBE_ENABLED).
 *
 * "Also block this sender" rides the same confirmation only when /me opened both
 * the unsubscribe and the block (`user.senderBlock`); the body carries `alsoBlock`
 * only when the user ticked it, so an unticked confirmation sends today's body.
 *
 * The routes answer the envelope `{ success, data?, error?, code? }`. Pure
 * helpers below are tested from the API package (web-sender-unsubscribe.test.ts).
 */

import type {
  BulkUnsubscribeResult,
  EmailSubscriptionWire,
  SenderUnsubscribePreview,
  SenderUnsubscribeResult,
} from "@klorn/contract";
import { apiFetch } from "./api";

/** Decision 11: at most 20 senders per confirmation. */
export const MAX_BULK_SENDERS = 20;

/** One mail by id, or a sender in one account (null = the primary account). */
export type SenderRef =
  | { emailId: string }
  | { sender: string; linkedInboxAccountId: string | null };

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
}

/** The `data` of a success envelope; anything else is an error the caller reports. */
export function unwrapEnvelope<T>(body: Envelope<T> | null | undefined): T {
  if (!body || body.success !== true || body.data === undefined) {
    throw new Error(`API envelope: ${body?.code ?? "UNKNOWN"}`);
  }
  return body.data;
}

/** The fixed `code` of a failed request (apiFetch puts the body in the message), or null. */
export function senderUnsubscribeErrorCode(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const start = err.message.indexOf("{");
  if (start === -1) return null;
  try {
    const parsed = JSON.parse(err.message.slice(start)) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

/** The i18n key for a failed unsubscribe, by its code. */
export function senderUnsubscribeErrorKey(err: unknown): string {
  switch (senderUnsubscribeErrorCode(err)) {
    case "RECEIPT_UNAVAILABLE":
      return "senderUnsubscribe.error.receipt";
    case "NO_UNSUBSCRIBE_INFO":
      return "senderUnsubscribe.error.noInfo";
    case "NOT_FOUND":
      return "senderUnsubscribe.error.notFound";
    case "WEEKLY_TASTE_USED":
      return "taste.usedUp";
    case "CANNOT_SEND":
      return "senderUnsubscribe.error.cannotSend";
    case "RECIPIENT_CHANGED":
      return "senderUnsubscribe.error.recipientChanged";
    // "Also block" refusals, answered before anything was sent.
    case "BLOCK_UNAVAILABLE":
      return "senderUnsubscribe.error.blockUnavailable";
    case "PUBLIC_DOMAIN":
      return "senderBlock.error.publicDomain";
    case "OWN_ADDRESS":
      return "senderBlock.error.ownAddress";
    case "INVALID_VALUE":
      return "senderBlock.error.invalid";
    case "TOO_MANY_BLOCKS":
      return "senderBlock.error.tooMany";
    default:
      return "senderUnsubscribe.error.failed";
  }
}

/** "Also block this sender" is offered only when /me opened both features to this user. */
export function alsoBlockOffered(
  user: { unsubscribeActions?: boolean; senderBlock?: boolean } | null | undefined,
): boolean {
  return user?.unsubscribeActions === true && user?.senderBlock === true;
}

export async function previewSenderUnsubscribe(ref: SenderRef): Promise<SenderUnsubscribePreview> {
  const body = await apiFetch<Envelope<SenderUnsubscribePreview>>(
    "/api/email/senders/unsubscribe/preview",
    { method: "POST", body: JSON.stringify(ref) },
  );
  return unwrapEnvelope(body);
}

/**
 * `confirmedRecipient`: the mailto recipient the preview showed (null when none);
 * the server sends a mailto to that address only. `alsoBlock`: block the sender
 * for the mail that arrives from now on (sent only when true).
 */
export async function unsubscribeSender(
  ref: SenderRef,
  alsoArchive: boolean,
  confirmedRecipient: string | null,
  alsoBlock = false,
): Promise<SenderUnsubscribeResult> {
  const body = await apiFetch<Envelope<SenderUnsubscribeResult>>("/api/email/senders/unsubscribe", {
    method: "POST",
    body: JSON.stringify({
      ...ref,
      alsoArchive,
      confirmedRecipient,
      ...(alsoBlock ? { alsoBlock: true } : {}),
    }),
  });
  return unwrapEnvelope(body);
}

export async function bulkUnsubscribeSenders(
  senders: ReadonlyArray<{ sender: string; linkedInboxAccountId: string | null }>,
  alsoArchive: boolean,
): Promise<BulkUnsubscribeResult> {
  const body = await apiFetch<Envelope<BulkUnsubscribeResult>>(
    "/api/email/senders/unsubscribe/bulk",
    { method: "POST", body: JSON.stringify({ senders, alsoArchive }) },
  );
  return unwrapEnvelope(body);
}

/** A Subscriptions row's key: one sender in one account. */
export const subscriptionKey = (
  row: Pick<EmailSubscriptionWire, "sender" | "linkedInboxAccountId">,
) => `${row.linkedInboxAccountId ?? "primary"}:${row.sender}`;

/** Only one-click senders can be unsubscribed in bulk; a mailto is confirmed on its own. */
export function bulkEligible(row: Pick<EmailSubscriptionWire, "method">): boolean {
  return row.method === "one-click";
}

/** A new selection with `key` toggled; adding past the cap leaves it as it was. */
export function toggleSelection(
  selected: ReadonlySet<string>,
  key: string,
  max = MAX_BULK_SENDERS,
): ReadonlySet<string> {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else if (next.size < max) next.add(key);
  else return selected;
  return next;
}

/** What to tell the user after a single unsubscribe, as an i18n key and its numbers. */
export function unsubscribeOutcomeMessage(result: SenderUnsubscribeResult): {
  key: string;
  vars: Record<string, string>;
} {
  const archive = result.archive;
  const archived = archive?.status === "SKIPPED" ? 0 : (archive?.requested ?? 0);
  if (!result.unsubscribe.done) {
    return archived > 0
      ? { key: "senderUnsubscribe.toast.linkArchived", vars: { count: String(archived) } }
      : { key: "senderUnsubscribe.toast.link", vars: {} };
  }
  if (archive?.status === "SKIPPED" && archive.code === "BATCH_RUNNING") {
    return { key: "senderUnsubscribe.toast.doneArchiveBusy", vars: {} };
  }
  if (archive?.status === "SKIPPED" && archive.code === "ARCHIVE_FAILED") {
    return { key: "senderUnsubscribe.toast.doneArchiveFailed", vars: {} };
  }
  return archived > 0
    ? { key: "senderUnsubscribe.toast.doneArchived", vars: { count: String(archived) } }
    : { key: "senderUnsubscribe.toast.done", vars: {} };
}

type ToastTone = "success" | "error";

/** The "also block" part of an unsubscribe's outcome; null when no block was asked for. */
export function blockOutcomeMessage(
  result: Pick<SenderUnsubscribeResult, "block">,
): { key: string; vars: Record<string, string>; tone: ToastTone } | null {
  const block = result.block;
  if (!block) return null;
  if (block.status === "BLOCKED") {
    const target = block.scope === "DOMAIN" ? `@${block.value}` : block.value;
    return { key: "senderBlock.done", vars: { target }, tone: "success" };
  }
  return block.code === "TOO_MANY_BLOCKS"
    ? { key: "senderBlock.error.tooMany", vars: {}, tone: "error" }
    : { key: "senderUnsubscribe.toast.blockFailed", vars: {}, tone: "error" };
}

/** The whole toast after one unsubscribe: what happened, then the block's part; an error if it failed. */
export function unsubscribeToast(result: SenderUnsubscribeResult): {
  parts: Array<{ key: string; vars: Record<string, string> }>;
  tone: ToastTone;
} {
  const block = blockOutcomeMessage(result);
  const parts = [unsubscribeOutcomeMessage(result)];
  if (!block) return { parts, tone: "success" };
  return { parts: [...parts, { key: block.key, vars: block.vars }], tone: block.tone };
}

/** The toast's sentences as one line: Chinese sentences end in "。" and take no space. */
export function joinToastParts(texts: readonly string[], locale: string): string {
  return texts.join(locale.startsWith("zh") ? "" : " ");
}

/** Counts of a bulk result, for the summary line. */
export function bulkSummary(result: BulkUnsubscribeResult): {
  done: number;
  needsConfirmation: number;
  notDone: number;
} {
  const done = result.items.filter((item) => item.status === "done").length;
  const needsConfirmation = result.items.filter(
    (item) => item.code === "NEEDS_CONFIRMATION",
  ).length;
  return { done, needsConfirmation, notDone: result.items.length - done - needsConfirmation };
}

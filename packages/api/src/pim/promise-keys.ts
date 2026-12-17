/**
 * The dedupKey of a ledger row read from the user's own promise reply
 * (pim/reply-promise.ts): "reply:<inbox>:<message id>:<hash>". It names the
 * send, so commitment-completion.ts can tell that send is a promise (the next
 * commitment), never the evidence that an earlier one was kept. A leaf module:
 * completion imports it without the ingestion's module graph.
 */

import { createHash } from "node:crypto";

export const PROMISE_DEDUP_PREFIX = "reply:";
const HASH_LEN = 16;

function hashText(value: string): string {
  return createHash("sha256")
    .update(value.toLowerCase().replace(/\s+/g, " ").trim())
    .digest("hex")
    .slice(0, HASH_LEN);
}

export function promiseDedupKey(inbox: string, messageId: string, text: string): string {
  return `${PROMISE_DEDUP_PREFIX}${inbox}:${messageId}:${hashText(text)}`;
}

/** The send's message id from a promise row's dedupKey, or null for any other key. Pure. */
export function promiseSendIdOf(dedupKey: string | null): string | null {
  if (!dedupKey?.startsWith(PROMISE_DEDUP_PREFIX)) return null;
  const parts = dedupKey.slice(PROMISE_DEDUP_PREFIX.length).split(":");
  // inbox : message id (which may itself hold ":") : hash
  if (parts.length < 3) return null;
  const id = parts.slice(1, -1).join(":");
  return id || null;
}

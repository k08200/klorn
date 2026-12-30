/**
 * Pure logic for Today's "Customers to reply" block (CustomerReplies.tsx).
 * The list itself is the server's (GET /api/inbox/customer-replies); nothing
 * here decides what a request is.
 */
import type { CustomerReply, CustomerReplySource, CustomerUndatedQuote } from "@klorn/contract";

export interface CustomerRepliesPageLike {
  replies: CustomerReply[];
  undatedQuotes?: CustomerUndatedQuote[];
  gmailCheckIncomplete?: boolean;
}

/**
 * Dated replies (earliest due first) and undated quote requests across every
 * loaded page. A thread is listed once: a dated row wins over an undated one,
 * and the first undated row over a later page's copy. A page from an older
 * server without `undatedQuotes` contributes no undated rows. Same rule as the
 * web (packages/web/src/app/today/customer-replies.tsx).
 */
export function mergeCustomerReplyPages(pages: readonly CustomerRepliesPageLike[]): {
  replies: CustomerReply[];
  undated: CustomerUndatedQuote[];
} {
  const sorted = pages
    .flatMap((page) => (Array.isArray(page.replies) ? page.replies : []))
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const seen = new Set<string>();
  const replies: CustomerReply[] = [];
  for (const item of sorted) {
    if (seen.has(item.threadKey)) continue;
    seen.add(item.threadKey);
    replies.push(item);
  }
  const undated: CustomerUndatedQuote[] = [];
  for (const page of pages) {
    if (!Array.isArray(page.undatedQuotes)) continue;
    for (const item of page.undatedQuotes) {
      if (seen.has(item.threadKey)) continue;
      seen.add(item.threadKey);
      undated.push(item);
    }
  }
  return { replies, undated };
}

/** The question beside "Mark as done": a Gmail request closes its whole thread. */
export function doneQuestionKey(
  item: Pick<CustomerReplySource, "doneScope">,
): "today.customerReplies.done.questionThread" | "today.customerReplies.done.question" {
  return item.doneScope === "thread"
    ? "today.customerReplies.done.questionThread"
    : "today.customerReplies.done.question";
}

const QUOTE_STATUS_KEYS = {
  awaitingQuote: "today.customerReplies.quote.awaitingQuote",
  unverified: "today.customerReplies.quote.unverified",
} as const;

/** The quote-progress line of a row, or null when the server sent none it knows. */
export function quoteStatusKey(
  item: Pick<CustomerReplySource, "quoteStatus">,
): (typeof QUOTE_STATUS_KEYS)[keyof typeof QUOTE_STATUS_KEYS] | null {
  return item.quoteStatus ? (QUOTE_STATUS_KEYS[item.quoteStatus] ?? null) : null;
}

/**
 * "Dec 7, 5:00 PM" in the reader's zone, "Dec 7" when the mail names no hour
 * (`dueTimeKnown: false`); the raw value when it does not parse.
 */
export function formatDueAt(
  { dueAt, dueTimeKnown }: Pick<CustomerReply, "dueAt" | "dueTimeKnown">,
  intlTag: string,
  timeZone: string,
): string {
  const date = new Date(dueAt);
  if (Number.isNaN(date.getTime())) return dueAt;
  return new Intl.DateTimeFormat(intlTag, {
    month: "short",
    day: "numeric",
    ...(dueTimeKnown === false ? {} : { hour: "numeric", minute: "2-digit" }),
    timeZone,
  }).format(date);
}

/**
 * A send that may or may not have reached the recipient: the provider's answer was a
 * 5xx, or never came (timeout, aborted request, reset connection). Distinct from a
 * rejection, where the provider said no and nothing was sent.
 *
 * Every provider's send throws it (Gmail, Outlook, SMTP). Callers must not retry on
 * their own and must tell the user to check the mailbox's Sent folder first: a retry
 * can deliver twice.
 *
 * The message carries nothing about the mail; the underlying error is on `cause`.
 */

/** What the user reads. Never "failed": the mail may be in the recipient's inbox. */
export const SEND_OUTCOME_UNKNOWN_MESSAGE =
  "The message may already have been sent. Check Sent Items before retrying.";

export class SendOutcomeUnknownError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(
      "The message may already have been sent; the provider's answer was not received.",
      options,
    );
    this.name = "SendOutcomeUnknownError";
  }
}

/** Failures before a connection existed, so the request never left. ETIMEDOUT is not
 * one: a stalled read reports it too. */
const NEVER_CONNECTED_CODES: ReadonlySet<unknown> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const REQUEST_TIMEOUT = 408;
const MAX_CAUSE_DEPTH = 5;

/**
 * Whether a failed HTTP send leaves open that the message went out. Only two things
 * prove it did not: the provider's own 4xx, or a connection that was never made.
 * Anything else, known or not, is open. A 408 is open: it can come from a proxy.
 */
export function sendOutcomeIsOpen(err: unknown, status: number | undefined): boolean {
  if (status !== undefined) return status < 400 || status >= 500 || status === REQUEST_TIMEOUT;
  let current: unknown = err;
  for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (NEVER_CONNECTED_CODES.has((current as { code?: unknown }).code)) return false;
    current = (current as { cause?: unknown }).cause;
  }
  return true;
}

/**
 * Held mails of one IMAP mailbox leave one after another.
 *
 * Such a mailbox does one thing at a time and turns a task away after 20 s, or
 * when its owner has ten open (imap-session.ts). That is right for a person who
 * waits for an answer. A crowd of held mails due together (after a restart, or a
 * hand-over) was turned away the same way: mails that nobody had taken back did
 * not go. So a held mail stands in line BEFORE it is claimed:
 *
 * - it is still HELD, so it can be taken back, and a restart finds it as it was;
 * - no receipt exists until it really goes;
 * - what the person does meanwhile (archive, read) goes first, because the next
 *   mail starts only when the mailbox has nothing else to do.
 */

import { mailboxIdle, withPatience } from "./providers/imap-session.js";

/** A mailbox that is never idle does not keep a mail for good: it then joins the queue. */
export const IDLE_WAIT_MS = 4 * 60_000;

/** rowId -> settles when the last one in line is done. */
const lines = new Map<string, Promise<void>>();
const standing = new Set<string>();
let closing = new AbortController();

function untilAborted(work: Promise<unknown>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      signal.removeEventListener("abort", done);
      resolve();
    };
    signal.addEventListener("abort", done);
    void work.then(done, done);
  });
}

/**
 * Run `send` when it is this mail's turn at the mailbox. Null when it did not
 * run: the mail already stands in line, or the line was closed (closeLines).
 */
export async function inMailboxLine<T>(
  rowId: string,
  sendId: string,
  send: () => Promise<T>,
): Promise<T | null> {
  if (standing.has(sendId)) return null;
  standing.add(sendId);
  const { signal } = closing;
  const before = lines.get(rowId) ?? Promise.resolve();
  let leave = () => {};
  const mine = new Promise<void>((resolve) => {
    leave = resolve;
  });
  const line = before.then(() => mine);
  lines.set(rowId, line);
  try {
    await untilAborted(before, signal);
    if (!signal.aborted) await untilAborted(mailboxIdle(rowId, IDLE_WAIT_MS), signal);
    if (signal.aborted) return null;
    return await withPatience(send);
  } finally {
    standing.delete(sendId);
    leave();
    if (lines.get(rowId) === line) lines.delete(rowId);
  }
}

/** Send everybody in line home, still HELD (a stop, a hand-over). One already leaving goes on. */
export function closeLines(): void {
  closing.abort();
  closing = new AbortController();
}

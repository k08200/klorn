/**
 * The send that can still be taken back (MAIL_V3 undo send, mail.md MD-6 /
 * §7.7): one at a time, the most recent. A compose or reply that the API held
 * (HTTP 202, HeldSendResponse) is put here; the UndoSendToast mounted by the
 * Mail layout reads it, so the offer survives the composer closing and the
 * move from the reader back to the list. A module store, not React state:
 * the composer and the toast live in different subtrees.
 */

import type { HeldSendResponse } from "@klorn/contract";

export interface HeldSend {
  outboxId: string;
  /** ISO time the message leaves. */
  sendAt: string;
  delaySeconds: number;
  /** What the toast names (the subject); null for none. */
  subject: string | null;
  /** Put the message back where it was written, after a successful undo. */
  restore?: () => void;
  /** The hold is over and the message left; `known` is false when nobody can say it did. */
  left?: (known: boolean) => void;
}

type Listener = () => void;

let current: HeldSend | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function holdSend(
  response: HeldSendResponse,
  extra: Pick<HeldSend, "subject" | "restore" | "left">,
): void {
  current = {
    outboxId: response.outboxId,
    sendAt: response.sendAt,
    delaySeconds: response.delaySeconds,
    subject: extra.subject,
    restore: extra.restore,
    left: extra.left,
  };
  emit();
}

/** Forget the held send (it left, it was taken back, or the toast was dismissed). */
export function clearHeldSend(outboxId?: string): void {
  if (!current || (outboxId !== undefined && current.outboxId !== outboxId)) return;
  current = null;
  emit();
}

export function currentHeldSend(): HeldSend | null {
  return current;
}

export function subscribeHeldSend(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

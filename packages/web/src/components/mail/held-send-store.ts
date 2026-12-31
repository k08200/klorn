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
  /** Put the message back where it was written. `unsentId`: refused, and kept for Home too. */
  restore?: (unsentId?: string) => void;
  /** The hold is over and the server says the message went out. */
  sent?: () => void;
  /**
   * Undo was pressed: "asking" while its request runs, "waiting" while the
   * server restarts and cannot say yet. The countdown ends nothing meanwhile.
   */
  undo?: "asking" | "waiting";
}

type Listener = () => void;

/** Sends whose countdown is over and whose end is not known yet. */
const owed = new Set<string>();

let current: HeldSend | null = null;
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function holdSend(
  response: HeldSendResponse,
  extra: Pick<HeldSend, "subject" | "restore" | "sent">,
): void {
  current = {
    outboxId: response.outboxId,
    sendAt: response.sendAt,
    delaySeconds: response.delaySeconds,
    subject: extra.subject,
    restore: extra.restore,
    sent: extra.sent,
  };
  emit();
}

/**
 * The server holds it anew: its undo time runs once more after a restart. False
 * when another send is on offer meanwhile; there is room for one.
 */
export function holdAgain(send: HeldSend, sendAt: string): boolean {
  if (current) return false;
  current = { ...send, sendAt, undo: undefined };
  emit();
  return true;
}

/** While `on`, somebody still asks how this send ended. */
export function markOwed(outboxId: string, on: boolean): void {
  if (on) owed.add(outboxId);
  else owed.delete(outboxId);
}

/** An Undo is on its way. Loading the page again would end it, and the mail would leave. */
export const undoPending = (): boolean => current?.undo !== undefined;

/** A mail on offer, being taken back or not known to have ended: it needs this page. */
export const sendUnsettled = (now: number = Date.now()): boolean =>
  undoPending() || owed.size > 0 || (current !== null && Date.parse(current.sendAt) > now);

/** Forget the held send (it left, it was taken back, or the toast was dismissed). */
export function clearHeldSend(outboxId?: string): void {
  if (!current || (outboxId !== undefined && current.outboxId !== outboxId)) return;
  current = null;
  emit();
}

/** False when another send has taken its place meanwhile. */
export function updateHeldSend(
  outboxId: string,
  change: Partial<Pick<HeldSend, "sendAt" | "undo">>,
): boolean {
  if (current?.outboxId !== outboxId) return false;
  current = { ...current, ...change };
  emit();
  return true;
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

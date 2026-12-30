/**
 * What the reply box decides about who gets a reply to everyone. Pure, so the api
 * vitest suite can pin it. The limit is the server's
 * (packages/api/src/mail/outbound-message.ts MAX_RECIPIENTS).
 */

import type { ReplyAllWire } from "@klorn/contract";
import { splitAddresses, validAddress } from "./forward-model";

export const MAX_REPLY_RECIPIENTS = 20;

/** The user's choice. It lives in the draft, so an undone send brings it back too. */
export interface ReplyRecipients {
  /** False: the sender alone, whatever else is filled in below. */
  everyone: boolean;
  /** People of the mail the user unticked. */
  leftOut: readonly string[];
  /** More addresses, as typed. */
  cc: string;
  bcc: string;
}

/** What every reply starts as. */
export const TO_SENDER: ReplyRecipients = { everyone: false, leftOut: [], cc: "", bcc: "" };

const key = (address: string) => address.trim().toLowerCase();

/** The send's extra recipients; none for a plain reply. */
export function extraRecipients(
  offer: ReplyAllWire | null | undefined,
  recipients: ReplyRecipients | undefined,
): { cc?: string[]; bcc?: string[] } {
  if (!recipients?.everyone) return {};
  const people = (offer?.people ?? [])
    .map((person) => person.address)
    .filter((address) => !recipients.leftOut.includes(address));
  const cc = [...people, ...splitAddresses(recipients.cc)];
  const bcc = splitAddresses(recipients.bcc);
  return { ...(cc.length > 0 ? { cc } : {}), ...(bcc.length > 0 ? { bcc } : {}) };
}

/** How many mailboxes the send reaches, each counted once. */
export function reachedCount(to: string, extra: { cc?: string[]; bcc?: string[] }): number {
  return new Set([to, ...(extra.cc ?? []), ...(extra.bcc ?? [])].map(key).filter(Boolean)).size;
}

export type RecipientsProblem = { kind: "address"; address: string } | { kind: "tooMany" };

/** Why the reply cannot go to these people, or null. */
export function recipientsProblem(
  to: string,
  extra: { cc?: string[]; bcc?: string[] },
): RecipientsProblem | null {
  const bad = [...(extra.cc ?? []), ...(extra.bcc ?? [])].find((a) => !validAddress(a));
  if (bad !== undefined) return { kind: "address", address: bad };
  return reachedCount(to, extra) > MAX_REPLY_RECIPIENTS ? { kind: "tooMany" } : null;
}

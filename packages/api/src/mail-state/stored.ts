/**
 * The state of mail that came before the states did, from what is stored about it: no model
 * is asked. `done` only where the user said so. What was never read stays "not read yet".
 */

import type { MailState } from "@klorn/contract";
import { homeMineReason } from "../judge/v3/home-mine.js";
import type { FactsV1, RelationshipSnapshot } from "../judge/v3/policy-types.js";
import type { PreFactSignals } from "../judge/v3/pre-facts.js";

/** Older requests are shown to read, with what they are, and not as something to do today. */
export const OPEN_DAYS = 30;
/** A reply this old waits for nobody any more, as far as anyone can tell. */
export const ANSWERED_DAYS = 14;
const DAY = 86_400_000;

export interface StoredMail {
  subject: string;
  text: string;
  receivedAt: Date;
  dmarcPass: boolean | null;
  suspicious: boolean;
  /** AttentionItem: null when the mail never got one. */
  tier: string | null;
  status: string | null;
  snoozedUntil: Date | null;
  /** The last mail of the user's own in this conversation, or the reply noted on the mail. */
  repliedAt: Date | null;
  facts: FactsV1 | null;
  signals: Partial<PreFactSignals> | null;
  relationship: RelationshipSnapshot | null;
}

export interface StoredState {
  state: MailState | "new";
  reason: string;
  quote?: string | null;
  dueAt?: Date | null;
  sentAt?: Date | null;
  laterUntil?: Date | null;
}

/** The first day the mail names for something asked of the user, and the words that ask. */
export function firstAsk(facts: FactsV1 | null): { dueAt: Date | null; quote: string | null } {
  const asks = facts?.asks ?? [];
  const dated = asks
    .flatMap((ask) => (ask.due ? [{ ask, at: new Date(ask.due) }] : []))
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  return { dueAt: dated?.at ?? null, quote: (dated?.ask ?? asks[0])?.evidence ?? null };
}

export function storedState(mail: StoredMail, now: Date): StoredState {
  const age = now.getTime() - mail.receivedAt.getTime();
  if (mail.dmarcPass === false || mail.suspicious) return { state: "see", reason: "caution" };
  if (mail.status === "DISMISSED") return { state: "done", reason: "closed" };
  if (mail.repliedAt && mail.repliedAt >= mail.receivedAt) {
    return now.getTime() - mail.repliedAt.getTime() < ANSWERED_DAYS * DAY
      ? { state: "waiting", reason: "sent", sentAt: mail.repliedAt }
      : { state: "see", reason: "answered" };
  }
  const laterUntil =
    mail.status === "SNOOZED" && mail.snoozedUntil && mail.snoozedUntil > now
      ? mail.snoozedUntil
      : null;
  const ask = firstAsk(mail.facts);
  const reason = mail.facts
    ? homeMineReason({
        facts: mail.facts,
        signals: mail.signals,
        relationship: mail.relationship,
        senderAuthenticated: mail.dmarcPass,
        subject: mail.subject,
        text: mail.text,
      })
    : null;
  const ahead = ask.dueAt !== null && ask.dueAt > now;
  const toUser = mail.facts ? !["bulk", "me_cc"].includes(mail.facts.addressedTo) : false;
  const urgent = mail.tier === "PUSH" || mail.tier === "CALL" || mail.tier === "MEETING";
  const theirs = reason ?? (ahead && toUser ? "act" : urgent ? "open" : null);
  if (theirs) {
    return age < OPEN_DAYS * DAY || ahead
      ? { state: "mine", reason: theirs, ...ask, laterUntil }
      : { state: "see", reason: "open" };
  }
  // Read by the model with nothing asked, or filed by the judge as something to know.
  if (mail.facts || mail.tier === "INFO" || mail.tier === "SILENT") {
    return { state: "see", reason: "quiet" };
  }
  return { state: "new", reason: "new" };
}

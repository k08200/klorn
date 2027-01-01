/**
 * What code makes of the model's answer about a mail (prompt.ts). The table's rules are the
 * model's to apply; these hold whatever it answered:
 *
 *  - a sender that failed the check, or a suspected fraud: `see` with a warning, no ring;
 *  - `waiting` only when nobody but the other side moves next. Klorn does not send on its own
 *    here, so an answer that needs a reply first is the owner's until that reply has gone out;
 *  - `done` only on a mail whose sender was checked; and an advertisement, a thank-you or a
 *    notice in the same conversation never closes a matter that waits for the owner;
 *  - no answer, or one its own situation does not allow, is doubt: the owner's.
 */

import type { MailState } from "@klorn/contract";
import { GROUPS, type TableState } from "./standard.js";

export type SenderCheck = "pass" | "fail" | "none";

export interface StateAnswer {
  situation: number | null;
  state: MailState | null;
  send: "alone" | "tap" | "draft" | "none" | null;
  ring: boolean;
  /** The id the prompt gave an open matter ("M1"), or null. */
  matter: string | null;
  why: string;
}

export interface Settled {
  state: MailState;
  /** A key of why.ts. */
  reason: string;
  ring: boolean;
}

export interface SettleContext {
  senderCheck: SenderCheck;
  /** Marked as phishing by the judge, or a caution of mail-caution.ts. */
  suspicious: boolean;
  /** The matter's state before this mail; null for a new one. */
  before: MailState | null;
}

const STATE_WORD = /\b(mine|waiting|see|done)\b/g;

/** The states a situation can end in: its own, and those its rule names. */
export const ALLOWED: ReadonlyMap<number, ReadonlySet<TableState>> = new Map(
  Object.values(GROUPS)
    .flat()
    .map(([id, , state, , rule]) => [
      id,
      new Set([state, ...[...rule.matchAll(STATE_WORD)].map((m) => m[1] as TableState)]),
    ]),
);

/** Situations whose `done` ends the matter, not only this mail. */
const ENDS_IT = new Set([2, 9, 15, 27, 28, 31, 38, 55, 56, 58, 59, 61, 67, 81]);
/** `done` that still rings: a link or a code in use. */
const RINGS_WHEN_DONE = new Set([50, 51]);
/** Rings by the table's own word, whatever the model said. */
const ALWAYS_RINGS = new Set([3, 37, 47, 48]);

/** Reasons that say Klorn could not decide: the owner is asked, and the answer is kept. */
export const isDoubt = (reason: string): boolean =>
  reason === "unsure" || reason === "unread" || reason === "doubt";

const DOUBT: Settled = { state: "mine", reason: "unsure", ring: false };
const CAUTION: Settled = { state: "see", reason: "caution", ring: false };
/** The matter was the owner's, and this mail does not change that. */
const STILL: Settled = { state: "mine", reason: "still", ring: false };

export function settleAnswer(answer: StateAnswer | null, context: SettleContext): Settled {
  if (context.senderCheck === "fail" || context.suspicious) return CAUTION;
  const situation = answer?.situation ?? 0;
  const allowed = ALLOWED.get(situation);
  if (!answer?.state || !allowed) return DOUBT;
  // A state its situation does not know is a guess, and the owner's is the safe side of one.
  if (answer.state !== "mine" && !allowed.has(answer.state)) return DOUBT;

  const reason = `s${situation}`;
  const mine = { state: "mine" as const, reason, ring: answer.ring || ALWAYS_RINGS.has(situation) };
  switch (answer.state) {
    case "mine":
      return mine;
    case "waiting":
      return answer.send === "none" ? { state: "waiting", reason, ring: false } : mine;
    case "done": {
      if (context.before === "mine" && !ENDS_IT.has(situation)) return STILL;
      if (context.senderCheck !== "pass") return { state: "see", reason, ring: false };
      return { state: "done", reason, ring: answer.ring && RINGS_WHEN_DONE.has(situation) };
    }
    case "see":
      return context.before === "mine" ? STILL : { state: "see", reason, ring: false };
  }
}

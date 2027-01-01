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
import type { PointsAnswer } from "./points.js";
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
  points: PointsAnswer | null;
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
  /** Headers of an automatic or a list mail. */
  automatic?: boolean;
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

/** A sales mail; sent to a list it is advertising, whatever its subject claims. */
const ADVERTS = new Set([33, 72]);

/** Reasons that say Klorn could not decide: the owner is asked, and the answer is kept. */
export const isDoubt = (reason: string): boolean =>
  reason === "unsure" || reason === "unread" || reason === "doubt";

const LEFT_OUT = 6;
const DOUBT: Settled = { state: "mine", reason: "unsure", ring: false };
const CAUTION: Settled = { state: "see", reason: "caution", ring: false };
/** The matter was the owner's, and this mail does not change that. */
const STILL: Settled = { state: "mine", reason: "still", ring: false };

const WAITS: ReadonlySet<number> = new Set(
  Object.values(GROUPS)
    .flat()
    .flatMap(([id, , state]) => (state === "waiting" ? [id] : [])),
);

const isTheirTurn = (situation: number, { points, send }: StateAnswer) =>
  WAITS.has(situation) &&
  send === "none" &&
  points &&
  points.closed > 0 &&
  points.next !== "owner" &&
  !points.open.some(({ by }) => by === "owner");

export function settleAnswer(answer: StateAnswer | null, context: SettleContext): Settled {
  if (context.senderCheck === "fail" || context.suspicious) return CAUTION;
  const situation = answer?.situation ?? 0;
  const allowed = ALLOWED.get(situation);
  // What already waited goes on waiting, whatever situation the mail was put in.
  // But for an answer that left something out: that has to be asked again.
  const goesOn = context.before === "waiting" && situation !== LEFT_OUT;
  if (answer?.state === "waiting" && goesOn && answer.send === "none") {
    return {
      state: "waiting",
      reason: allowed?.has("waiting") ? `s${situation}` : "owed",
      ring: false,
    };
  }
  if (!answer?.state || !allowed) return DOUBT;
  const reason = `s${situation}`;
  // Bulk advertising opens nothing and is over as it comes, also from a sender nobody checked.
  if (ADVERTS.has(situation) && answer.state !== "mine" && context.automatic && !context.before) {
    return { state: "done", reason: "s72", ring: false };
  }
  // Everything of the owner's is done, and its situation is one of waiting: an application that
  // came in is no decision on it.
  if (answer.state === "done" && !allowed.has("done") && isTheirTurn(situation, answer)) {
    return { state: "waiting", reason, ring: false };
  }
  // A state its situation does not know is a guess, and the owner's is the safe side of one.
  if (answer.state !== "mine" && !allowed.has(answer.state)) return DOUBT;

  const mine = { state: "mine" as const, reason, ring: answer.ring || ALWAYS_RINGS.has(situation) };
  switch (answer.state) {
    case "mine":
      return mine;
    case "waiting":
      return answer.send === "none" && situation !== LEFT_OUT
        ? { state: "waiting", reason, ring: false }
        : mine;
    case "done": {
      if (context.before === "mine" && !ENDS_IT.has(situation)) return STILL;
      if (context.senderCheck !== "pass") return { state: "see", reason, ring: false };
      return { state: "done", reason, ring: answer.ring && RINGS_WHEN_DONE.has(situation) };
    }
    case "see":
      return context.before === "mine" ? STILL : { state: "see", reason, ring: false };
  }
}

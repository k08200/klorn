/**
 * The ported rules with their types: the one door to reply-plan.ts and what
 * it stands on, which stay as the benchmark has them (untyped, see their head).
 * Types from benchmark/mail-flow/reply-plan.d.mts at commit cdae95379.
 */

import * as plan from "./reply-plan.js";

export interface ThreadMail {
  id: string;
  /** YYYY-MM-DD in the owner's time zone. */
  at: string;
  /** out: the owner, in this conversation. in: the desk, here. other: another mail. */
  dir: "out" | "in" | "other";
  from: string;
  text: string;
}

export interface NewMail {
  from: string;
  senderCheck: "pass" | "fail" | "none";
  automaticHeaders: boolean;
  subject: string;
  body: string;
}

export type ReplyLanguage = "ko" | "en" | "zh";
/** One answer of the model: checked field by field, never trusted. */
export type Reading = Record<string, unknown>;

interface Conversation {
  mail: NewMail;
  mails: ThreadMail[];
}

interface Rules {
  keepBefore(x: Conversation): string[];
  keepAfter(
    first: Reading,
    second: Reading,
    x: Conversation & { now: string; owner: string },
  ): string[];
  render(
    first: Reading,
    x: Conversation & { lang: ReplyLanguage; owner: string; byOwner?: boolean },
  ): string;
  holdsPersonal(text: string): boolean;
  noticeFor(
    first: Reading | null,
    why: string[],
    x: { mail: NewMail; lang: ReplyLanguage; now?: string },
  ): string | null;
  /** After a reply went out alone: what it did, and whether the matter is over. */
  sentNotice(
    first: Reading | null,
    x: { mail: Pick<NewMail, "from">; lang: ReplyLanguage },
  ): { state: "done" | "waiting"; text: string } | null;
  /** What the owner should look at, or null when no reply may lie ready. */
  lookAt(first: Reading, why: string[], lang: ReplyLanguage): string[] | null;
  liesReady(why: string[]): boolean;
  listsHold(answer: Reading, properties: Record<string, unknown>): boolean;
  unwrap(x: unknown): Reading | null;
}

export const {
  keepBefore,
  keepAfter,
  render,
  holdsPersonal,
  noticeFor,
  sentNotice,
  lookAt,
  liesReady,
  listsHold,
  unwrap,
} = plan as unknown as Rules;

/**
 * The kinds that may ever leave without the owner (founder, 2026-12-31). A list of what is
 * allowed, so that a kind added later is not sent alone until it is written here.
 */
export const SENT_ALONE: ReadonlySet<unknown> = new Set([
  "ask_again",
  "send_by_mail",
  "refund_late",
  "handover",
  "thanks",
]);
/** Free times and appointments have not passed the benchmark: refused, whatever a reading says. */
export const NOT_PASSED: ReadonlySet<unknown> = new Set(["offer_times", "confirm_time"]);

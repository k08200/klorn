/**
 * What is learned about this person from what they did with the replies that lay ready
 * (personal.ts, their-words.ts). For every account, without a switch of its own.
 *
 * It does not stop where it was wrong, it learns what was wrong. Another wording: from then on it
 * writes in theirs. Another number, day or quote, or a "don't send": the next reply of that kind to
 * that house is shown first, and once one went as written it answers alone again. Only "I write
 * to them myself" closes it. Nothing learned opens one of the common limits: the verified sender,
 * the shown facts, the harmless step and the consent for the contact (send-alone-gate.ts) stand
 * before it.
 */

import { approvalOutcome } from "../agentcore/approval-outcome.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import * as personal from "./personal.js";
import { readyMark } from "./store.js";
import * as words from "./their-words.js";

export interface Deed {
  /** Epoch ms of the answer. */
  at: number;
  address: string;
  /** The kind of reply: "thanks", "ask_again" and so on. */
  kind: string;
  lang: string;
  did: "sent_as_written" | "changed_tone" | "changed_content" | "refused";
  /** What was wrong: "wrong", "not_needed", "mine_to_write" or "tone". */
  because?: string;
  /** [ours, theirs]: sentences that they put in other words. */
  pairs: [string, string][];
}

interface Rules {
  personLets(
    person: { start: "alone" | "ask"; words: never[]; events: Deed[] },
    mail: { address: string; kind: string },
    now: number,
  ): { may: boolean; why: string };
  whatChanged(before: string, after: string): Pick<Deed, "did" | "because" | "pairs">;
  theirWords(edits: Deed[], to: { address: string; lang: string }): Map<string, string>;
  inTheirWords(text: string, own: Map<string, string>): string;
  WHY_NOT: Record<string, { text: string; answers: [string, string][] }>;
}
const rules = { ...personal, ...words } as unknown as Rules;
export const WHY_NOT = rules.WHY_NOT;

const DAY_MS = 86_400_000;
/** Evidence counts half after 120 days; after two years it says nothing. */
const LOOKBACK_MS = 730 * DAY_MS;
const LIMIT = 500;

/** The reason they gave, when it is one of the offered answers; else it was simply not right. */
const reasonOf = (said: string | null): string =>
  Object.values(WHY_NOT)
    .flatMap((question) => question.answers)
    .find(([label]) => label === said?.trim())?.[1] ?? "wrong";

const bodyOf = (toolArgs: unknown): string | null => {
  const body = (toolArgs as { body?: unknown } | null)?.body;
  return typeof body === "string" ? body : null;
};

/** What the owner did with the replies that lay ready. Expired and outdated ones say nothing. */
export async function deedsOf(userId: string, now: number): Promise<Deed[]> {
  const rows = await prisma.pendingAction.findMany({
    where: {
      userId,
      toolName: "send_email",
      status: { in: ["EXECUTED", "REJECTED"] },
      toolArgs: { path: ["support_reply"], equals: true },
      updatedAt: { gte: new Date(now - LOOKBACK_MS) },
    },
    orderBy: { updatedAt: "desc" },
    take: LIMIT,
    select: {
      status: true,
      result: true,
      rejectionReason: true,
      toolArgs: true,
      updatedAt: true,
      message: { select: { metadata: true } },
    },
  });
  return rows.flatMap((row): Deed[] => {
    const mark = readyMark(row.message.metadata);
    if (!mark?.reply) return [];
    const base = {
      at: row.updatedAt.getTime(),
      address: mark.to,
      kind: mark.reply,
      lang: mark.lang ?? "",
      pairs: [],
    };
    switch (approvalOutcome(row)) {
      case "DONE": {
        // Edited in Approvals, it goes out under the same row: the text tells.
        const sent = bodyOf(row.toolArgs);
        if (!mark.text || sent === null) return [{ ...base, did: "sent_as_written" }];
        return [{ ...base, ...rules.whatChanged(mark.text, sent) }];
      }
      // Sent from the composer instead: what it became is not stored here.
      case "EDITED_SENT":
        return [{ ...base, did: "changed_content", because: "wrong" }];
      case "REJECTED":
        return [{ ...base, did: "refused", because: reasonOf(row.rejectionReason) }];
      default:
        return [];
    }
  });
}

export interface Learned {
  /** May a reply of this kind go to this address without the owner? */
  letsGo(address: string, kind: string): boolean;
  /** The reply as this person would put it. What holds a fact is never touched. */
  say(text: string, to: { address: string; lang: string }): string;
}

/** When the past cannot be read, nothing goes alone, and the reply lies ready in our words. */
export async function learnedOf(userId: string, now = Date.now()): Promise<Learned> {
  try {
    const events = await deedsOf(userId, now);
    return {
      letsGo: (address, kind) =>
        rules.personLets({ start: "alone", words: [], events }, { address, kind }, now).may,
      say: (text, to) => rules.inTheirWords(text, rules.theirWords(events, to)),
    };
  } catch (err) {
    logDbFailure("[SUPPORT-REPLY] what was learned could not be read", err, { ids: { userId } });
    captureDbFailure("[SUPPORT-REPLY] what was learned could not be read", err, {
      tags: { scope: "support-reply.person" },
      extra: { userId },
    });
    return { letsGo: () => false, say: (text) => text };
  }
}

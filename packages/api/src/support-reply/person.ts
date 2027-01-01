/**
 * What this person lets the AI send alone, learned from what they did with the replies that lay
 * ready (personal.ts). For every account, without a switch of its own.
 *
 * It only ever narrows. The verified sender, the shown facts, the harmless step and the consent
 * for the contact (send-alone-gate.ts) all stand before it, and nothing learned here opens one
 * of them. A reply that the person refused or rewrote makes the next one of its kind to the same
 * house lie ready again; two kinds refused, and every reply to that house does; refused at a
 * third of the houses, and that kind does everywhere. It fades with time and with replies sent
 * as written.
 */

import { approvalOutcome } from "../agentcore/approval-outcome.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import * as personal from "./personal.js";
import { readyMark } from "./store.js";

export interface Deed {
  /** Epoch ms of the answer. */
  at: number;
  address: string;
  /** The kind of reply: "thanks", "ask_again" and so on. */
  kind: string;
  did: "sent_as_written" | "changed_content" | "refused";
}

interface PersonRules {
  personLets(
    person: { start: "alone" | "ask"; words: never[]; events: Deed[] },
    mail: { address: string; kind: string },
    now: number,
  ): { may: boolean; why: string };
}
const { personLets } = personal as unknown as PersonRules;

const DAY_MS = 86_400_000;
/** Evidence counts half after 120 days; after two years it says nothing. */
const LOOKBACK_MS = 730 * DAY_MS;
const LIMIT = 500;

const DID = {
  DONE: "sent_as_written",
  EDITED_SENT: "changed_content",
  REJECTED: "refused",
} as const;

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
      updatedAt: true,
      message: { select: { metadata: true } },
    },
  });
  return rows.flatMap((row) => {
    const mark = readyMark(row.message.metadata);
    const outcome = approvalOutcome(row);
    const did = outcome in DID ? DID[outcome as keyof typeof DID] : null;
    if (!mark?.reply || !did) return [];
    return [{ at: row.updatedAt.getTime(), address: mark.to, kind: mark.reply, did }];
  });
}

/** False, and the reply lies ready: also when what the person did cannot be read. */
export async function personLetsItGo(
  userId: string,
  address: string,
  kind: string,
  now = Date.now(),
): Promise<boolean> {
  try {
    const events = await deedsOf(userId, now);
    return personLets({ start: "alone", words: [], events }, { address, kind }, now).may;
  } catch (err) {
    logDbFailure("[SUPPORT-REPLY] learned permission could not be read", err, { ids: { userId } });
    captureDbFailure("[SUPPORT-REPLY] learned permission could not be read", err, {
      tags: { scope: "support-reply.person" },
      extra: { userId },
    });
    return false;
  }
}

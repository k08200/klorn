/**
 * Room for a mail a Free user wrote themselves (FREE_OWN_SEND_ENABLED,
 * billing/own-send.ts). A send route takes room right before the mail is held or
 * leaves; when there is none it answers 429 and nothing is sent.
 *
 * - The count and the new slot are one transaction under a per-user lock, so two
 *   sends at the same moment cannot both take the last room.
 * - No count, no send: a database error refuses (503).
 * - A mail that certainly did not go gives its room back: one that left at once
 *   by deleting its slot, a held one through its HeldSend row (cancelled, refused).
 *   Anything else counts: sent, outcome unknown, a crash in between.
 *
 * Whoever is not a marked Free sender (requireOwnSend) takes no room and causes no
 * read. A slot holds a number and a time, never an address or a word of the mail.
 */

import { randomUUID } from "node:crypto";
import type { FreeSendLimitError } from "@klorn/contract";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getUserId } from "../auth.js";
import { isFreeSender } from "../billing/own-send.js";
import { prisma } from "../db.js";
import { ActionReceiptMismatchError } from "../judge/attention-floor.js";
import { captureDbFailure } from "../report-db-failure.js";
import {
  FREE_OWN_SEND_RECIPIENTS,
  FREE_SEND_WINDOW_MS,
  type RoomAnswer,
  roomFor,
} from "./free-send-count.js";

/** Slots older than this are deleted; well past the window, for a mail held through an outage. */
const KEEP_SLOTS_MS = 7 * FREE_SEND_WINDOW_MS;

/** Outcomes of an immediate send after which nothing left. */
const NOT_SENT_KINDS: ReadonlySet<string> = new Set([
  "receipt_unavailable",
  "unsupported",
  "refused",
  "not_found",
  "payload_mismatch",
  "repeat",
]);

/** The room one mail took. */
export interface SendRoom {
  /** The id its HeldSend row must get, when it has one. */
  heldSendId: string | undefined;
  /** Hold the mail; room is given back when no row was written. */
  hold<T>(run: () => Promise<T>): Promise<T>;
  /** Send the mail now; room is given back when it certainly did not leave. */
  send<T extends { kind: string }>(run: () => Promise<T>): Promise<T>;
  giveBack(): Promise<void>;
}

const NO_LIMIT: SendRoom = {
  heldSendId: undefined,
  hold: (run) => run(),
  send: (run) => run(),
  giveBack: async () => {},
};

async function takeSlot(slot: {
  id: string;
  userId: string;
  recipients: number;
  heldSendId: string | null;
}): Promise<RoomAnswer> {
  const { userId } = slot;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`free-send:${userId}`}))`;
    // Read after the lock: a send that waited here is later than the one before it.
    const now = new Date();
    const old = new Date(now.getTime() - KEEP_SLOTS_MS);
    await tx.freeSendSlot.deleteMany({ where: { userId, createdAt: { lt: old } } });
    const all = await tx.freeSendSlot.findMany({
      where: { userId },
      select: { id: true, recipients: true, heldSendId: true, createdAt: true },
    });
    // Another try of this very request is this mail, not one before it: whichever
    // comes second must learn how the first one ended, never that the day is full.
    const slots = all.filter((s) => !s.heldSendId || s.heldSendId !== slot.heldSendId);
    const heldIds = slots.flatMap((s) => (s.heldSendId ? [s.heldSendId] : []));
    const held =
      heldIds.length > 0
        ? await tx.heldSend.findMany({
            where: { userId, id: { in: heldIds } },
            select: { id: true, status: true, errorCode: true, completedAt: true },
          })
        : [];
    const answer = roomFor(slot.recipients, slots, new Map(held.map((h) => [h.id, h])), now);
    if (answer.fits) await tx.freeSendSlot.create({ data: { ...slot, createdAt: now } });
    return answer;
  });
}

function roomOf(userId: string, slotId: string, heldSendId: string | null): SendRoom {
  const giveBack = async () => {
    try {
      await prisma.freeSendSlot.deleteMany({ where: { id: slotId, userId } });
    } catch (err) {
      // It keeps counting until it is a day old: never more room than there is.
      captureDbFailure("[FREE-SEND] room not given back", err, {
        tags: { scope: "free-send.give-back" },
        extra: { userId },
      });
    }
  };
  const isHeld = async () => {
    const where = { id: heldSendId ?? "", userId };
    // Not readable: it may be held, so it counts.
    return prisma.heldSend.count({ where }).then(
      (rows) => rows > 0,
      () => true,
    );
  };
  return {
    heldSendId: heldSendId ?? undefined,
    giveBack,
    async hold(run) {
      try {
        return await run();
      } catch (err) {
        if (!(await isHeld())) await giveBack();
        throw err;
      }
    },
    async send(run) {
      try {
        const outcome = await run();
        if (NOT_SENT_KINDS.has(outcome.kind)) await giveBack();
        return outcome;
      } catch (err) {
        // The last check before the provider; any other throw may come after the mail left.
        if (err instanceof ActionReceiptMismatchError) await giveBack();
        throw err;
      }
    },
  };
}

export type TakenRoom =
  | { ok: true; room: SendRoom }
  | { ok: false; status: 429 | 503; body: FreeSendLimitError | { error: string; code: string } };

/**
 * Take room for one mail. `hold`: it gets a HeldSend row, under `heldSendId` or a
 * new id. A forward with a request id names its row's id also when it leaves at once.
 * For anyone but a Free sender this is a no-op with no database read.
 */
export async function takeSendRoom(
  request: FastifyRequest,
  input: { recipients: number; hold: boolean; heldSendId?: string | null },
): Promise<TakenRoom> {
  if (!isFreeSender(request)) return { ok: true, room: NO_LIMIT };
  const userId = getUserId(request);
  const id = randomUUID();
  const heldSendId = input.heldSendId ?? (input.hold ? randomUUID() : null);
  let answer: RoomAnswer;
  try {
    answer = await takeSlot({ id, userId, recipients: input.recipients, heldSendId });
  } catch (err) {
    captureDbFailure("[FREE-SEND] count not read", err, {
      tags: { scope: "free-send.count" },
      extra: { userId },
    });
    return {
      ok: false,
      status: 503,
      body: {
        error: "Your mail was not sent. Please try again in a moment.",
        code: "FREE_SEND_UNAVAILABLE",
      },
    };
  }
  if (answer.fits) return { ok: true, room: roomOf(userId, id, heldSendId) };
  const opensAt = answer.opensAt.toISOString();
  return {
    ok: false,
    status: 429,
    body: {
      error: `On the Free plan you can write to ${FREE_OWN_SEND_RECIPIENTS} people in 24 hours. Your mail was not sent. You can send it from ${opensAt.slice(0, 16).replace("T", " ")} UTC.`,
      code: "FREE_SEND_LIMIT",
      limit: FREE_OWN_SEND_RECIPIENTS,
      opensAt,
    },
  };
}

/** Answer a send that got no room. */
export function sendNoRoom(reply: FastifyReply, taken: Extract<TakenRoom, { ok: false }>) {
  return reply.code(taken.status).send(taken.body);
}

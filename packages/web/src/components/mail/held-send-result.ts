/**
 * What became of a held send once its countdown ended (MAIL_V3 undo send).
 * The countdown says only that the server starts sending; the provider can still
 * refuse the mail, or never say. This asks the server until the send has ended.
 */

import type { HeldSendStatusResponse } from "@klorn/contract";
import { isAnswerLost, isRestarting } from "../../lib/write-failure";
import { apiErrorStatus } from "./mail-v3-model";

/** "unknown": nobody can say it went out, so the user checks Sent. */
export type HeldSendResult = "sent" | "failed" | "unknown";

/**
 * Waits between asks. Most sends end within a second or two, but one with files
 * can wait behind others for its turn on the server (attachment-turn.ts), and
 * must not be called lost while it does: about 10 minutes in all.
 */
export const RESULT_WAITS_MS: readonly number[] = [
  ...[1000, 1000, 2000, 3000, 4000, 10_000],
  ...Array.from({ length: 29 }, () => 20_000),
];

export function heldSendPath(outboxId: string): string {
  return `/api/email/outbox/${encodeURIComponent(outboxId)}`;
}

/** How often the state is read while the server restarts, and for how long. */
const AWAY_READ_MS = 3_000;
const AWAY_GIVE_UP_MS = 3 * 60_000;

/**
 * Null when there is nothing to tell: it was cancelled, or the user signed out.
 * A restart gives a held mail its undo time once more: a time later than
 * `leftAt`, the one that just ran out, means it can be taken back again.
 */
export async function heldSendResult(
  read: () => Promise<Pick<HeldSendStatusResponse, "status" | "errorCode" | "sendAt">>,
  leftAt: string,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
  now: () => number = Date.now,
): Promise<HeldSendResult | { heldUntil: string } | null> {
  let away = false;
  let awayReads = AWAY_GIVE_UP_MS / AWAY_READ_MS;
  for (let i = 0; i < RESULT_WAITS_MS.length; ) {
    // Back after a restart the new time is short: read soon, not every 20 s.
    if (away && awayReads > 0) {
      awayReads -= 1;
      await wait(AWAY_READ_MS);
    } else {
      await wait(RESULT_WAITS_MS[i]);
      i += 1;
    }
    try {
      const { status, errorCode, sendAt } = await read();
      if (away) {
        away = false;
        i = 0;
      }
      if (status === "HELD" && sendAt) {
        const until = Date.parse(sendAt);
        if (until > Date.parse(leftAt) && until > now()) return { heldUntil: sendAt };
      }
      if (status === "SENT") return "sent";
      if (status === "CANCELLED") return null;
      if (status === "FAILED") return errorCode === "OUTCOME_UNKNOWN" ? "unknown" : "failed";
    } catch (err) {
      const code = apiErrorStatus(err);
      if (code === 401) return null;
      if (code === 404) return "unknown";
      // Offline or a server hiccup: ask again.
      away = undoMustWait(err);
    }
  }
  return "unknown";
}

/** The server is away or leaving: what it says of the mail comes later. */
export function undoMustWait(err: unknown): boolean {
  const status = apiErrorStatus(err);
  return isRestarting(err) || isAnswerLost(status) || status === 503;
}

/** "held": it still waits and could not be taken back; it leaves at `sendAt`. */
export type UndoResult = { kind: "cancelled" | HeldSendResult } | { kind: "held"; sendAt: string };

/**
 * Carries an Undo over a restart. A held mail waits its undo time once more
 * after the start, so once the server says HELD the Undo is sent again by
 * itself. CANCELLED means the first one arrived and only its answer was lost.
 * Null when there is nobody left to tell (signed out).
 */
export async function undoAfterRestart(io: {
  read: (
    signal: AbortSignal,
  ) => Promise<Pick<HeldSendStatusResponse, "status" | "errorCode" | "sendAt">>;
  cancel: () => Promise<unknown>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<UndoResult | null> {
  const { read, cancel, now = Date.now } = io;
  const wait = io.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const end = now() + AWAY_GIVE_UP_MS;
  while (now() < end) {
    await wait(AWAY_READ_MS);
    let state: Awaited<ReturnType<typeof read>>;
    try {
      // The front lets a read wait for the server: not given up before the end.
      state = await read(AbortSignal.timeout(Math.max(1, end - now())));
    } catch (err) {
      const code = apiErrorStatus(err);
      if (code === 401) return null;
      if (code === 404) return { kind: "unknown" };
      continue;
    }
    if (state.status === "SENT") return { kind: "sent" };
    if (state.status === "CANCELLED") return { kind: "cancelled" };
    if (state.status === "FAILED") {
      return { kind: state.errorCode === "OUTCOME_UNKNOWN" ? "unknown" : "failed" };
    }
    if (state.status !== "HELD") continue;
    try {
      await cancel();
      return { kind: "cancelled" };
    } catch (err) {
      // Still leaving, or it began to go this very moment: the next read tells.
      if (undoMustWait(err) || apiErrorStatus(err) === 409) continue;
      return state.sendAt ? { kind: "held", sendAt: state.sendAt } : { kind: "unknown" };
    }
  }
  return { kind: "unknown" };
}

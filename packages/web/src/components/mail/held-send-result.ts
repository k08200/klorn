/**
 * What became of a held send once its countdown ended (MAIL_V3 undo send).
 * The countdown says only that the server starts sending; the provider can still
 * refuse the mail, or never say. This asks the server until the send has ended.
 */

import type { HeldSendStatusResponse } from "@klorn/contract";
import { apiErrorStatus } from "./mail-v3-model";

/** "unknown": nobody can say it went out, so the user checks Sent. */
export type HeldSendResult = "sent" | "failed" | "unknown";

/** Waits between asks: most sends end within a second or two; 41 s in all. */
export const RESULT_WAITS_MS: readonly number[] = [1000, 1000, 2000, 3000, 4000, 10_000, 20_000];

export function heldSendPath(outboxId: string): string {
  return `/api/email/outbox/${encodeURIComponent(outboxId)}`;
}

/** Null when there is nothing to tell: it was cancelled, or the user signed out. */
export async function heldSendResult(
  read: () => Promise<Pick<HeldSendStatusResponse, "status" | "errorCode">>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<HeldSendResult | null> {
  for (const ms of RESULT_WAITS_MS) {
    await wait(ms);
    try {
      const { status, errorCode } = await read();
      if (status === "SENT") return "sent";
      if (status === "CANCELLED") return null;
      if (status === "FAILED") return errorCode === "OUTCOME_UNKNOWN" ? "unknown" : "failed";
    } catch (err) {
      const code = apiErrorStatus(err);
      if (code === 401) return null;
      if (code === 404) return "unknown";
      // Offline or a server hiccup: ask again.
    }
  }
  return "unknown";
}

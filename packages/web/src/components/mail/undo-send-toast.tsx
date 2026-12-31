"use client";

/**
 * Undo send (MAIL_V3, mail.md MD-6 / §7.4): after a held send the toast sits
 * bottom-centre for the hold (10 s by default) with "Sending in 8s · Undo".
 * Undo posts the HeldSend cancel (POST /api/email/outbox/:id/cancel); a 409
 * means the mail already left and the toast says so instead of pretending.
 * An Undo pressed while the server restarts is carried over it: the toast stays,
 * says so and asks again until the server can tell (undoAfterRestart). A request
 * that gets no answer at all says the same, and nothing is asked beside it.
 * A mail that a restart holds anew comes back with its new time and Undo.
 * When the hold ends the server's answer is read (held-send-result.ts) before
 * anything says "Sent": the provider can still refuse the mail.
 * A refused mail is back in its window; the copy kept for Home goes when it is
 * sent from there or closed (lib/unsent-mail.ts).
 * Mounted once by the Mail layout; it reads held-send-store. Drawn at the end
 * of <body>: inside the shell's <main> (z-10) the notification card (z-90)
 * covers it, and the hold runs out before the user can reach Undo. While the
 * docked compose card is open (`data-docked-compose`) the toast sits above the
 * card's bottom bar, not on its Attach button.
 *
 * Accessibility: role="status" announces the offer once (the countdown text
 * is not re-announced every second: only the leading sentence is live), the
 * Undo button is a real button and `z` is not needed to reach it (WCAG
 * 2.1.1); the timing is the user's own setting (5/10/20/30, WCAG 2.2.1).
 */

import type { HeldSendStatusResponse } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { wordsAreHere } from "../../lib/unsent-mail";
import { useSlow } from "../../lib/use-slow";
import { useToast } from "../toast";
import Button from "../ui/button";
import { OverlayPortal } from "../ui/overlay-portal";
import { heldSendPath, heldSendResult, undoAfterRestart, undoMustWait } from "./held-send-result";
import {
  clearHeldSend,
  currentHeldSend,
  type HeldSend,
  holdAgain,
  markOwed,
  subscribeHeldSend,
  updateHeldSend,
} from "./held-send-store";
import {
  apiErrorStatus,
  cancelHeldSendPath,
  cancelOutcome,
  undoSecondsLeft,
} from "./mail-v3-model";

const TICK_MS = 250;
/** An Undo without an answer for this long: the server is away, not refusing. */
const UNDO_SLOW_MS = 3_000;

function useHeldSend(): HeldSend | null {
  return useSyncExternalStore(subscribeHeldSend, currentHeldSend, () => null);
}

export function UndoSendToast() {
  const held = useHeldSend();
  const { t } = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const kept = useAuth().user?.failedSendKept === true;
  const [now, setNow] = useState(() => Date.now());
  const slow = useSlow(held?.undo === "asking", UNDO_SLOW_MS);

  // Home names it now, not at its next opening.
  const listAgain = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.email.unsent() });
  }, [queryClient]);

  // No answer is not a no: with the kept mail on, such a send may have left, and
  // Home keeps its words (packages/api/src/mail/unsent-mail.ts UNCONFIRMED).
  const readState = useCallback(
    async (outboxId: string, signal?: AbortSignal) => {
      const state = await apiFetch<HeldSendStatusResponse>(heldSendPath(outboxId), { signal });
      return kept && state.errorCode === "SEND_FAILED"
        ? { ...state, errorCode: "OUTCOME_UNKNOWN" }
        : state;
    },
    [kept],
  );

  // Refused: the words go back into their window, which now stands for the mail
  // that Home would name.
  const putBack = useCallback(
    (send: HeldSend) => {
      if (!send.restore) return;
      if (kept) wordsAreHere(send.outboxId);
      send.restore(kept ? send.outboxId : undefined);
    },
    [kept],
  );

  const tellResult = useCallback(
    async (send: HeldSend) => {
      let leftAt = send.sendAt;
      let result: Awaited<ReturnType<typeof heldSendResult>>;
      markOwed(send.outboxId, true);
      try {
        for (;;) {
          result = await heldSendResult(() => readState(send.outboxId), leftAt);
          if (result === null || typeof result === "string") break;
          // Undo is offered again; the countdown asks once more when it ends.
          if (holdAgain(send, result.heldUntil)) return;
          leftAt = result.heldUntil;
        }
      } finally {
        markOwed(send.outboxId, false);
      }
      if (result === "failed" || result === "unknown") listAgain();
      if (result === "sent") {
        send.sent?.();
        toast(t("mailV3.undoSend.sent"), "success");
      } else if (result === "unknown") toast(t("chat.action.sendUnknown"), "error");
      else if (result === "failed") {
        putBack(send);
        toast(t("mailV3.undoSend.notSent"), "error");
      }
    },
    [t, toast, putBack, readState, listAgain],
  );

  // A countdown while something is held; the toast leaves when the hold ends.
  useEffect(() => {
    if (!held) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (!held.undo && undoSecondsLeft(held.sendAt, tick) === 0) {
        window.clearInterval(timer);
        clearHeldSend(held.outboxId);
        void tellResult(held);
      }
    }, TICK_MS);
    return () => {
      window.clearInterval(timer);
      // A newer send took the toast: this one's result is still owed.
      const next = currentHeldSend();
      if (next && next.outboxId !== held.outboxId && !held.undo) {
        window.setTimeout(
          () => void tellResult(held),
          undoSecondsLeft(held.sendAt, Date.now()) * 1000,
        );
      }
    };
  }, [held, tellResult]);

  if (!held) return null;
  const seconds = undoSecondsLeft(held.sendAt, now);
  // Only the words change while the first request runs on: its answer decides.
  const waiting = held.undo === "waiting" || slow;

  const undoLater = async (send: HeldSend) => {
    updateHeldSend(send.outboxId, { undo: "waiting" });
    const result = await undoAfterRestart({
      read: (signal) => readState(send.outboxId, signal),
      cancel: () => apiFetch(cancelHeldSendPath(send.outboxId), { method: "POST", body: "{}" }),
    });
    if (result?.kind === "held") {
      toast(t("mailV3.undoSend.stillHeld"), "error");
      // The button is back, with the time the mail leaves now.
      const shown = updateHeldSend(send.outboxId, { sendAt: result.sendAt, undo: undefined });
      if (!shown) void tellResult(send);
      return;
    }
    clearHeldSend(send.outboxId);
    if (result?.kind === "failed" || result?.kind === "unknown") listAgain();
    if (result?.kind === "cancelled") {
      send.restore?.();
      toast(t("mailV3.undoSend.cancelled"), "success");
    } else if (result?.kind === "sent") {
      send.sent?.();
      toast(t("mailV3.undoSend.tooLate"), "info");
    } else if (result?.kind === "failed") {
      putBack(send);
      toast(t("mailV3.undoSend.notSent"), "error");
    } else if (result) toast(t("chat.action.sendUnknown"), "error");
  };

  const undo = async () => {
    if (held.undo) return;
    updateHeldSend(held.outboxId, { undo: "asking" });
    let status = 200;
    try {
      await apiFetch(cancelHeldSendPath(held.outboxId), { method: "POST", body: "{}" });
    } catch (err) {
      if (undoMustWait(err)) return undoLater(held);
      status = apiErrorStatus(err) ?? 0;
      if (cancelOutcome(status) === "failed") {
        captureClientError(err, { scope: "email.v3.undoSend", outboxId: held.outboxId });
      }
    }
    const outcome = cancelOutcome(status);
    clearHeldSend(held.outboxId);
    if (outcome === "cancelled") {
      held.restore?.();
      toast(t("mailV3.undoSend.cancelled"), "success");
    } else if (outcome === "too-late") {
      toast(t("mailV3.undoSend.tooLate"), "info");
    } else {
      toast(t("mailV3.undoSend.failed"), "error");
    }
    // Not stopped, so it goes out: its words must not be offered for a second send.
    if (outcome === "too-late" || outcome === "failed") void tellResult(held);
  };

  return (
    <OverlayPortal>
      <div
        data-testid="undo-send-toast"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(74px+env(safe-area-inset-bottom)+var(--notice-room,0px))] z-[110] flex justify-center px-4 rail:bottom-[calc(24px+var(--notice-room,0px))] rail:[body:has([data-docked-compose])_&]:bottom-[max(88px,calc(24px+var(--notice-room,0px)))]"
      >
        <div className="pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-control border border-hairline-control bg-surface-elevated py-1 pl-4 pr-1 shadow-menu forced-colors:border-[CanvasText]">
          <p
            className={`min-w-0 flex-1 text-role-body text-ink ${
              waiting ? "py-1.5 [word-break:keep-all]" : "truncate"
            }`}
          >
            <span role="status" className="font-medium">
              {t(waiting ? "mailV3.undoSend.waiting" : "mailV3.undoSend.title")}
            </span>
            {!waiting && (
              <span className="tabular-nums text-ink-3" aria-hidden="true">
                {" "}
                · {t("mailV3.undoSend.countdown", { seconds: String(seconds) })}
              </span>
            )}
            {!waiting && held.subject && <span className="text-ink-3"> · {held.subject}</span>}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void undo()}
            loading={held.undo !== undefined}
            disabled={seconds === 0}
            className="shrink-0"
          >
            {t("mailV3.undoSend.undo")}
          </Button>
        </div>
      </div>
    </OverlayPortal>
  );
}

export default UndoSendToast;

"use client";

/**
 * Undo send (MAIL_V3, mail.md MD-6 / §7.4): after a held send the toast sits
 * bottom-centre for the hold (10 s by default) with "Sending in 8s · Undo".
 * Undo posts the HeldSend cancel (POST /api/email/outbox/:id/cancel); a 409
 * means the mail already left and the toast says so instead of pretending.
 * When the hold ends the server's answer is read (held-send-result.ts) before
 * anything says "Sent": the provider can still refuse the mail.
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
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { captureClientError } from "../../lib/sentry";
import { useToast } from "../toast";
import Button from "../ui/button";
import { OverlayPortal } from "../ui/overlay-portal";
import { heldSendPath, heldSendResult } from "./held-send-result";
import {
  clearHeldSend,
  currentHeldSend,
  type HeldSend,
  subscribeHeldSend,
} from "./held-send-store";
import {
  apiErrorStatus,
  cancelHeldSendPath,
  cancelOutcome,
  undoSecondsLeft,
} from "./mail-v3-model";

const TICK_MS = 250;

function useHeldSend(): HeldSend | null {
  return useSyncExternalStore(subscribeHeldSend, currentHeldSend, () => null);
}

export function UndoSendToast() {
  const held = useHeldSend();
  const { t } = useT();
  const { toast } = useToast();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  const tellResult = useCallback(
    async (send: HeldSend) => {
      const result = await heldSendResult(() =>
        apiFetch<HeldSendStatusResponse>(heldSendPath(send.outboxId)),
      );
      if (result === "sent") {
        send.sent?.();
        toast(t("mailV3.undoSend.sent"), "success");
      } else if (result === "unknown") toast(t("chat.action.sendUnknown"), "error");
      else if (result === "failed") {
        send.restore?.();
        toast(t("mailV3.undoSend.notSent"), "error");
      }
    },
    [t, toast],
  );

  // A countdown while something is held; the toast leaves when the hold ends.
  useEffect(() => {
    if (!held) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (undoSecondsLeft(held.sendAt, tick) === 0) {
        window.clearInterval(timer);
        clearHeldSend(held.outboxId);
        void tellResult(held);
      }
    }, TICK_MS);
    return () => {
      window.clearInterval(timer);
      // A newer send took the toast: this one's result is still owed.
      const next = currentHeldSend();
      if (next && next.outboxId !== held.outboxId) {
        window.setTimeout(
          () => void tellResult(held),
          undoSecondsLeft(held.sendAt, Date.now()) * 1000,
        );
      }
    };
  }, [held, tellResult]);

  if (!held) return null;
  const seconds = undoSecondsLeft(held.sendAt, now);

  const undo = async () => {
    if (busy) return;
    setBusy(true);
    let status = 200;
    try {
      await apiFetch(cancelHeldSendPath(held.outboxId), { method: "POST", body: "{}" });
    } catch (err) {
      status = apiErrorStatus(err) ?? 0;
      if (cancelOutcome(status) === "failed") {
        captureClientError(err, { scope: "email.v3.undoSend", outboxId: held.outboxId });
      }
    }
    setBusy(false);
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
        className="pointer-events-none fixed inset-x-0 bottom-[calc(74px+env(safe-area-inset-bottom))] z-[110] flex justify-center px-4 rail:bottom-6 rail:[body:has([data-docked-compose])_&]:bottom-[88px]"
      >
        <div className="pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-control border border-hairline-control bg-surface-elevated py-1 pl-4 pr-1 shadow-menu forced-colors:border-[CanvasText]">
          <p className="min-w-0 flex-1 truncate text-role-body text-ink">
            <span role="status" className="font-medium">
              {t("mailV3.undoSend.title")}
            </span>
            <span className="tabular-nums text-ink-3" aria-hidden="true">
              {" "}
              · {t("mailV3.undoSend.countdown", { seconds: String(seconds) })}
            </span>
            {held.subject && <span className="text-ink-3"> · {held.subject}</span>}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void undo()}
            loading={busy}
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

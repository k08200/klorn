"use client";

/**
 * Moves a matter to another of the four states, with a way back. The list changes first; a
 * refusal puts it back and says so. The server keeps the move (POST /api/email/:id/state)
 * and learns from it; a mail's account follows from its id. Nothing in the mailbox changes.
 */

import type { EmailListItem, MailState, MailStateMoveResponse } from "@klorn/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { serverErrorMessage } from "../../../lib/server-error";

const NOTICE_MS = 8_000;

export interface StateMoveNotice {
  state: MailState;
  /** What was moved: the subject of one, null for several. */
  subject: string | null;
  count: number;
  /** It stands there already: the answer to "where does this mail belong?". */
  kept: boolean;
}

type Moved = { id: string; undoToken: string | null };

export interface StateMoveOptions {
  /** Takes the moved mails off the list now; gives back how to restore them. */
  apply: (ids: ReadonlySet<string>, state: MailState) => () => void;
  onError: (message: string) => void;
  onSettled: () => void;
}

export function useStateMove({ apply, onError, onSettled }: StateMoveOptions) {
  const { t } = useT();
  const [notice, setNotice] = useState<StateMoveNotice | null>(null);
  const [busy, setBusy] = useState(false);
  /** The pointer or the keyboard is on the notice: it stays. */
  const [held, setHeld] = useState(false);
  const sent = useRef<Promise<Moved[]> | null>(null);

  useEffect(() => {
    if (!notice || held || busy) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice, held, busy]);

  const move = useCallback(
    (emails: readonly Pick<EmailListItem, "id" | "subject">[], state: MailState, kept = false) => {
      if (emails.length === 0) return;
      const restore = apply(new Set(emails.map((email) => email.id)), state);
      setHeld(false);
      setNotice({
        state,
        subject: emails.length === 1 ? emails[0].subject || null : null,
        count: emails.length,
        kept,
      });
      const run = async (): Promise<Moved[]> => {
        const moved: Moved[] = [];
        for (const { id } of emails) {
          const answer = await apiFetch<MailStateMoveResponse>(
            `/api/email/${encodeURIComponent(id)}/state`,
            { method: "POST", body: JSON.stringify({ state }) },
          );
          moved.push({ id, undoToken: answer.undoToken });
        }
        return moved;
      };
      sent.current = run().catch((err): Moved[] => {
        captureClientError(err, { scope: "email.state.move", state });
        restore();
        setNotice(null);
        onError(serverErrorMessage(err, t("state.move.failed")));
        return [];
      });
      void sent.current.then(onSettled);
    },
    [apply, onError, onSettled, t],
  );

  /** "Not this time": what the user's earlier moves did to this mail, taken back for good. */
  const notThis = useCallback(
    async (id: string) => {
      if (busy) return;
      setBusy(true);
      try {
        await apiFetch(`/api/email/${encodeURIComponent(id)}/state/not-this`, { method: "POST" });
      } catch (err) {
        captureClientError(err, { scope: "email.state.notThis" });
        onError(serverErrorMessage(err, t("state.move.failed")));
      } finally {
        setBusy(false);
        onSettled();
      }
    },
    [busy, onError, onSettled, t],
  );

  const undo = useCallback(async () => {
    if (!sent.current || busy) return;
    setBusy(true);
    try {
      for (const { id, undoToken } of await sent.current) {
        if (!undoToken) continue;
        await apiFetch(`/api/email/${encodeURIComponent(id)}/state/undo`, {
          method: "POST",
          body: JSON.stringify({ undoToken }),
        });
      }
    } catch (err) {
      captureClientError(err, { scope: "email.state.undo" });
      onError(serverErrorMessage(err, t("state.undo.failed")));
    } finally {
      sent.current = null;
      setBusy(false);
      setNotice(null);
      onSettled();
    }
  }, [busy, onError, onSettled, t]);

  return { notice, busy, move, notThis, undo, hold: setHeld, dismiss: () => setNotice(null) };
}

export type StateMove = ReturnType<typeof useStateMove>;

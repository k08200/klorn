"use client";

/**
 * Mail clean-up actions on the Mail v2 list (docs/design/mail-cleanup-actions.md,
 * PR3), on the PR2 action service. Only used while `user.mailCleanup` is on;
 * with it off the list keeps use-mail-actions.ts exactly as it was.
 *
 * Like the list's other actions, the rows change first (they leave, or a Not
 * spam row loses its Spam label) and a refusal puts back what did not move and
 * says why — never a silent revert. Each action is one or more ledger batches
 * (≤100 ids per call); the undo notice undoes every batch it made. A batch the
 * server runs in the background (a confirmed plan of more than 100 mails, 202)
 * is read back every few seconds: the notice shows its progress and the list
 * refreshes once it is done. Restoring one that size runs the same way.
 */

import type { EmailListItem } from "@klorn/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm } from "../../../components/confirm-dialog";
import { useToast } from "../../../components/toast";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { UNDO_NOTICE_SECONDS } from "../use-lane-move";
import {
  ACTIONS_PATH,
  type ActionEntry,
  type ActionFailure,
  type ActionResult,
  actionRequests,
  BATCH_POLL_LIMIT_MS,
  BATCH_POLL_MS,
  batchPhase,
  batchProgress,
  type CleanupBatch,
  type Envelope,
  errorCodeOf,
  errorKey,
  failureKey,
  leavesList,
  type MailAction,
  mergeResults,
  needsConfirm,
  type UndoAnswer,
  undoPath,
} from "./mail-cleanup-model";
import type { MailList } from "./use-mail-list";

/** What the notice names: the action, or Keep in spam (a spam action on spam-folder mail). */
export type CleanupKind = MailAction | "keep_spam";

export interface CleanupNotice {
  kind: CleanupKind;
  /** Mails moved (so far, while running). */
  count: number;
  /** A subject for one mail, a sender for a clean-up; null when neither fits. */
  detail: string | null;
  batchIds: readonly string[];
  /** running: a background batch; undoing: its restore in the background. */
  phase: "done" | "running" | "undoing";
  progress: { done: number; total: number } | null;
}

export interface UndoOutcome {
  restored: number;
  /** Mails not restored (a provider refusal or a failed call). */
  failed: number;
  /** IMAP mails that come back under a new id with the next sync. */
  late: number;
  /** A restore the server runs in the background (202). */
  running: string | null;
  error: unknown;
}

type CleanupBusy = "act" | "undo" | null;

const CONFIRM_KEYS = {
  trash: {
    title: "mailClean.confirm.trash.title",
    body: "mailClean.confirm.trash.body",
    action: "mailClean.confirm.trash.action",
  },
  spam: {
    title: "mailClean.confirm.spam.title",
    body: "mailClean.confirm.spam.body",
    action: "mailClean.confirm.spam.action",
  },
} as const;

const kindOf = (entry: ActionEntry): CleanupKind =>
  entry.id === "keep_spam" ? "keep_spam" : entry.action;

/** Undo several batches one by one; a failed call counts its batch as not restored. */
export async function undoBatches(batchIds: readonly string[]): Promise<UndoOutcome> {
  const outcome: UndoOutcome = { restored: 0, failed: 0, late: 0, running: null, error: null };
  for (const batchId of batchIds) {
    try {
      const res = await apiFetch<Envelope<UndoAnswer>>(undoPath(batchId), { method: "POST" });
      const data = res.data;
      if (data && "status" in data) outcome.running = data.batchId;
      else if (data) {
        outcome.restored += data.restored;
        outcome.failed += data.failed.length;
        outcome.late += data.late;
      }
    } catch (err) {
      outcome.error = err;
      outcome.failed += 1;
    }
  }
  return outcome;
}

/** A batch row of GET /api/email/actions, or null when it is not (or no longer) listed. */
async function readBatch(batchId: string): Promise<CleanupBatch | null> {
  const res = await apiFetch<Envelope<{ batches: CleanupBatch[] }>>(ACTIONS_PATH);
  return res.data?.batches.find((batch) => batch.id === batchId) ?? null;
}

interface CleanupOptions {
  list: MailList;
  /** The list's own error line. */
  setError: (message: string | null) => void;
}

export function useMailCleanup({ list, setError }: CleanupOptions) {
  const { t } = useT();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  // Two notices: `done` (with its undo) and `watch` (a background batch or its
  // restore). A new action replaces only `done`, so a running clean-up keeps
  // being read back and still refreshes the list when it ends.
  const [done, setDone] = useState<CleanupNotice | null>(null);
  const [watch, setWatch] = useState<CleanupNotice | null>(null);
  const [busy, setBusy] = useState<CleanupBusy>(null);
  // Set before the first await: two clicks (or a key repeat) in one tick never both send.
  const inFlight = useRef(false);
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const doneRef = useRef(done);
  doneRef.current = done;
  const { patchRows, restoreRows, refresh } = list;

  // A finished notice leaves on its own, like the archive notice does.
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(null), UNDO_NOTICE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [done]);

  const settle = useCallback(
    (batch: CleanupBatch, phase: "running" | "undoing") => {
      if (batchPhase(batch.status) === phase) {
        const progress = batchProgress(batch);
        setWatch((prev) => (prev ? { ...prev, count: batch.succeeded, progress } : prev));
        return false;
      }
      const watched = watchRef.current;
      setWatch(null);
      void refresh();
      if (phase === "running") {
        // A newer action's undo stays on screen; this one is in Recently cleaned.
        if (watched && batch.succeeded > 0 && !doneRef.current) {
          setDone({ ...watched, phase: "done", count: batch.succeeded, progress: null });
        }
        if (batch.failed > 0) {
          setError(t("mailClean.failed.countNeutral", { count: String(batch.failed) }));
        }
        return true;
      }
      if (batch.status === "UNDONE") toast(t("mailV2.undo.restored"), "success");
      else setError(t("mailClean.undo.partial"));
      return true;
    },
    [refresh, setError, t, toast],
  );

  // A background batch (or its restore): read it back until it settles.
  const watchId = watch?.batchIds[0] ?? null;
  const watchPhase = watch?.phase === "undoing" ? "undoing" : "running";
  useEffect(() => {
    if (!watchId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const tick = async () => {
      try {
        const batch = await readBatch(watchId);
        if (stopped) return;
        if (batch && settle(batch, watchPhase)) return;
      } catch (err) {
        captureClientError(err, { scope: "email.v2.cleanup.watch" });
      }
      if (stopped) return;
      if (Date.now() - started >= BATCH_POLL_LIMIT_MS) {
        setWatch(null);
        setError(t("mailClean.stillRunning"));
        return;
      }
      timer = setTimeout(() => void tick(), BATCH_POLL_MS);
    };
    timer = setTimeout(() => void tick(), BATCH_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [watchId, watchPhase, settle, setError, t]);

  /** Decision 7: more than 20 to delete or report ask first; one never does. */
  const confirmBulk = (kind: CleanupKind, count: number) => {
    const keys = kind === "trash" ? CONFIRM_KEYS.trash : CONFIRM_KEYS.spam;
    return confirm({
      title: t(keys.title, { count: String(count) }),
      message: t(keys.body),
      confirmLabel: t(keys.action),
      danger: true,
    });
  };

  /** Rows on screen after the action: gone, or (not spam) out of Spam. */
  const optimistic = (action: MailAction, ids: ReadonlySet<string>) =>
    patchRows((rows) =>
      leavesList(action)
        ? rows.filter((row) => !ids.has(row.id))
        : rows.map((row) =>
            ids.has(row.id)
              ? {
                  ...row,
                  labels: [...row.labels.filter((label) => label !== "SPAM"), "INBOX"],
                }
              : row,
          ),
    );

  /** Send every call; a call that throws stops the rest, and its ids and the rest's failed. */
  const send = async (action: MailAction, ids: readonly string[]) => {
    const requests = actionRequests(action, ids);
    const results: ActionResult[] = [];
    for (const [index, request] of requests.entries()) {
      try {
        const res = await apiFetch<Envelope<ActionResult>>(request.path, {
          method: "POST",
          body: JSON.stringify(request.body),
        });
        if (res.data) results.push(res.data);
      } catch (err) {
        const unanswered: ActionFailure[] = requests
          .slice(index)
          .flatMap((rest) => rest.body.ids.map((id) => ({ id, code: "REQUEST_FAILED" })));
        return { merged: mergeResults(results), unanswered, error: err };
      }
    }
    return { merged: mergeResults(results), unanswered: [] as ActionFailure[], error: null };
  };

  /** Send, then put back what did not move and say why. */
  const apply = async (kind: CleanupKind, action: MailAction, emails: readonly EmailListItem[]) => {
    const ids = new Set(emails.map((email) => email.id));
    const snapshot = optimistic(action, ids);
    const { merged, unanswered, error } = await send(action, [...ids]);
    const failures = [...merged.failed, ...unanswered];
    if (error) captureClientError(error, { scope: "email.v2.cleanup", action, count: ids.size });
    if (merged.succeeded === 0 && !merged.running) {
      restoreRows(snapshot);
      if (!error) {
        captureClientError(new Error("mail action refused"), {
          scope: "email.v2.cleanup",
          action,
          count: ids.size,
        });
      }
      setError(
        error
          ? t(errorKey(errorCodeOf(error)))
          : `${t("mailClean.failed.none")} ${t(failureKey(failures))}`,
      );
      return;
    }
    if (failures.length > 0) {
      const failedIds = new Set(failures.map((failure) => failure.id));
      restoreRows(snapshot);
      optimistic(action, new Set([...ids].filter((id) => !failedIds.has(id))));
      setError(
        `${t("mailClean.failed.count", { count: String(failedIds.size) })} ${t(failureKey(failures))}`,
      );
    }
    const notice: CleanupNotice = {
      kind,
      count: merged.succeeded,
      detail: emails.length === 1 ? emails[0].subject || t("mailV2.noSubject") : null,
      batchIds: merged.running ? [merged.running] : merged.batchIds,
      phase: merged.running ? "running" : "done",
      progress: merged.running ? { done: 0, total: merged.requested } : null,
    };
    if (merged.running) setWatch(notice);
    else setDone(notice);
  };

  const act = async (kind: CleanupKind, emails: readonly EmailListItem[]) => {
    if (busy || inFlight.current || emails.length === 0) return;
    inFlight.current = true;
    try {
      const action: MailAction = kind === "keep_spam" ? "spam" : kind;
      if (needsConfirm(action, emails.length) && !(await confirmBulk(kind, emails.length))) return;
      setBusy("act");
      setError(null);
      setDone(null);
      await apply(kind, action, emails);
    } finally {
      inFlight.current = false;
      setBusy(null);
      void refresh();
    }
  };

  /** A row's (or the selection's) service entry; sheet entries open their sheet instead. */
  const runEntry = (entry: ActionEntry, emails: readonly EmailListItem[]) =>
    act(kindOf(entry), emails);

  /** A confirmed plan's answer (cleanup-sheet.tsx): the same notices as a row action. */
  const track = (kind: CleanupKind, result: ActionResult, detail: string | null) => {
    setError(null);
    if (result.status === "RUNNING" && result.batchId) {
      setWatch({
        kind,
        count: 0,
        detail,
        batchIds: [result.batchId],
        phase: "running",
        progress: { done: 0, total: result.requested },
      });
      return;
    }
    void refresh();
    if (result.failed.length > 0) {
      setError(
        `${t("mailClean.failed.countNeutral", { count: String(result.failed.length) })} ${t(failureKey(result.failed))}`,
      );
    }
    if (!result.batchId || result.succeeded === 0) return;
    setDone({
      kind,
      count: result.succeeded,
      detail,
      batchIds: [result.batchId],
      phase: "done",
      progress: null,
    });
  };

  const undo = async () => {
    if (!done || busy || inFlight.current) return;
    inFlight.current = true;
    setBusy("undo");
    setError(null);
    try {
      const outcome = await undoBatches(done.batchIds);
      setDone(null);
      if (outcome.running) {
        setWatch({ ...done, batchIds: [outcome.running], phase: "undoing", progress: null });
        return;
      }
      if (outcome.error) {
        captureClientError(outcome.error, { scope: "email.v2.cleanup.undo" });
        setError(t(errorKey(errorCodeOf(outcome.error))));
      } else if (outcome.failed > 0) {
        setError(t("mailClean.undo.partial"));
      } else {
        toast(t(outcome.late > 0 ? "mailClean.undo.late" : "mailV2.undo.restored"), "success");
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
      void refresh();
    }
  };

  return {
    /** What the notice shows: the finished action (undoable) first, else a running one. */
    notice: done ?? watch,
    busy,
    act,
    runEntry,
    track,
    undo,
    dismiss: () => setDone(null),
  };
}

export type MailCleanup = ReturnType<typeof useMailCleanup>;

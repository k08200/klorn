"use client";

/**
 * "Recently cleaned" (docs/design/mail-cleanup-actions.md, PR3; MAIL_CLEANUP):
 * the last clean-ups from GET /api/email/actions — what was done, to how many
 * mails, when, and how it went — with Restore per batch while its 30-day undo
 * window is open (POST /api/email/actions/:batchId/undo). A restore that left
 * mails behind offers "Retry restore". A batch running or restoring in the
 * background is read back every few seconds while the sheet is open.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import { Sheet } from "../../../components/ui/sheet";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import {
  ACTIONS_PATH,
  BATCH_POLL_MS,
  batchPhase,
  batchProgress,
  type CleanupBatch,
  type Envelope,
  errorCodeOf,
  errorKey,
  type MailAction,
  restoreChoice,
} from "./mail-cleanup-model";
import { formatRowTime } from "./model";
import { undoBatches } from "./use-mail-cleanup";

const ACTION_KEYS: Record<MailAction, string> = {
  trash: "mailClean.recent.trash",
  archive: "mailClean.recent.archive",
  spam: "mailClean.recent.spam",
  not_spam: "mailClean.recent.notSpam",
};

const STATUS_KEYS: Record<string, string> = {
  PARTIAL: "mailClean.recent.status.partial",
  FAILED: "mailClean.recent.status.failed",
  UNDONE: "mailClean.recent.status.restored",
  UNDOING: "mailClean.recent.status.restoring",
  ABANDONED: "mailClean.recent.status.stopped",
};

interface RecentlyCleanedProps {
  open: boolean;
  onClose: () => void;
  /** A restore changed the mail, or a background batch finished: the list refreshes. */
  onRestored: () => void;
}

/** Ids of batches running or restoring in the background. */
function movingIds(batches: readonly CleanupBatch[]): Set<string> {
  return new Set(
    batches.filter((batch) => batchPhase(batch.status) !== "settled").map((batch) => batch.id),
  );
}

/**
 * The list, read again while something runs in the background. `onSettled`
 * fires when a batch that was running or restoring has finished, so the mail
 * list can refresh.
 */
function useBatches(open: boolean, onSettled: () => void) {
  const [batches, setBatches] = useState<CleanupBatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const moving = useRef<Set<string>>(new Set());
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;
  const load = useCallback(async () => {
    try {
      const res = await apiFetch<Envelope<{ batches: CleanupBatch[] }>>(ACTIONS_PATH);
      const next = res.data?.batches ?? [];
      const nowMoving = movingIds(next);
      if ([...moving.current].some((id) => !nowMoving.has(id))) settledRef.current();
      moving.current = nowMoving;
      setBatches(next);
      setFailed(false);
    } catch (err) {
      captureClientError(err, { scope: "email.v2.cleanup.recent" });
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    setBatches(null);
    setFailed(false);
    moving.current = new Set();
    void load();
  }, [open, load]);
  // Read back while something runs in the background, only while the sheet is open.
  const anyMoving = batches?.some((batch) => batchPhase(batch.status) !== "settled") === true;
  useEffect(() => {
    if (!open || !anyMoving) return;
    const timer = setInterval(() => void load(), BATCH_POLL_MS);
    return () => clearInterval(timer);
  }, [open, anyMoving, load]);
  return { batches, failed, load };
}

function statusText(
  batch: CleanupBatch,
  t: ReturnType<typeof useT>["t"],
  number: Intl.NumberFormat,
) {
  if (batch.status === "RUNNING") {
    const progress = batchProgress(batch);
    return t("mailClean.running", {
      done: number.format(progress.done),
      total: number.format(progress.total),
    });
  }
  if (batch.status === "PARTIAL" && batch.undoFailed > 0) {
    return t("mailClean.recent.status.restorePartial", { count: number.format(batch.undoFailed) });
  }
  const key = STATUS_KEYS[batch.status];
  return key ? t(key, { count: number.format(batch.failed) }) : null;
}

export function RecentlyCleaned({ open, onClose, onRestored }: RecentlyCleanedProps) {
  const { t, locale } = useT();
  const { toast } = useToast();
  const timeZone = useDisplayTimeZone();
  const { batches, failed, load } = useBatches(open, onRestored);
  const [restoring, setRestoring] = useState<string | null>(null);
  // Set before the first await: a double tap never sends two restores.
  const inFlight = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const number = new Intl.NumberFormat(locale);
  const now = new Date();

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const restore = async (batchId: string) => {
    if (restoring || inFlight.current) return;
    inFlight.current = true;
    setRestoring(batchId);
    setError(null);
    try {
      const outcome = await undoBatches([batchId]);
      if (outcome.error) {
        captureClientError(outcome.error, { scope: "email.v2.cleanup.restore" });
        setError(t(errorKey(errorCodeOf(outcome.error))));
      } else if (outcome.running) {
        toast(t("mailClean.restoring"), "info");
      } else if (outcome.failed > 0) {
        setError(t("mailClean.undo.partial"));
      } else {
        toast(t(outcome.late > 0 ? "mailClean.undo.late" : "mailV2.undo.restored"), "success");
      }
      onRestored();
      await load();
    } finally {
      inFlight.current = false;
      setRestoring(null);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("mailClean.recent.title")}
      description={t("mailClean.recent.body")}
      closeLabel={t("mailV2.dismiss")}
      handle
    >
      <div className="flex flex-col gap-3">
        {error && (
          <p
            role="alert"
            className="rounded-control border border-state-danger-line bg-state-danger-bg px-3 py-2 text-role-body text-state-danger-ink"
          >
            {error}
          </p>
        )}
        {failed && (
          <div role="alert" className="flex items-center gap-2 text-role-body text-ink-mid">
            <p className="min-w-0 flex-1">{t("mailClean.recent.loadFailed")}</p>
            <Button variant="ghost" size="sm" onClick={() => void load()}>
              {t("mailV2.retry")}
            </Button>
          </div>
        )}
        {!failed && batches === null && (
          <p role="status" className="text-role-body text-ink-muted">
            {t("common.loading")}
          </p>
        )}
        {batches?.length === 0 && (
          <p className="text-role-body text-ink-muted">{t("mailClean.recent.empty")}</p>
        )}
        {batches && batches.length > 0 && (
          <ul className="flex flex-col divide-y divide-line-soft">
            {batches.map((batch) => {
              const choice = restoreChoice(batch, now.getTime());
              const status = statusText(batch, t, number);
              const label = t(ACTION_KEYS[batch.action] ?? ACTION_KEYS.archive, {
                count: number.format(batch.succeeded),
              });
              return (
                <li key={batch.id} className="flex items-center gap-3 py-2">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-role-body text-ink">{label}</span>
                    <span className="text-role-caption text-ink-muted">
                      <time dateTime={batch.createdAt}>
                        {formatRowTime(batch.createdAt, now, locale, timeZone)}
                      </time>
                      {status && <> · {status}</>}
                    </span>
                  </div>
                  {choice && (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={restoring === batch.id}
                      disabled={restoring !== null && restoring !== batch.id}
                      aria-label={`${t(choice === "retry" ? "mailClean.recent.retry" : "mailClean.recent.restore")}: ${label}`}
                      onClick={() => void restore(batch.id)}
                      className="shrink-0 max-rail:min-h-11"
                    >
                      {t(
                        choice === "retry" ? "mailClean.recent.retry" : "mailClean.recent.restore",
                      )}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

export default RecentlyCleaned;

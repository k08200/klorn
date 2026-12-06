"use client";

/**
 * What sits around the Mail v2 list: the bar for a keyboard selection, and the
 * single undo notice — a lane move, an archive, a clean-up (MAIL_CLEANUP, PR3),
 * or an action handed back by the reader, in that order of precedence.
 */

import Button from "../../../components/ui/button";
import { useT } from "../../../lib/i18n";
import { DONE_KEYS } from "./mail-cleanup-model";
import { UndoBar } from "./undo-bar";
import type { MailActions } from "./use-mail-actions";
import type { MailCleanup } from "./use-mail-cleanup";

/** MAIL_CLEANUP (PR3): the selection's clean-up actions; absent while the flag is off. */
export interface SelectionCleanup {
  onDelete: () => void;
  /** Report spam; null while the spam flag is off. */
  onSpam: (() => void) | null;
  /** The one sender every picked row shares; null when they differ. */
  sender: string | null;
  /** Every mail from that sender, found by the server (a plan), not only the loaded rows. */
  onSender: () => void;
}

interface SelectionBarProps {
  count: number;
  /** Demo rows cannot be changed. */
  readOnly: boolean;
  onMarkRead: () => void;
  onArchive: () => void;
  onClear: () => void;
  cleanup?: SelectionCleanup | null;
}

export function SelectionBar({
  count,
  readOnly,
  onMarkRead,
  onArchive,
  onClear,
  cleanup,
}: SelectionBarProps) {
  const { t } = useT();
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-panel py-1 pl-3 pr-1">
      <p className="mr-auto text-role-label tabular-nums text-ink">
        {t("mailV2.bulk.selected", { count: String(count) })}
      </p>
      <Button variant="ghost" size="sm" disabled={readOnly} onClick={onMarkRead}>
        {t("mailV2.row.markRead")}
      </Button>
      <Button variant="ghost" size="sm" disabled={readOnly} onClick={onArchive}>
        {t("mailV2.row.archive")}
      </Button>
      {cleanup?.sender && (
        <Button
          variant="ghost"
          size="sm"
          disabled={readOnly}
          title={cleanup.sender}
          onClick={cleanup.onSender}
          className="max-w-full"
        >
          <span className="max-w-56 truncate">
            {t("mailClean.bulk.allFrom", { sender: cleanup.sender })}
          </span>
        </Button>
      )}
      {cleanup?.onSpam && (
        <Button variant="ghost" size="sm" disabled={readOnly} onClick={cleanup.onSpam}>
          {t("mailClean.entry.reportSpam")}
        </Button>
      )}
      {cleanup && (
        <Button variant="ghost" size="sm" disabled={readOnly} onClick={cleanup.onDelete}>
          <span className="text-state-danger-ink">{t("mailClean.entry.trash")}</span>
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={onClear}>
        {t("mailV2.bulk.clear")}
      </Button>
    </div>
  );
}

export interface ReaderNotice {
  action: "archive" | "delete";
  /** A clean-up batch handed over (MAIL_CLEANUP): its own title. */
  title?: string;
  subject: string | null;
  busy: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}

interface MailNoticesProps {
  actions: MailActions;
  undoLabel: string;
  reader: ReaderNotice | null;
  /** MAIL_CLEANUP (PR3); absent while the flag is off. */
  cleanup?: MailCleanup | null;
}

function CleanupNotice({ cleanup, undoLabel }: { cleanup: MailCleanup; undoLabel: string }) {
  const { t, locale } = useT();
  const { notice } = cleanup;
  if (!notice) return null;
  const number = new Intl.NumberFormat(locale);
  if (notice.phase === "running") {
    const progress = notice.progress ?? { done: 0, total: 0 };
    return (
      <UndoBar
        busy
        title={t("mailClean.running", {
          done: number.format(progress.done),
          total: number.format(progress.total),
        })}
        detail={notice.detail ?? undefined}
      />
    );
  }
  if (notice.phase === "undoing") {
    return <UndoBar busy title={t("mailClean.restoring")} detail={notice.detail ?? undefined} />;
  }
  const keys = DONE_KEYS[notice.kind];
  return (
    <UndoBar
      title={
        notice.count === 1 ? t(keys.one) : t(keys.many, { count: number.format(notice.count) })
      }
      detail={notice.detail ?? undefined}
      undoLabel={undoLabel}
      busy={cleanup.busy === "undo"}
      onUndo={() => void cleanup.undo()}
      onDismiss={cleanup.dismiss}
    />
  );
}

export function MailNotices({ actions, undoLabel, reader, cleanup }: MailNoticesProps) {
  const { t } = useT();
  const { laneMove, archived } = actions;
  if (laneMove.notice) {
    return (
      <UndoBar
        title={t("undo.lane.moved", { lane: laneMove.notice.tier })}
        detail={laneMove.notice.subject ?? undefined}
        undoLabel={undoLabel}
        busy={laneMove.busy}
        onUndo={() => void laneMove.undo()}
        onDismiss={laneMove.dismiss}
      />
    );
  }
  if (archived) {
    const count = archived.emails.length;
    return (
      <UndoBar
        title={
          count === 1
            ? t("mailV2.archive.done")
            : t("mailV2.archive.doneMany", { count: String(count) })
        }
        detail={archived.emails[0]?.subject}
        undoLabel={undoLabel}
        busy={actions.busy === "undo"}
        onUndo={() => void actions.undoArchive()}
        onDismiss={actions.dismissArchived}
      />
    );
  }
  if (cleanup?.notice) return <CleanupNotice cleanup={cleanup} undoLabel={undoLabel} />;
  if (reader) {
    return (
      <UndoBar
        title={
          reader.title ??
          t(reader.action === "archive" ? "mailV2.archive.done" : "mailV2.delete.done")
        }
        detail={reader.subject ?? undefined}
        undoLabel={undoLabel}
        busy={reader.busy}
        onUndo={reader.onUndo}
        onDismiss={reader.onDismiss}
      />
    );
  }
  return null;
}

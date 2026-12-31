"use client";

/**
 * Review an approval from Today (shell-ia.md §4.2; SHELL_V3). A Needs you row
 * for a proposal never approves on its own: its one action is Review, which
 * opens this sheet with the same card the Approvals page shows — the action,
 * its target, why, and exactly what will go out. Approve and Reject inside run
 * the existing approvals flow unchanged (use-approvals.ts: the same endpoints,
 * so approving a send still goes through the ActionReceipt floor on the
 * server, and a rejection is held behind an Undo notice before it is sent).
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ProFeatureNotice } from "../../components/pro-feature-notice";
import { Sheet } from "../../components/ui/sheet";
import { useT } from "../../lib/i18n";
import { useDisplayTimeZone } from "../../lib/use-time-zone";
import { ApprovalCard } from "../assistant/approvals/approval-card";
import { type ApprovalModel, approvalModel } from "../assistant/approvals/model";
import { RejectSheet } from "../assistant/approvals/reject-sheet";
import { useApprovals } from "../assistant/approvals/use-approvals";
import { UndoBar } from "../email/_v2/undo-bar";
import { BlockError, BlockLink, LinesSkeleton } from "./block";
import { ALL_APPROVALS_HREF } from "./needs-you-model";
import { useInvalidateNeedsYou } from "./use-needs-you";

interface NeedsYouReviewProps {
  /** The PendingAction id under review, or null when the sheet is closed. */
  actionId: string | null;
  onClose: () => void;
  /** An approval was approved here: its row leaves before the list is re-read. */
  onApproved: (id: string) => void;
  /** The rejection held behind Undo (its row is hidden meanwhile), or null. */
  onHeldChange: (id: string | null) => void;
}

export function NeedsYouReview(props: NeedsYouReviewProps) {
  const { actionId, onClose, onApproved, onHeldChange } = props;
  const { t } = useT();
  const timeZone = useDisplayTimeZone();
  const approvals = useApprovals();
  const invalidateNeedsYou = useInvalidateNeedsYou();
  const [expanded, setExpanded] = useState(false);
  const [rejecting, setRejecting] = useState<ApprovalModel | null>(null);
  const models = useMemo(() => approvals.actions.map(approvalModel), [approvals.actions]);
  const model = actionId ? (models.find((m) => m.id === actionId) ?? null) : null;
  const open = actionId !== null && rejecting === null;

  // A fresh card starts clamped.
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    if (actionId !== lastId.current) setExpanded(false);
    lastId.current = actionId;
  }, [actionId]);

  // The held rejection leaves the list once it is sent: re-read Needs you then.
  const heldId = approvals.held?.id ?? null;
  const previousHeld = useRef<string | null>(null);
  useEffect(() => {
    if (previousHeld.current && previousHeld.current !== heldId) void invalidateNeedsYou();
    previousHeld.current = heldId;
    onHeldChange(heldId);
  }, [heldId, invalidateNeedsYou, onHeldChange]);

  const approve = async (target: ApprovalModel) => {
    if (await approvals.approve(target.id, target.sendsMail)) {
      onApproved(target.id);
      onClose();
      void invalidateNeedsYou();
    }
  };

  const labelOf = (target: ApprovalModel) => target.subject ?? t(target.titleKey);

  return (
    <>
      <Sheet
        open={open}
        onClose={onClose}
        title={t("today.needsYou.review.title")}
        description={t("today.needsYou.review.body")}
      >
        <div className="flex flex-col gap-3">
          {approvals.proGated && <ProFeatureNotice />}
          {approvals.loading && <LinesSkeleton lines={4} label={t("today.approvals.loading")} />}
          {approvals.failed && (
            <BlockError message={t("today.approvals.error")} onRetry={approvals.retry} />
          )}
          {!approvals.loading && !approvals.failed && model && (
            <ApprovalCard
              model={model}
              selected={false}
              expanded={expanded}
              onToggleExpanded={() => setExpanded((value) => !value)}
              approving={approvals.approving === model.id}
              disabled={approvals.approving !== null}
              onApprove={() => void approve(model)}
              onReject={() => setRejecting(model)}
              onSaveEdit={(patch) => approvals.saveEdit(model.id, patch)}
              timeZone={timeZone}
            />
          )}
          {!approvals.loading && !approvals.failed && actionId && !model && (
            <p className="text-role-body text-ink-3">{t("today.needsYou.review.gone")}</p>
          )}
          <BlockLink href={ALL_APPROVALS_HREF}>{t("today.needsYou.allApprovals")}</BlockLink>
        </div>
      </Sheet>
      <RejectSheet
        subject={rejecting ? labelOf(rejecting) : null}
        onCancel={() => setRejecting(null)}
        onReject={(reason) => {
          if (!rejecting) return;
          approvals.reject({ id: rejecting.id, label: labelOf(rejecting), reason });
          setRejecting(null);
          onClose();
        }}
      />
      {approvals.held && (
        <UndoBar
          title={t("assistantHub.approvals.rejected")}
          detail={approvals.held.label}
          undoLabel={t("keys.undo")}
          busy={false}
          onUndo={approvals.undoReject}
          onDismiss={approvals.settleReject}
        />
      )}
    </>
  );
}

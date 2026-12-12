"use client";

/**
 * "Clean up…" (docs/design/mail-cleanup-actions.md, PR3; MAIL_CLEANUP): a bulk
 * clean-up the server resolves, never just the rows on screen. Two scopes:
 * the INFO / SILENT lane header's "Clean up…" (older than 7 / 30 / 90 days,
 * archive or trash) and the selection bar's "All from this sender" (archive,
 * trash or, with the spam flag, report spam).
 *
 * Choose → POST /api/email/actions/plan (a dry run the server resolves over
 * the caller's own mail: starred mail left out, at most 1000) → a review card
 * with the count, the top senders and a sample → confirm
 * (/plans/:id/confirm). Selector-based, so it always asks (decision 7).
 * Leaving the review cancels the plan. The answer goes to the list's notice
 * (use-mail-cleanup.ts `track`): 200 is done; 202 runs in the background and
 * the notice shows its progress until the list refreshes.
 */

import type { LiveTier } from "@klorn/contract";
import { useEffect, useRef, useState } from "react";
import Button from "../../../components/ui/button";
import { useLaneName } from "../../../components/ui/lane-chip";
import { Sheet } from "../../../components/ui/sheet";
import { ToggleChips } from "../../../components/ui/toggle-chips";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import {
  type ActionResult,
  type CleanupFlags,
  DEFAULT_OLDER_THAN,
  type Envelope,
  errorCodeOf,
  errorKey,
  laneSelector,
  type MailAction,
  OLDER_THAN_DAYS,
  type OlderThanDays,
  type PlanSummary,
  planCancelPath,
  planConfirmRequest,
  planRequest,
  senderSelector,
} from "./mail-cleanup-model";
import { formatRowTime, senderName } from "./model";
import type { CleanupKind } from "./use-mail-cleanup";

export type CleanupScope = { kind: "lane"; lane: LiveTier } | { kind: "sender"; address: string };

interface CleanupSheetProps {
  /** null: closed. */
  scope: CleanupScope | null;
  /** The list's account scope ("all", "primary" or a linked inbox id). */
  account: string;
  flags: CleanupFlags;
  onClose: () => void;
  /** The confirmed plan's answer, for the list's notice. */
  onDone: (kind: CleanupKind, result: ActionResult, detail: string | null) => void;
}

type Busy = "plan" | "confirm" | null;

const ACTION_LABEL: Record<MailAction, string> = {
  archive: "mailV2.row.archive",
  trash: "mailClean.entry.trash",
  spam: "mailClean.entry.reportSpam",
  not_spam: "mailClean.entry.notSpam",
};

const REVIEW_TITLE: Record<MailAction, string> = {
  archive: "mailClean.review.archive",
  trash: "mailClean.review.trash",
  spam: "mailClean.review.spam",
  not_spam: "mailClean.review.notSpam",
};

const CONFIRM_LABEL: Record<MailAction, string> = {
  archive: "mailClean.review.confirmArchive",
  trash: "mailClean.review.confirmTrash",
  spam: "mailClean.review.confirmSpam",
  not_spam: "mailClean.review.confirmNotSpam",
};

function scopeActions(scope: CleanupScope, flags: CleanupFlags): MailAction[] {
  if (scope.kind === "lane") return ["archive", "trash"];
  return flags.spam ? ["archive", "trash", "spam"] : ["archive", "trash"];
}

/** The chip group's visible label; the group carries the same words as its name. */
function ChipLabel({ children }: { children: string }) {
  return (
    <p aria-hidden="true" className="-mb-2 text-role-caption text-ink-muted">
      {children}
    </p>
  );
}

function TrashNote() {
  const { t } = useT();
  return <p className="text-role-caption text-ink-muted">{t("mailClean.trashNote")}</p>;
}

function PlanReview({ plan }: { plan: PlanSummary }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const number = new Intl.NumberFormat(locale);
  const now = new Date();
  if (plan.count === 0) {
    return <p className="text-role-body text-ink-mid">{t("mailClean.review.none")}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-role-title text-ink">
        {t(REVIEW_TITLE[plan.action], { count: number.format(plan.count) })}
      </p>
      {plan.action === "trash" && <TrashNote />}
      <p className="text-role-caption text-ink-muted">{t("mailClean.review.starred")}</p>
      {plan.topSenders.length > 0 && (
        <section aria-labelledby="cleanup-senders" className="flex flex-col gap-1">
          <h3 id="cleanup-senders" className="text-role-caption text-ink-muted">
            {t("mailClean.review.topSenders")}
          </h3>
          <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
            {plan.topSenders.map((sender) => (
              <li
                key={sender.address}
                className="flex items-center gap-2 px-3 py-2 text-role-body text-ink"
              >
                <span className="min-w-0 flex-1 truncate">{sender.address}</span>
                <span className="shrink-0 tabular-nums text-ink-muted">
                  {number.format(sender.count)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {plan.sample.length > 0 && (
        <section aria-labelledby="cleanup-sample" className="flex flex-col gap-1">
          <h3 id="cleanup-sample" className="text-role-caption text-ink-muted">
            {t("mailClean.review.sample")}
          </h3>
          <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
            {plan.sample.map((mail) => (
              <li key={mail.id} className="flex flex-col px-3 py-2">
                <span className="flex items-baseline gap-2 text-role-caption text-ink-muted">
                  <span className="min-w-0 flex-1 truncate">{senderName(mail.from)}</span>
                  <time dateTime={mail.receivedAt} className="shrink-0 tabular-nums">
                    {formatRowTime(mail.receivedAt, now, locale, timeZone)}
                  </time>
                </span>
                <span className="truncate text-role-body text-ink">
                  {mail.subject || t("mailV2.noSubject")}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function CleanupSheet({ scope, account, flags, onClose, onDone }: CleanupSheetProps) {
  const { t } = useT();
  const laneName = useLaneName();
  const [olderThan, setOlderThan] = useState<OlderThanDays>(DEFAULT_OLDER_THAN);
  const [action, setAction] = useState<MailAction>("archive");
  const [plan, setPlan] = useState<PlanSummary | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  // The scope the sheet is open for now: a plan answered after the sheet closed
  // (or moved on) is cancelled instead of shown.
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  // Each opening starts over: a plan never outlives the sheet it was made in.
  useEffect(() => {
    if (!scope) return;
    setOlderThan(DEFAULT_OLDER_THAN);
    setAction("archive");
    setPlan(null);
    setBusy(null);
    setError(null);
  }, [scope]);

  const cancelPlan = (current: PlanSummary | null) => {
    if (!current) return;
    void apiFetch(planCancelPath(current.planId), { method: "POST" }).catch((err) => {
      // Not worth a message: an unused plan expires on its own in 15 minutes.
      captureClientError(err, { scope: "email.v2.cleanup.cancel" });
    });
  };

  const close = () => {
    if (busy === "confirm") return;
    cancelPlan(plan);
    onClose();
  };

  const back = () => {
    cancelPlan(plan);
    setPlan(null);
    setError(null);
  };

  const review = async () => {
    if (!scope || busy) return;
    setBusy("plan");
    setError(null);
    const selector =
      scope.kind === "lane"
        ? laneSelector(scope.lane, olderThan, account)
        : senderSelector(scope.address, account);
    try {
      const request = planRequest(action, selector);
      const res = await apiFetch<Envelope<PlanSummary>>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      if (!res.data) throw new Error("empty plan");
      if (scopeRef.current !== scope) {
        cancelPlan(res.data);
        return;
      }
      setPlan(res.data);
    } catch (err) {
      captureClientError(err, { scope: "email.v2.cleanup.plan", action });
      setError(t(errorKey(errorCodeOf(err))));
    } finally {
      setBusy(null);
    }
  };

  const confirm = async () => {
    if (!scope || !plan || busy) return;
    setBusy("confirm");
    setError(null);
    try {
      const request = planConfirmRequest(plan);
      const res = await apiFetch<Envelope<ActionResult>>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      if (!res.data) throw new Error("empty result");
      const detail = scope.kind === "lane" ? laneName(scope.lane) : scope.address;
      onDone(plan.action, res.data, detail);
      onClose();
    } catch (err) {
      const code = errorCodeOf(err);
      captureClientError(err, { scope: "email.v2.cleanup.confirm", code });
      setError(t(errorKey(code)));
      // An expired, used or changed plan cannot run again: start the review over.
      if (code?.startsWith("PLAN_")) setPlan(null);
    } finally {
      setBusy(null);
    }
  };

  const title = !scope
    ? ""
    : scope.kind === "lane"
      ? t("mailClean.sheet.laneTitle", { lane: laneName(scope.lane) })
      : t("mailClean.sheet.senderTitle", { sender: scope.address });
  const description = !scope
    ? undefined
    : scope.kind === "lane"
      ? t("mailClean.sheet.laneBody")
      : t("mailClean.sheet.senderBody");
  const reviewing = plan !== null;
  const danger = plan?.action === "trash" || plan?.action === "spam";

  const footer = reviewing ? (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" disabled={busy === "confirm"} onClick={back}>
        {t("mailClean.back")}
      </Button>
      {plan.count > 0 && (
        <Button
          variant={danger ? "danger" : "primary"}
          loading={busy === "confirm"}
          onClick={() => void confirm()}
        >
          {t(CONFIRM_LABEL[plan.action], { count: String(plan.count) })}
        </Button>
      )}
    </div>
  ) : (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" onClick={close}>
        {t("common.cancel")}
      </Button>
      <Button variant="primary" loading={busy === "plan"} onClick={() => void review()}>
        {t("mailClean.reviewAction")}
      </Button>
    </div>
  );

  return (
    <Sheet
      open={scope !== null}
      onClose={close}
      title={title}
      description={description}
      closeLabel={t("mailV2.dismiss")}
      closeUnavailable={busy === "confirm"}
      handle
      footer={scope ? footer : undefined}
    >
      {scope && (
        <div className="flex flex-col gap-4">
          {error && (
            <p
              role="alert"
              className="rounded-control border border-state-danger-line bg-state-danger-bg px-3 py-2 text-role-body text-state-danger-ink"
            >
              {error}
            </p>
          )}
          {reviewing ? (
            <PlanReview plan={plan} />
          ) : (
            <>
              {scope.kind === "lane" && <ChipLabel>{t("mailClean.olderThan.label")}</ChipLabel>}
              {scope.kind === "lane" && (
                <ToggleChips
                  label={t("mailClean.olderThan.label")}
                  chips={OLDER_THAN_DAYS.map((days) => ({
                    id: String(days),
                    content: t("mailClean.olderThan.days", { count: String(days) }),
                  }))}
                  value={String(olderThan)}
                  onChange={(id) => setOlderThan(Number(id) as OlderThanDays)}
                  testId="cleanup-older-than"
                />
              )}
              <ChipLabel>{t("mailClean.action.label")}</ChipLabel>
              <ToggleChips
                label={t("mailClean.action.label")}
                chips={scopeActions(scope, flags).map((id) => ({
                  id,
                  content: t(ACTION_LABEL[id]),
                }))}
                value={action}
                onChange={(id) => setAction(id)}
                testId="cleanup-action"
              />
              {action === "trash" && <TrashNote />}
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}

export default CleanupSheet;

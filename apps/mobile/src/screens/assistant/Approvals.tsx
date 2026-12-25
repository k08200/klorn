/**
 * Approvals ("승인 N"): everything waiting for the user's decision. Each card
 * says exactly what approving does — the action, who it goes to, when, the
 * draft itself, why Klorn proposes it — and a send says it cannot be taken
 * back. Reject asks for an optional reason first. Nothing is decided by a swipe.
 *
 * A mail send is never one tap: "보내기" opens a confirm sheet with the exact
 * mail (recipient, subject, whole body, the account it leaves from), and the
 * confirmed send then waits SEND_UNDO_MS with "취소" before the approve call
 * goes out (the server mints the ActionReceipt there). Any other approval runs
 * after ACT_UNDO_MS with the same cancel. Leaving the app or the screen sends
 * what is waiting at once, so a confirm-then-close still lands.
 * "수정" takes the draft into the mail composer; that send is a manual one
 * (its own confirm + receipt) and the proposal closes as "edited and sent".
 */
import type { InboxOption } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  holdApproval,
  markApprovalLost,
  releaseApproval,
  useHeldApprovals,
  useLostApprovals,
} from "../../api/held-approvals";
import { qk, useInboxes, usePendingApprovals } from "../../api/queries";
import { hk } from "../../api/queries-hub";
import { getServices } from "../../app/services";
import type { MessageKey, Params } from "../../i18n";
import { formatClock, formatRelativeFromNow } from "../../i18n/format";
import { useI18n } from "../../i18n/I18nProvider";
import { ListDetail } from "../../layout/ListDetail";
import { hapticSuccess } from "../../platform/haptics";
import { useLinkProps, useRouter } from "../../router/Router";
import { Icon } from "../../ui/Icon";
import { MailGlyph } from "../../ui/MailGlyph";
import { Sheet } from "../../ui/Sheet";
import { Snackbar } from "../../ui/Snackbar";
import { EmptyState, ProblemState, SkeletonRows } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { guardTaps } from "../../ui/tapGuard";
import { useNow } from "../../ui/useNow";
import {
  type ComposerMode,
  ComposerSheet,
  ConfirmSendSheet,
  composerModeOf,
  type OutgoingMail,
} from "../mail/compose";
import { sendableAccounts } from "../mail/model";
import { type ApprovalModel, approvalModel } from "./model";
import { approveProblem, senderAddress, sendPhase } from "./send-card-model";

/** A confirmed mail send waits this long, cancellable, before it goes out. */
export const SEND_UNDO_MS = 10_000;
/** Any other approval waits this long, cancellable. */
export const ACT_UNDO_MS = 5_000;

/** How an approval ended. `unknown`: it may have gone through; `changed`: another text is stored now. */
export type ApproveEnd = "done" | "failed" | "unknown" | "changed";

export function useDecisions() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.approvals }),
      queryClient.invalidateQueries({ queryKey: hk.receipt }),
      queryClient.invalidateQueries({ queryKey: hk.chatActions() }),
      // An approval can add, change or remove an event.
      queryClient.invalidateQueries({ queryKey: ["calendar"] }),
    ]);
  const drop = (id: string) =>
    queryClient.setQueryData(
      qk.approvals,
      (prev: unknown) =>
        Array.isArray(prev) ? prev.filter((a: { id: string }) => a.id !== id) : prev,
      // Not a read of the list: see settleLostApprovals.
      { updatedAt: queryClient.getQueryState(qk.approvals)?.dataUpdatedAt },
    );
  return {
    busy,
    // No busy guard here: approvals arrive one at a time from the undo window,
    // which already dedupes, and two windows can close together.
    approve: async (model: ApprovalModel): Promise<ApproveEnd> => {
      setBusy(model.id);
      try {
        const answer = await getServices().ep.assistant.approve(model.id, model.draftVersion);
        drop(model.id);
        // Approved is not yet sent: the server may hold or retry the mail, or
        // the mail provider may have refused it.
        const phase = model.sendsMail
          ? sendPhase({ status: "EXECUTED", result: answer.result })
          : null;
        if (phase === "failed") {
          notify(t("assistant.chatSend.failed"), "error");
          void refresh();
          return "failed";
        }
        hapticSuccess();
        notify(
          t(
            phase === "sending"
              ? "assistant.chatSend.sending"
              : phase
                ? "assistant.approvals.sent"
                : "assistant.approvals.approved",
          ),
        );
        void refresh();
        return "done";
      } catch (err) {
        const end = approveProblem(err, model.sendsMail);
        if (end === "unknown") markApprovalLost(model.id);
        notify(
          t(
            end === "changed"
              ? "assistant.chatSend.changed"
              : end === "failed"
                ? "assistant.approvals.failed"
                : model.sendsMail
                  ? "assistant.chatSend.unknown"
                  : "assistant.approvals.unknown",
          ),
          "error",
        );
        void refresh();
        return end;
      } finally {
        setBusy(null);
      }
    },
    /** The user sent their own edit of this draft: close the proposal, nothing runs. */
    editedSent: async (model: ApprovalModel): Promise<void> => {
      drop(model.id);
      try {
        await getServices().ep.assistant.editedSent(model.id);
      } catch {
        // The mail already went out; a proposal left open is only a stale card.
      }
      void refresh();
    },
    reject: async (model: ApprovalModel, reason: string): Promise<boolean> => {
      setBusy(model.id);
      try {
        await getServices().ep.assistant.reject(model.id, reason);
        drop(model.id);
        notify(t("assistant.approvals.rejected"), "info");
        void refresh();
        return true;
      } catch {
        notify(t("assistant.approvals.failed"), "error");
        void refresh();
        return false;
      } finally {
        setBusy(null);
      }
    },
  };
}

function KindTile({ kind }: { kind: ApprovalModel["kind"] }) {
  return (
    <span className={`approval__icon approval__icon--${kind}`} aria-hidden="true">
      <Icon
        name={kind === "email" ? "pen" : kind === "calendar" ? "calendar" : "check"}
        size={18}
      />
    </span>
  );
}

function ApprovalCard({
  model,
  zone,
  full,
  selected,
  busy,
  onApprove,
  onEdit,
  onReject,
}: {
  model: ApprovalModel;
  zone: string;
  full: boolean;
  selected: boolean;
  busy: boolean;
  onApprove: () => void;
  /** Mail only: open the draft in the composer. */
  onEdit?: () => void;
  onReject: () => void;
}) {
  const { t, intlTag } = useI18n();
  const now = useNow();
  const link = useLinkProps({ name: "assistant", section: "approvals", id: model.id });
  const title = t(model.titleKey);
  return (
    <article
      className="approval-card"
      data-full={full || undefined}
      data-selected={selected || undefined}
      aria-labelledby={`appr-${model.id}`}
    >
      <header className="approval-card__head">
        <KindTile kind={model.kind} />
        <span className="approval-card__kind">
          {model.undo ? t("assistant.approvals.undo", { action: title }) : title}
        </span>
        <span className="approval-card__ago">
          {formatRelativeFromNow(new Date(model.createdAt), now, intlTag)}
        </span>
      </header>
      {full ? (
        <h2 id={`appr-${model.id}`} className="approval-card__subject">
          {model.subject ?? title}
        </h2>
      ) : (
        <a id={`appr-${model.id}`} className="approval-card__subject approval-card__link" {...link}>
          {model.subject ?? title}
        </a>
      )}
      {model.facts.length ? (
        <dl className="draft-facts">
          {model.facts.map((fact, i) => (
            <div key={`${fact.labelKey ?? fact.label}-${i}`}>
              <dt>{fact.labelKey ? t(fact.labelKey) : fact.label}</dt>
              <dd>
                {fact.iso
                  ? `${new Intl.DateTimeFormat(intlTag, { month: "long", day: "numeric", weekday: "short", timeZone: zone }).format(new Date(fact.iso))} ${formatClock(new Date(fact.iso), intlTag, zone)}`
                  : fact.text}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {model.preview ? (
        <blockquote className="approval-card__preview selectable">
          <span className="approval-card__preview-label">
            {t(
              model.kind === "email" ? "assistant.approvals.draft" : "assistant.approvals.content",
            )}
          </span>
          {model.preview}
        </blockquote>
      ) : null}
      {model.why ? (
        <p className="approval-card__why">
          <span>{t("assistant.approvals.why")}</span> {model.why}
        </p>
      ) : null}
      {model.sendsMail ? (
        <p className="approval-card__warn">
          <Icon name="info" size={16} />
          {t("assistant.approvals.irreversible")}
        </p>
      ) : null}
      <footer className="approval-card__actions">
        <button type="button" className="button button--quiet" disabled={busy} onClick={onReject}>
          {t("assistant.approvals.reject")}
        </button>
        {onEdit ? (
          <button
            type="button"
            className="button button--quiet"
            disabled={busy}
            onClick={onEdit}
            aria-label={`${t("assistant.approvals.edit")}: ${model.subject ?? title}`}
          >
            {t("assistant.approvals.edit")}
          </button>
        ) : null}
        <button
          type="button"
          className="button button--primary"
          disabled={busy}
          onClick={onApprove}
          aria-label={`${t(model.sendsMail ? "assistant.approvals.send" : "assistant.approvals.approve")}: ${model.subject ?? title}`}
        >
          {busy
            ? t("assistant.approvals.working")
            : t(model.sendsMail ? "assistant.approvals.send" : "assistant.approvals.approve")}
        </button>
      </footer>
    </article>
  );
}

export function RejectSheet({
  model,
  onClose,
  onConfirm,
}: {
  model: ApprovalModel | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  return (
    <Sheet
      closeButton
      open={model !== null}
      onClose={onClose}
      title={t("assistant.reject.title")}
      subtitle={model?.subject ?? undefined}
      footer={
        <>
          <button type="button" className="button button--quiet" onClick={onClose}>
            {t("settings.ui.cancel")}
          </button>
          <button
            type="button"
            className="button button--danger"
            onClick={() => {
              guardTaps();
              onConfirm(reason);
              setReason("");
            }}
          >
            {t("assistant.reject.confirm")}
          </button>
        </>
      }
    >
      <p className="form-field__hint">{t("assistant.reject.body")}</p>
      <label className="form-field">
        <span className="form-field__label">{t("assistant.reject.reason")}</span>
        <textarea
          rows={3}
          maxLength={500}
          value={reason}
          placeholder={t("assistant.reject.placeholder")}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
    </Sheet>
  );
}

export function ApprovalsView({
  id,
  zone,
  header,
}: {
  id?: string;
  zone: string;
  header: ReactNode;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const query = usePendingApprovals();
  const unread = useLostApprovals().size > 0;
  const held = useHeldApprovals();
  const decisions = useDecisions();
  const [rejecting, setRejecting] = useState<ApprovalModel | null>(null);
  const [confirming, setConfirming] = useState<ApprovalModel | null>(null);
  const [editing, setEditing] = useState<{ model: ApprovalModel; mode: ComposerMode } | null>(null);
  const [outgoing, setOutgoing] = useState<{ model: ApprovalModel; mail: OutgoingMail } | null>(
    null,
  );
  const inboxes = useInboxes().data?.inboxes ?? [];
  const primary = inboxes.find((i) => i.kind === "primary") ?? null;
  const senders = sendableAccounts(inboxes);
  const deferred = useDeferredApprovals((model) =>
    decisions
      .approve(model)
      .then((end) => end === "done" && after(model))
      // Held until the list has been read again, so an old card does not flash back.
      .then(() => queryClient.refetchQueries({ queryKey: qk.approvals }, { cancelRefetch: false })),
  );
  // The button that was pressed is gone: go on at Cancel.
  const cancelButton = useRef<HTMLButtonElement>(null);
  const toCancel = useRef(false);
  useEffect(() => {
    if (!toCancel.current || !cancelButton.current) return;
    toCancel.current = false;
    cancelButton.current.focus();
  });
  const defer = (model: ApprovalModel, ms: number) => {
    toCancel.current = true;
    deferred.schedule(model, ms);
    after(model);
  };
  const models = (query.data ?? [])
    .map(approvalModel)
    .filter((m) => !deferred.has(m.id) && !held.has(m.id));
  const selected = id ? models.find((m) => m.id === id) : undefined;

  function after(model: ApprovalModel) {
    if (id === model.id) navigate({ name: "assistant", section: "approvals" }, { replace: true });
  }

  // A held mail can end after this screen is gone, or shows another approval.
  const afterRef = useRef(after);
  afterRef.current = after;
  const writing = useRef(false);
  writing.current = editing !== null || outgoing !== null;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const startEdit = (model: ApprovalModel) => {
    const m = model.mail;
    if (!m) return;
    setConfirming(null);
    setEditing({
      model,
      mode: m.inReplyTo
        ? {
            kind: "reply",
            emailId: m.inReplyTo,
            to: m.to,
            subject: m.subject,
            body: m.body,
            from: null,
          }
        : { kind: "new", to: m.to, subject: m.subject, body: m.body, from: primary },
    });
  };

  const card = (model: ApprovalModel, full: boolean) => (
    <ApprovalCard
      key={model.id}
      model={model}
      zone={zone}
      full={full}
      selected={!full && model.id === id}
      busy={decisions.busy === model.id}
      onApprove={() => {
        if (model.sendsMail) {
          setConfirming(model);
          return;
        }
        guardTaps();
        defer(model, ACT_UNDO_MS);
      }}
      onEdit={model.mail ? () => startEdit(model) : undefined}
      onReject={() => setRejecting(model)}
    />
  );

  const list = (
    <div className="assistant-pane">
      {header}
      <div className="assistant-scroll">
        {query.isError && !query.data ? (
          <ProblemState kind="error" onRetry={() => void query.refetch()} />
        ) : !query.data ? (
          <SkeletonRows rows={3} />
        ) : models.length === 0 && unread ? (
          // One of them may still be waiting: "nothing left" is not known.
          <ProblemState kind="error" onRetry={() => void query.refetch()} />
        ) : models.length === 0 ? (
          <EmptyState
            title={t("assistant.approvals.empty")}
            body={t("assistant.approvals.emptyBody")}
          />
        ) : (
          <div className="approval-list">{models.map((m) => card(m, false))}</div>
        )}
      </div>
    </div>
  );

  const detail = id ? (
    <div className="screen approval-detail">
      <button
        type="button"
        className="detail-back"
        onClick={() => navigate({ name: "assistant", section: "approvals" })}
      >
        <Icon name="chevronLeft" size={24} strokeWidth={2.2} />
        {t("assistant.segment.approvalsShort")}
      </button>
      {selected ? (
        card(selected, true)
      ) : query.data && unread ? (
        <ProblemState kind="error" onRetry={() => void query.refetch()} />
      ) : query.data ? (
        <EmptyState tone="neutral" icon="check" title={t("assistant.approvals.gone")} />
      ) : (
        <SkeletonRows rows={2} />
      )}
    </div>
  ) : null;

  return (
    <>
      <ListDetail
        list={list}
        detail={detail}
        emptyDetail={
          <div className="screen pane-empty">
            <EmptyState tone="neutral" icon="check" title={t("assistant.approvals.pick")} />
          </div>
        }
        listLabel={t("assistant.segment.approvalsShort")}
        detailLabel={t("assistant.approvals.detail")}
      />
      <RejectSheet
        model={rejecting}
        onClose={() => setRejecting(null)}
        onConfirm={(reason) => {
          const model = rejecting;
          setRejecting(null);
          if (model) void decisions.reject(model, reason).then((ok) => ok && after(model));
        }}
      />
      <ConfirmApprovalSheet
        model={confirming}
        inboxes={inboxes}
        onClose={() => setConfirming(null)}
        onEdit={startEdit}
        onSend={(model) => {
          setConfirming(null);
          defer(model, SEND_UNDO_MS);
        }}
      />
      <ComposerSheet
        open={editing !== null}
        mode={editing?.mode ?? null}
        accounts={senders}
        keepable={false}
        extraRecipients={false}
        onClose={() => setEditing(null)}
        onReview={(mail) => {
          const model = editing?.model;
          setEditing(null);
          if (model) setOutgoing({ model, mail });
        }}
      />
      <ConfirmSendSheet
        mail={outgoing?.mail ?? null}
        onClose={() => setOutgoing(null)}
        onEdit={() => {
          const o = outgoing;
          setOutgoing(null);
          if (!o) return;
          setEditing({
            model: o.model,
            mode: composerModeOf(o.mail),
          });
        }}
        // Its card is off the list from here: the same proposal must not be sent twice.
        onTaken={() => outgoing && holdApproval(outgoing.model.id)}
        onBack={() => outgoing && releaseApproval(outgoing.model.id)}
        onReturned={(mail) => {
          if (!mounted.current || !outgoing || writing.current) return false;
          setEditing({ model: outgoing.model, mode: composerModeOf(mail) });
          return true;
        }}
        onSent={() => {
          const model = outgoing?.model;
          if (!model) return;
          void decisions.editedSent(model).then(() => releaseApproval(model.id));
          if (mounted.current) afterRef.current(model);
        }}
      />
      <Snackbar
        fixed
        message={deferred.current ? deferred.current.message(t) : null}
        spoken={deferred.current?.spoken(t)}
        icon="info"
        actionRef={cancelButton}
        actionLabel={deferred.current ? t("assistant.approvals.cancelPending") : undefined}
        onAction={deferred.current ? () => deferred.cancel(deferred.current?.id ?? "") : undefined}
        onClose={
          deferred.current ? () => deferred.commitNow(deferred.current?.id ?? "") : undefined
        }
      />
    </>
  );
}

// ── Deferred approvals (the undo window) ────────────────────────────────────

interface Deferred {
  model: ApprovalModel;
  until: number;
  timer: ReturnType<typeof setTimeout>;
}

const secondsLeft = (entry: Deferred) => Math.max(1, Math.ceil((entry.until - Date.now()) / 1000));

/**
 * Approvals that wait before they go out. The card leaves at once; `cancel`
 * puts it back, the window's end (or leaving the app / this screen) commits it.
 */
export function useDeferredApprovals(commit: (model: ApprovalModel) => Promise<unknown>) {
  const waiting = useRef(new Map<string, Deferred>());
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const commitNow = useCallback(
    (id: string) => {
      const entry = waiting.current.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      waiting.current.delete(id);
      bump();
      // Still held through the round trip; a failure puts the card back.
      void commitRef.current(entry.model).finally(() => releaseApproval(id));
    },
    [bump],
  );

  const schedule = useCallback(
    (model: ApprovalModel, ms: number) => {
      const existing = waiting.current.get(model.id);
      if (existing) clearTimeout(existing.timer);
      waiting.current.set(model.id, {
        model,
        until: Date.now() + ms,
        timer: setTimeout(() => commitNow(model.id), ms),
      });
      holdApproval(model.id);
      bump();
    },
    [bump, commitNow],
  );

  const cancel = useCallback(
    (id: string) => {
      const entry = waiting.current.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      waiting.current.delete(id);
      releaseApproval(id);
      bump();
    },
    [bump],
  );

  // Leaving the app, or this screen, sends what is waiting right away.
  useEffect(() => {
    const flushAll = () => {
      for (const id of [...waiting.current.keys()]) commitNow(id);
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flushAll();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushAll);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flushAll);
      flushAll();
    };
  }, [commitNow]);

  // The countdown on the snackbar.
  const size = waiting.current.size;
  useEffect(() => {
    if (size === 0) return;
    const tick = setInterval(bump, 250);
    return () => clearInterval(tick);
  }, [size, bump]);

  const newest = [...waiting.current.values()].at(-1);
  const current = newest
    ? {
        id: newest.model.id,
        spoken: (t: (key: MessageKey, params?: Params) => string) =>
          newest.model.sendsMail
            ? t("assistant.approvals.sendingUnless", { seconds: SEND_UNDO_MS / 1000 })
            : t("assistant.approvals.runningUnless", { seconds: ACT_UNDO_MS / 1000 }),
        message: (t: (key: MessageKey, params?: Params) => string) => {
          const seconds = secondsLeft(newest);
          return t(
            newest.model.sendsMail
              ? "assistant.approvals.sendingIn"
              : "assistant.approvals.runningIn",
            { seconds },
          );
        },
      }
    : null;

  return {
    has: (id: string) => waiting.current.has(id),
    /** Seconds until this one goes out, or null when it is not waiting. */
    left: (id: string) => {
      const entry = waiting.current.get(id);
      return entry ? secondsLeft(entry) : null;
    },
    schedule,
    cancel,
    commitNow,
    current,
  };
}

// ── Confirm a mail send ─────────────────────────────────────────────────────

export function ConfirmApprovalSheet({
  model,
  inboxes,
  onClose,
  onEdit,
  onSend,
}: {
  model: ApprovalModel | null;
  inboxes: readonly InboxOption[];
  onClose: () => void;
  /** Absent in the chat, whose card links to Approvals for that. */
  onEdit?: (model: ApprovalModel) => void;
  onSend: (model: ApprovalModel) => void;
}) {
  const { t } = useI18n();
  const mail = model?.mail ?? null;
  return (
    <Sheet
      open={model !== null}
      onClose={onClose}
      title={t("assistant.approvals.confirmTitle")}
      subtitle={t("assistant.approvals.confirmSubtitle")}
      width={520}
      footer={
        <>
          <button
            type="button"
            className="sheet-cta"
            data-autofocus
            disabled={!mail}
            onClick={() => {
              if (!model) return;
              guardTaps();
              onSend(model);
            }}
          >
            <MailGlyph name="send" size={18} />
            {t("assistant.approvals.send")}
          </button>
          {mail && onEdit ? (
            <button
              type="button"
              className="button button--quiet confirm-approval__edit"
              onClick={() => model && onEdit(model)}
            >
              {t("assistant.approvals.edit")}
            </button>
          ) : null}
        </>
      }
    >
      {model && mail ? (
        <div className="confirm-approval">
          <dl className="draft-facts">
            <div>
              <dt>{t("assistant.fact.to")}</dt>
              <dd className="selectable">{mail.to}</dd>
            </div>
            <div>
              <dt>{t("mail.compose.subject")}</dt>
              <dd className="selectable">{mail.subject || t("mail.noSubject")}</dd>
            </div>
            <div>
              <dt>{t("mail.compose.from")}</dt>
              <dd>
                {senderAddress(model, inboxes) ??
                  t(
                    mail.inReplyTo
                      ? "assistant.approvals.fromReplyAccount"
                      : "mail.account.primary",
                  )}
              </dd>
            </div>
          </dl>
          <blockquote className="approval-card__preview confirm-approval__body selectable">
            {mail.body}
          </blockquote>
          <p className="approval-card__warn">
            <Icon name="info" size={16} />
            {t("assistant.approvals.irreversible")}
          </p>
        </div>
      ) : (
        <p className="form-note" role="status">
          {t("assistant.approvals.cannotConfirm")}
        </p>
      )}
    </Sheet>
  );
}

/**
 * The mail the assistant prepared in this conversation, under the reply that
 * proposed it (VITE_CHAT_SEND). Sending is the same as on Approvals: a confirm
 * sheet with the exact mail, then ten seconds to cancel, then the approve call
 * that mints the receipt. Changing the text happens on Approvals.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useHeldApprovals } from "../../api/held-approvals";
import { useInboxes } from "../../api/queries";
import { hk } from "../../api/queries-hub";
import { getServices } from "../../app/services";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { useRouter } from "../../router/Router";
import { ProblemState } from "../../ui/StateView";
import {
  ConfirmApprovalSheet,
  RejectSheet,
  SEND_UNDO_MS,
  useDecisions,
  useDeferredApprovals,
} from "./Approvals";
import type { ApprovalModel } from "./model";
import { type SendCard, type SendPhase, sendCards, senderAddress } from "./send-card-model";
// The card's surface (see EventDraftCard.tsx on cold starts).
import "../../ui/sheet.css";
import "../calendar/calendar.css";
import "./mail-card.css";

const POLL_MS = 3000;
/** A send that never reports must not be asked about forever. */
const POLL_FOR_MS = 60_000;

const PHASE_KEYS: Record<Exclude<SendPhase, "pending">, MessageKey> = {
  sending: "assistant.chatSend.sending",
  sent: "assistant.approvals.sent",
  failed: "assistant.chatSend.failed",
  unknown: "assistant.chatSend.unknown",
  rejected: "assistant.chatSend.rejected",
  editedSent: "assistant.chatSend.editedSent",
  expired: "assistant.chatSend.expired",
  replaced: "assistant.chatSend.replaced",
  cancelled: "assistant.chatSend.cancelled",
  closed: "assistant.approvals.gone",
};

function Card({
  card,
  from,
  held,
  waiting,
  busy,
  onSend,
  onEdit,
  onReject,
}: {
  card: SendCard;
  /** The address a reply leaves from, when it is known. */
  from: string | null;
  /** Confirmed, and still inside the ten seconds or on its way. */
  held: boolean;
  /** The ten seconds are running here: what is left, and the way back. */
  waiting: { seconds: number; cancel: () => void } | null;
  busy: boolean;
  onSend: () => void;
  onEdit: () => void;
  onReject: () => void;
}) {
  const { t } = useI18n();
  const { model, phase } = card;
  const mail = model.mail;
  // The Send button that opened the confirm sheet is gone: go on at Cancel.
  const cancelButton = useRef<HTMLButtonElement>(null);
  const counting = waiting !== null;
  useEffect(() => {
    if (counting) cancelButton.current?.focus();
  }, [counting]);
  return (
    <section className="event-draft mail-card" aria-label={t("assistant.tool.send_email")}>
      <span className="event-draft__title">{model.subject ?? t("mail.noSubject")}</span>
      <div className="mail-card__facts">
        {mail ? (
          <p>
            {t("assistant.fact.to")}: {mail.to}
          </p>
        ) : null}
        {from ? (
          <p>
            {t("mail.compose.from")}: {from}
          </p>
        ) : null}
        <p className="send-card__body selectable">{model.preview}</p>
      </div>
      {waiting ? (
        <div className="send-card__waiting">
          {/* The thread is a live region: the countdown is seen, and said once. */}
          <p className="event-draft__fine">
            <span aria-hidden="true">
              {t("assistant.approvals.sendingIn", { seconds: waiting.seconds })}
            </span>
            <span className="sr-only">
              {t("assistant.approvals.sendingUnless", { seconds: SEND_UNDO_MS / 1000 })}
            </span>
          </p>
          <button
            ref={cancelButton}
            type="button"
            className="button button--quiet"
            onClick={waiting.cancel}
          >
            {t("assistant.approvals.cancelPending")}
          </button>
          <p className="event-draft__fine send-card__leaving">{t("assistant.chatSend.leaving")}</p>
        </div>
      ) : phase !== "pending" || held ? (
        <p
          className={
            phase === "failed" || phase === "unknown"
              ? "form-error"
              : phase === "sent"
                ? "mail-card__done"
                : "event-draft__fine"
          }
          role="status"
        >
          {t(phase === "pending" ? "assistant.chatSend.sending" : PHASE_KEYS[phase])}
        </p>
      ) : (
        <div className="mail-card__actions">
          <button type="button" className="button button--quiet" disabled={busy} onClick={onReject}>
            {t("assistant.approvals.reject")}
          </button>
          <button type="button" className="button button--quiet" disabled={busy} onClick={onEdit}>
            {t("assistant.chatSend.edit")}
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={busy}
            onClick={onSend}
            aria-label={`${t("assistant.approvals.send")}: ${model.subject ?? t("mail.noSubject")}`}
          >
            {t("assistant.approvals.send")}
          </button>
        </div>
      )}
    </section>
  );
}

export function SendCards({
  conversationId,
  ids,
  onDecide,
  onNavigate,
}: {
  conversationId: string;
  ids: readonly string[];
  /** The user is about to send from here: the thread must not move to another conversation by itself. */
  onDecide?: () => void;
  onNavigate?: () => void;
}) {
  const { navigate } = useRouter();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: hk.chatActions(conversationId),
    queryFn: ({ signal }) =>
      getServices()
        .ep.assistant.conversationActions(conversationId, { signal })
        .then((r) => (Array.isArray(r.actions) ? r.actions : [])),
    // It may have been decided on another device since: never offer Send from memory.
    staleTime: 0,
  });
  const held = useHeldApprovals();
  const inboxes = useInboxes().data?.inboxes ?? [];
  const decisions = useDecisions();
  const [rejecting, setRejecting] = useState<ApprovalModel | null>(null);
  const [confirming, setConfirming] = useState<ApprovalModel | null>(null);
  // Approvals whose answer was lost, by when. Until the server has been read
  // again, the old "pending" row must not offer Send a second time.
  const [lost, setLost] = useState<ReadonlyMap<string, number>>(new Map());
  // Held until the card has been read again, so its buttons do not flash back.
  const deferred = useDeferredApprovals((model) =>
    decisions
      .approve(model)
      .then((end) => {
        if (end === "unknown") setLost((prev) => new Map(prev).set(model.id, Date.now()));
      })
      .then(() => queryClient.refetchQueries({ queryKey: hk.chatActions(conversationId) })),
  );

  const cards = sendCards(ids, query.data ?? []).map((card): SendCard => {
    const unread = (lost.get(card.model.id) ?? 0) > query.dataUpdatedAt;
    return card.phase === "pending" && unread ? { ...card, phase: "unknown" } : card;
  });
  const sending = cards.some((c) => c.phase === "sending");
  const { refetch } = query;
  useEffect(() => {
    if (!sending) return;
    const poll = setInterval(() => void refetch(), POLL_MS);
    const stop = setTimeout(() => clearInterval(poll), POLL_FOR_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(stop);
    };
  }, [sending, refetch]);

  if (query.isError && !query.data) {
    return <ProblemState kind="error" onRetry={() => void refetch()} compact />;
  }
  return (
    <>
      {cards.map((card) => {
        const seconds = deferred.left(card.model.id);
        return (
          <Card
            key={card.model.id}
            card={card}
            from={card.model.mail?.inReplyTo ? senderAddress(card.model, inboxes) : null}
            held={held.has(card.model.id)}
            waiting={
              seconds === null ? null : { seconds, cancel: () => deferred.cancel(card.model.id) }
            }
            busy={decisions.busy === card.model.id}
            onSend={() => {
              onDecide?.();
              setConfirming(card.model);
            }}
            onEdit={() => {
              onNavigate?.();
              navigate({ name: "assistant", section: "approvals", id: card.model.id });
            }}
            onReject={() => setRejecting(card.model)}
          />
        );
      })}
      <RejectSheet
        model={rejecting}
        onClose={() => setRejecting(null)}
        onConfirm={(reason) => {
          const model = rejecting;
          setRejecting(null);
          if (model) void decisions.reject(model, reason);
        }}
      />
      <ConfirmApprovalSheet
        model={confirming}
        inboxes={inboxes}
        onClose={() => setConfirming(null)}
        onSend={(model) => {
          setConfirming(null);
          deferred.schedule(model, SEND_UNDO_MS);
        }}
      />
    </>
  );
}

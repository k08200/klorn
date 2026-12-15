"use client";

/**
 * Approval cards for the emails an assistant turn proposed to send. The chat
 * engine never sends on its own: it stores a `send_email` PendingAction and
 * lists its id on the reply; the card shows exactly what would go out and
 * sends it only on the user's click. Decisions go through React Query
 * mutations keyed by the action, so a decision in flight still shows as such
 * after leaving the page and coming back. Mail clean-ups (trash, archive, …)
 * are the separate MailActionCard.
 */

import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { apiFetch } from "../lib/api";
import {
  actionsPollInterval,
  type ChatActionCard,
  type ChatActionPhase,
  type ChatPendingAction,
  chatActionCards,
} from "../lib/chat-action-model";
import { isEntitlementRefusal } from "../lib/entitlement";
import { useT } from "../lib/i18n";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { ProFeatureNotice } from "./pro-feature-notice";
import Button from "./ui/button";

type Verdict = "approve" | "reject";

/** How long a card keeps re-reading while its approved action has no outcome yet. */
const RUNNING_POLL_WINDOW_MS = 2 * 60_000;

const decisionKey = (actionId: string) => ["chat", "action-decision", actionId] as const;

export function ChatActionCards({
  conversationId,
  ids,
}: {
  conversationId: string;
  ids: readonly string[];
}) {
  const { t } = useT();
  // Polling stops at a deadline: an outbox that never reports must not keep
  // the tab busy forever. Approving moves the deadline (see ActionCard).
  const pollUntil = useRef(Date.now() + RUNNING_POLL_WINDOW_MS);
  const query = useQuery({
    queryKey: queryKeys.chat.pendingActions(conversationId),
    queryFn: () =>
      apiFetch<{ actions: ChatPendingAction[] }>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/pending-actions`,
      ),
    refetchInterval: (q) =>
      Date.now() < pollUntil.current
        ? actionsPollInterval(chatActionCards(ids, q.state.data?.actions ?? []))
        : false,
  });

  if (query.isLoading) {
    return (
      <p role="status" className="text-role-meta text-ink-muted">
        {t("chat.action.loading")}
      </p>
    );
  }
  if (query.isError) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-role-meta text-state-danger-ink">
        <span>{t("chat.action.loadFailed")}</span>
        <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
          {t("chat.action.retry")}
        </Button>
      </div>
    );
  }

  const cards = chatActionCards(ids, query.data?.actions ?? []);
  if (cards.length === 0) return null;
  return (
    <div className="space-y-3">
      {cards.map((card) => (
        <ActionCard
          key={card.id}
          card={card}
          conversationId={conversationId}
          onApproved={() => {
            pollUntil.current = Date.now() + RUNNING_POLL_WINDOW_MS;
          }}
        />
      ))}
    </div>
  );
}

const PHASE: Record<Exclude<ChatActionPhase, "pending">, { key: string; style: string }> = {
  running: {
    key: "chat.action.status.running",
    style: "border-state-info-line bg-state-info-bg text-state-info-ink",
  },
  done: {
    key: "chat.action.status.sent",
    style: "border-state-ok-line bg-state-ok-bg text-state-ok-ink",
  },
  rejected: {
    key: "chat.action.status.rejected",
    style: "border-line bg-surface-raised text-ink-muted",
  },
  failed: {
    key: "chat.action.status.failed",
    style: "border-state-danger-line bg-state-danger-bg text-state-danger-ink",
  },
};

function ActionCard({
  card,
  conversationId,
  onApproved,
}: {
  card: ChatActionCard;
  conversationId: string;
  onApproved: () => void;
}) {
  const { t } = useT();
  const headingId = useId();
  const queryClient = useQueryClient();

  const decide = useMutation({
    mutationKey: decisionKey(card.id),
    mutationFn: (verdict: Verdict) =>
      apiFetch(`/api/chat/pending-actions/${encodeURIComponent(card.id)}/${verdict}`, {
        method: "POST",
        body: "{}",
      }),
    onError: (err, verdict) => {
      if (!isEntitlementRefusal(err)) {
        captureClientError(err, { scope: `chat.action.${verdict}`, actionId: card.id });
      }
    },
    // Re-read either way: a failure usually means the action was handled
    // elsewhere, and a decision adds a line to the thread (the outcome, the
    // rejection note).
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.pendingActions(conversationId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.messages(conversationId) }),
        // The same action is a card on Approvals too.
        queryClient.invalidateQueries({ queryKey: queryKeys.inbox.pending() }),
      ]),
  });
  // Pending anywhere (this card before a remount included), not only here.
  const inFlight = useMutationState({
    filters: { mutationKey: decisionKey(card.id), status: "pending" },
    select: (mutation) => mutation.state.variables as Verdict,
  });
  const deciding: Verdict | null = inFlight[0] ?? null;
  const decideError = decide.error;

  const run = (verdict: Verdict) => {
    if (deciding) return;
    if (verdict === "approve") onApproved();
    decide.mutate(verdict);
  };

  return (
    <article
      aria-labelledby={headingId}
      className="rounded-card border border-line bg-surface-panel p-4 shadow-[0_1px_2px_rgba(15,23,42,0.05)]"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={headingId} className="text-role-head text-ink [word-break:keep-all]">
          {t("chat.action.send.title")}
        </h3>
        {card.phase !== "pending" && (
          <span
            role="status"
            className={`rounded-chip border px-2 py-0.5 text-role-caption font-medium ${PHASE[card.phase].style}`}
          >
            {t(PHASE[card.phase].key)}
          </span>
        )}
      </div>

      <div className="mt-3 space-y-2">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-role-body">
          <dt className="text-ink-muted">{t("chat.action.send.to")}</dt>
          <dd className="min-w-0 break-words text-ink-strong">{card.to ?? "—"}</dd>
          <dt className="text-ink-muted">{t("chat.action.send.subject")}</dt>
          <dd className="min-w-0 break-words text-ink-strong">{card.subject ?? "—"}</dd>
        </dl>
        {card.body && (
          <section
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region
            tabIndex={0}
            aria-label={t("chat.action.send.body")}
            className="focus-ring max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-control border border-line-soft bg-surface-raised px-3 py-2 text-role-body text-ink"
          >
            {card.body}
          </section>
        )}
      </div>

      {card.phase === "failed" && card.error && (
        <p className="mt-3 break-words text-role-meta text-state-danger-ink">{card.error}</p>
      )}

      {card.phase === "pending" && (
        <>
          {decideError &&
            (isEntitlementRefusal(decideError) ? (
              <ProFeatureNotice className="mt-3" />
            ) : (
              <p role="alert" className="mt-3 text-role-meta text-state-danger-ink">
                {t("chat.action.decideFailed")}
              </p>
            ))}
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex gap-2 max-sm:w-full">
              <Button
                variant="primary"
                loading={deciding === "approve"}
                disabled={deciding !== null}
                onClick={() => run("approve")}
                className="max-sm:flex-1"
              >
                {t("chat.action.send.approve")}
              </Button>
              <Button
                variant="secondary"
                loading={deciding === "reject"}
                disabled={deciding !== null}
                onClick={() => run("reject")}
                className="max-sm:flex-1"
              >
                {t("chat.action.reject")}
              </Button>
            </div>
            <p className="min-w-0 text-role-caption text-ink-muted [word-break:keep-all]">
              {t("chat.action.send.note")}
            </p>
          </div>
        </>
      )}
    </article>
  );
}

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

import type { InboxesResponse, InboxOption } from "@klorn/contract";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useId, useRef, useState } from "react";
import { apiFetch } from "../lib/api";
import {
  actionsPollInterval,
  type ChatActionCard,
  type ChatActionPhase,
  type ChatPendingAction,
  chatActionCards,
  sendDraftPatch,
} from "../lib/chat-action-model";
import { isEntitlementRefusal, isSendOutcomeUnknown } from "../lib/entitlement";
import { useT } from "../lib/i18n";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { sourceGlyph } from "../lib/source-provider";
import { writeFailure } from "../lib/write-failure";
import { Icon, Icons } from "./icons";
import { usePeopleHome } from "./people-home/people-state";
import { ProFeatureNotice } from "./pro-feature-notice";
import Button from "./ui/button";
import { ProviderMark } from "./ui/provider-mark";

type Verdict = "approve" | "reject";

/** How long a card keeps re-reading while its approved action has no outcome yet. */
const RUNNING_POLL_WINDOW_MS = 2 * 60_000;

const decisionKey = (actionId: string) => ["chat", "action-decision", actionId] as const;

export function ChatActionCards({
  conversationId,
  ids,
  editable = false,
}: {
  conversationId: string;
  ids: readonly string[];
  /**
   * Offer Edit on a pending send (CHAT_DRAFT_EDIT_ENABLED, Assistant panel
   * only). The edit is saved on the server before Send can be pressed, so the
   * approval — and its ActionReceipt — covers exactly the text on screen.
   */
  editable?: boolean;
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
          editable={editable}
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
  unknown: {
    key: "chat.action.status.unknown",
    style: "border-state-warn-line bg-state-warn-bg text-state-warn-ink",
  },
  failed: {
    key: "chat.action.status.failed",
    style: "border-state-danger-line bg-state-danger-bg text-state-danger-ink",
  },
};

/**
 * What the conversation is about and the account it is in: "primary" or a linked
 * inbox id. Given only where the open mail's account is known (Home).
 */
export interface OpenMail {
  kind: "mail" | "sent";
  inbox: string;
}
export const OpenMailContext = createContext<OpenMail | null>(null);

/** The accounts by the id the server uses; the same cache entry as Mail's list. */
function useInboxOf(enabled: boolean) {
  const query = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: 5 * 60_000,
    enabled,
  });
  return (id: string): InboxOption | undefined =>
    query.data?.inboxes?.find((a) => (id === "primary" ? a.kind === "primary" : a.id === id));
}

const addressOf = (account: InboxOption) => account.email ?? sourceGlyph(account.provider).name;

function Account({ account }: { account: InboxOption }) {
  const label = account.label?.trim();
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2">
      <span className="-my-1 inline-flex">
        <ProviderMark provider={account.provider} />
      </span>
      {label && <span className="font-semibold">{label}</span>}
      <span className={label ? "max-w-full break-words text-ink-3" : "max-w-full break-words"}>
        {addressOf(account)}
      </span>
    </span>
  );
}

function ActionCard({
  card,
  conversationId,
  editable,
  onApproved,
}: {
  card: ChatActionCard;
  conversationId: string;
  editable: boolean;
  onApproved: () => void;
}) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const headingId = useId();
  const queryClient = useQueryClient();
  // On the People home the person is named, with the address beside it.
  const people = usePeopleHome();
  const person =
    people && card.to
      ? [...people.waiting, ...people.awaited].find((p) => p.address === card.to?.toLowerCase())
      : undefined;
  const inboxOf = useInboxOf(Boolean(card.fromInbox));
  const leaving = card.fromInbox ? inboxOf(card.fromInbox) : undefined;
  // The open mail is in another account than the one this leaves from.
  const open = useContext(OpenMailContext);
  const other = leaving && open && open.inbox !== card.fromInbox ? inboxOf(open.inbox) : undefined;
  const warningId = useId();
  const named = person && person.name.toLowerCase() !== person.address ? person.name : null;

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
    // Never approve while an edit is open: what is sent must be what was saved.
    if (deciding || editing) return;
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

      {editing ? (
        <SendDraftEditor
          card={card}
          conversationId={conversationId}
          onDone={() => setEditing(false)}
        />
      ) : (
        <div className="mt-3 space-y-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-role-body">
            <dt className="text-ink-muted">{t("chat.action.send.to")}</dt>
            <dd className="min-w-0 break-words text-ink-strong">
              {named && <span className="mr-2 font-semibold">{named}</span>}
              <span
                className={named ? "inline-block max-w-full break-words text-ink-3" : undefined}
              >
                {card.to ?? "—"}
              </span>
            </dd>
            {leaving && (
              <>
                <dt className="text-ink-3">{t("chat.action.send.from")}</dt>
                <dd className="min-w-0 text-ink">
                  <Account account={leaving} />
                </dd>
              </>
            )}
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
      )}

      {card.phase === "unknown" && (
        <p className="mt-3 text-role-meta text-ink">{t("chat.action.sendUnknown")}</p>
      )}

      {card.phase === "failed" && card.error && (
        <p className="mt-3 break-words text-role-meta text-state-danger-ink">{card.error}</p>
      )}

      {card.phase === "pending" && !editing && (
        <>
          {decideError &&
            (isEntitlementRefusal(decideError) ? (
              <ProFeatureNotice messageKey="proFeature.approve" className="mt-3" />
            ) : (
              <p role="alert" className="mt-3 text-role-meta text-state-danger-ink">
                {writeFailure(
                  decideError,
                  t(
                    isSendOutcomeUnknown(decideError)
                      ? "chat.action.sendUnknown"
                      : "chat.action.decideFailed",
                  ),
                )}
              </p>
            ))}
          {leaving && open && other && (
            <p
              id={warningId}
              className="mt-3 rounded-control border border-state-warn-line bg-state-warn-bg px-3 py-2 text-role-body text-state-warn-ink [word-break:keep-all]"
            >
              {t(
                open.kind === "sent" ? "chat.action.send.otherSent" : "chat.action.send.otherMail",
                {
                  mail: addressOf(other),
                  from: addressOf(leaving),
                },
              )}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex gap-2 max-sm:w-full">
              <Button
                variant="primary"
                loading={deciding === "approve"}
                disabled={deciding !== null}
                onClick={() => run("approve")}
                aria-describedby={other && warningId}
                className="chat-send max-sm:flex-1"
              >
                {people ? t("peopleHome.sendMail") : t("chat.action.send.approve")}
                {people && <Icon icon={Icons.send} size={16} />}
              </Button>
              {editable && (
                <Button
                  variant="secondary"
                  disabled={deciding !== null}
                  onClick={() => setEditing(true)}
                  className="max-sm:flex-1"
                >
                  {t("chat.action.edit")}
                </Button>
              )}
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

/** The inline To / Subject / Body editor of a pending send (CHAT_DRAFT_EDIT_ENABLED). */
function SendDraftEditor({
  card,
  conversationId,
  onDone,
}: {
  card: ChatActionCard;
  conversationId: string;
  onDone: () => void;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const toId = useId();
  const subjectId = useId();
  const bodyId = useId();
  const [to, setTo] = useState(card.to ?? "");
  const [subject, setSubject] = useState(card.subject ?? "");
  const [body, setBody] = useState(card.body ?? "");
  const save = useMutation({
    mutationFn: async () => {
      const patch = sendDraftPatch(card, { to, subject, body });
      // Nothing changed: no request, no audit line.
      if (Object.keys(patch).length === 0) return;
      await apiFetch(`/api/chat/pending-actions/${encodeURIComponent(card.id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.chat.pendingActions(conversationId) }),
        // The same draft is a card on Approvals too.
        queryClient.invalidateQueries({ queryKey: queryKeys.inbox.pending() }),
      ]);
      onDone();
    },
    onError: (err) => captureClientError(err, { scope: "chat.action.edit", actionId: card.id }),
  });
  const valid = to.trim() !== "" && body.trim() !== "";
  const field =
    "focus-ring w-full rounded-control border border-hairline-control bg-surface-panel px-3 py-2 text-role-body text-ink pointer-coarse:text-field";

  return (
    <form
      className="mt-3 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !save.isPending) save.mutate();
      }}
    >
      <div className="space-y-1">
        <label htmlFor={toId} className="block text-role-label text-ink-2">
          {t("chat.action.send.to")}
        </label>
        <input
          id={toId}
          value={to}
          onChange={(event) => setTo(event.target.value)}
          autoComplete="off"
          className={`${field} min-h-11`}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={subjectId} className="block text-role-label text-ink-2">
          {t("chat.action.send.subject")}
        </label>
        <input
          id={subjectId}
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          className={`${field} min-h-11`}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={bodyId} className="block text-role-label text-ink-2">
          {t("chat.action.send.body")}
        </label>
        <textarea
          id={bodyId}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={8}
          className={`${field} resize-y`}
        />
      </div>
      {save.isError && (
        <p role="alert" className="text-role-label text-state-danger-ink">
          {t("chat.action.editFailed")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!valid}>
          {t("chat.action.saveEdit")}
        </Button>
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={onDone}>
          {t("chat.action.cancelEdit")}
        </Button>
      </div>
    </form>
  );
}

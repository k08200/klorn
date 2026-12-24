"use client";

// The chat's mail clean-up card (docs/design/mail-cleanup-actions.md, PR6).
// The assistant only proposes: nothing moves, blocks or unsubscribes until the
// user presses Confirm here (lib/chat-mail-card.ts). The undo card restores the
// user's own last clean-up with one press (decision 6).

import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Envelope, UndoAnswer } from "../app/email/_v2/mail-cleanup-model";
import { errorCodeOf } from "../app/email/_v2/mail-cleanup-model";
import { apiFetch } from "../lib/api";
import {
  BLOCK_MODE_KEYS,
  type MailActionCard as Card,
  type CardMessage,
  type ChatConfirmAnswer,
  CONFIRM_KEYS,
  cardExpired,
  chatPlanCancelPath,
  chatPlanConfirmRequest,
  chatPlanErrorKey,
  chatUndoPath,
  confirmMessage,
  isDangerKind,
  isFinalRefusal,
  type MailPlanCard,
  type MailUndoCard,
  TITLE_KEYS,
  UNDO_LINE_KEYS,
} from "../lib/chat-mail-card";
import { useT } from "../lib/i18n";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import Button from "./ui/button";

const SAMPLE_ROWS = 3;
const TOP_SENDER_ROWS = 3;

type Phase =
  | { at: "idle" }
  | { at: "busy"; button: "confirm" | "cancel" }
  | { at: "done"; message: CardMessage }
  /** `final`: the card can't be used again (used, cancelled, expired, gone). */
  | { at: "error"; message: CardMessage; final: boolean };

/** Expired once `expiresAt` passes, re-rendering at that moment. */
function useExpired(card: Card): boolean {
  const [expired, setExpired] = useState(() => cardExpired(card, Date.now()));
  useEffect(() => {
    if (expired) return;
    const at = Date.parse(card.type === "plan" ? card.expiresAt : card.undoExpiresAt);
    // Timers past ~24 days overflow; an undo card that far out stays live.
    const wait = Math.min(at - Date.now(), 2 ** 31 - 1);
    const timer = setTimeout(() => setExpired(true), Math.max(0, wait));
    return () => clearTimeout(timer);
  }, [card, expired]);
  return expired;
}

/** Whether the buttons stay: idle, busy, or a refusal the user can retry. */
function actionable(phase: Phase): boolean {
  return phase.at === "idle" || phase.at === "busy" || (phase.at === "error" && !phase.final);
}

function refused(err: unknown, scope: string): Phase {
  const code = errorCodeOf(err);
  captureClientError(err, { scope, code });
  return {
    at: "error",
    message: { key: chatPlanErrorKey(code), vars: {} },
    final: isFinalRefusal(code),
  };
}

/** One request at a time, set before the first await (a double click sends once). */
function useSingleFlight(): (run: () => Promise<void>) => void {
  const busy = useRef(false);
  return (run) => {
    if (busy.current) return;
    busy.current = true;
    void run().finally(() => {
      busy.current = false;
    });
  };
}

function Frame({ children }: { children: ReactNode }) {
  const { t } = useT();
  return (
    <div className="mt-2 rounded-card border border-line/70 bg-surface-panel p-3 text-role-body shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      <span className="inline-flex rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-accent-deep ring-1 ring-inset ring-accent/20">
        {t("chatMail.badge")}
      </span>
      {children}
    </div>
  );
}

function Outcome({ phase }: { phase: Phase }) {
  const { t } = useT();
  if (phase.at === "done") {
    return (
      <p className="mt-2 text-state-ok-ink" role="status">
        {t(phase.message.key, phase.message.vars)}
      </p>
    );
  }
  if (phase.at === "error") {
    return (
      <p className="mt-2 text-state-danger-ink" role="alert">
        {t(phase.message.key, phase.message.vars)}
      </p>
    );
  }
  return null;
}

function PlanDetails({ card }: { card: MailPlanCard }) {
  const { t } = useT();
  if (card.block) {
    return (
      <>
        <p className="mt-0.5 text-ink-mid">{t(BLOCK_MODE_KEYS[card.block.mode])}</p>
        <p className="mt-0.5 text-ink-mid">
          {card.block.applyToExisting && card.count > 0
            ? t("chatMail.block.existing", { count: String(card.count) })
            : t("chatMail.block.keep")}
          {card.block.truncated && ` ${t("chatMail.block.truncated")}`}
        </p>
      </>
    );
  }
  if (card.unsubscribe) {
    const extra = card.unsubscribe.needsConfirmation.length;
    return (
      <>
        <ul className="mt-1 list-disc pl-5 text-ink-mid">
          {card.unsubscribe.senders.map((s) => (
            <li key={`${s.account ?? ""}:${s.sender}`} className="[overflow-wrap:anywhere]">
              {s.sender}
            </li>
          ))}
        </ul>
        {card.unsubscribe.alsoArchive && (
          <p className="mt-0.5 text-ink-mid">{t("chatMail.unsubscribe.alsoArchive")}</p>
        )}
        {extra > 0 && (
          <p className="mt-0.5 text-ink-mid">
            {t("chatMail.unsubscribe.needsConfirmation", { count: String(extra) })}
          </p>
        )}
      </>
    );
  }
  const senders = card.topSenders.slice(0, TOP_SENDER_ROWS);
  const sample = card.sample.slice(0, SAMPLE_ROWS);
  return (
    <>
      {senders.length > 0 && (
        <p className="mt-0.5 text-ink-mid [overflow-wrap:anywhere]">
          {t("mailClean.review.topSenders")}:{" "}
          {senders.map((s) => `${s.address} (${s.count})`).join(", ")}
        </p>
      )}
      {sample.length > 0 && (
        <>
          <p className="mt-1 text-role-caption text-ink-mid">{t("mailClean.review.sample")}</p>
          <ul className="list-disc pl-5 text-ink-mid">
            {sample.map((m) => (
              <li key={m.id} className="truncate">
                {m.subject || m.from}
              </li>
            ))}
          </ul>
        </>
      )}
      {card.kind !== "not_spam" && (
        <p className="mt-0.5 text-role-caption text-ink-mid">{t("mailClean.review.starred")}</p>
      )}
    </>
  );
}

function PlanCard({ card, onAskAgain }: { card: MailPlanCard; onAskAgain?: () => void }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const expired = useExpired(card);
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const once = useSingleFlight();

  const confirm = async () => {
    setPhase({ at: "busy", button: "confirm" });
    try {
      const request = chatPlanConfirmRequest(card);
      const res = await apiFetch<Envelope<ChatConfirmAnswer>>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      if (!res.data) throw new Error("empty result");
      setPhase({ at: "done", message: confirmMessage(res.data) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
    } catch (err) {
      setPhase(refused(err, "chat.mail-card.confirm"));
    }
  };

  const cancel = async () => {
    setPhase({ at: "busy", button: "cancel" });
    try {
      await apiFetch(chatPlanCancelPath(card.planId), { method: "POST" });
      setPhase({ at: "done", message: { key: "chatMail.cancelled", vars: {} } });
    } catch (err) {
      setPhase(refused(err, "chat.mail-card.cancel"));
    }
  };

  const title = t(TITLE_KEYS[card.kind], {
    count: String(card.count),
    value: card.block?.value ?? "",
  });
  return (
    <Frame>
      <p className="mt-1.5 font-medium text-ink">{title}</p>
      {card.accounts.length > 0 && (
        <p className="mt-0.5 text-ink-mid [overflow-wrap:anywhere]">
          {t("chatMail.accounts", { list: card.accounts.join(", ") })}
        </p>
      )}
      <PlanDetails card={card} />
      <p className="mt-1 text-role-caption text-ink-mid">
        {card.undoable ? t("chatMail.undoNote") : t("chatMail.noUndo")}
      </p>
      {expired && actionable(phase) ? (
        <div className="mt-2">
          <p className="text-ink-mid" role="status">
            {t("chatMail.expired")}
          </p>
          {onAskAgain && (
            <Button size="lg" variant="secondary" className="mt-2" onClick={onAskAgain}>
              {t("chatMail.askAgain")}
            </Button>
          )}
        </div>
      ) : (
        actionable(phase) && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              size="lg"
              variant={isDangerKind(card.kind) ? "danger" : "primary"}
              loading={phase.at === "busy" && phase.button === "confirm"}
              disabled={phase.at === "busy"}
              onClick={() => once(confirm)}
            >
              {t(CONFIRM_KEYS[card.kind], { count: String(card.count) })}
            </Button>
            <Button
              size="lg"
              variant="ghost"
              loading={phase.at === "busy" && phase.button === "cancel"}
              disabled={phase.at === "busy"}
              onClick={() => once(cancel)}
            >
              {t("chatMail.cancel")}
            </Button>
          </div>
        )
      )}
      <div aria-live="polite">
        <Outcome phase={phase} />
      </div>
    </Frame>
  );
}

function UndoCard({ card }: { card: MailUndoCard }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const expired = useExpired(card);
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const once = useSingleFlight();

  const restore = async () => {
    setPhase({ at: "busy", button: "confirm" });
    try {
      const res = await apiFetch<Envelope<UndoAnswer>>(chatUndoPath(card.batchId), {
        method: "POST",
      });
      const running = !!res.data && "status" in res.data;
      setPhase({
        at: "done",
        message: { key: running ? "mailClean.restoring" : "chatMail.undo.done", vars: {} },
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
    } catch (err) {
      setPhase(refused(err, "chat.mail-card.undo"));
    }
  };

  return (
    <Frame>
      <p className="mt-1.5 font-medium text-ink">{t("chatMail.undo.title")}</p>
      <p className="mt-0.5 text-ink-mid">
        {t(UNDO_LINE_KEYS[card.action], { count: String(card.count) })}
      </p>
      {expired && actionable(phase) ? (
        <p className="mt-2 text-ink-mid" role="status">
          {t("mailClean.error.undoExpired")}
        </p>
      ) : (
        actionable(phase) && (
          <div className="mt-2">
            <Button
              size="lg"
              variant="primary"
              loading={phase.at === "busy"}
              onClick={() => once(restore)}
            >
              {t("chatMail.undo.action")}
            </Button>
          </div>
        )
      )}
      <div aria-live="polite">
        <Outcome phase={phase} />
      </div>
    </Frame>
  );
}

interface MailActionCardProps {
  card: Card;
  /** Sends the request that made this card once more; offered when a plan expired. */
  onAskAgain?: () => void;
}

export default function MailActionCard({ card, onAskAgain }: MailActionCardProps) {
  return card.type === "plan" ? (
    <PlanCard card={card} onAskAgain={onAskAgain} />
  ) : (
    <UndoCard card={card} />
  );
}

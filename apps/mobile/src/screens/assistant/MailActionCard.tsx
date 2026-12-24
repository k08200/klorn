/**
 * The chat's mail clean-up card: what the assistant proposes, and the one
 * button that runs it (mail-card-model.ts). It says how many mails, from which
 * account and whom, and whether it can be taken back, before anything happens.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { isApiError } from "../../api/client";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess } from "../../platform/haptics";
import {
  BLOCK_MODE_KEYS,
  CONFIRM_KEYS,
  cardDeadline,
  cardExpired,
  confirmOutcome,
  doneLine,
  isDangerKind,
  type Line,
  type MailCard,
  type MailPlanCard,
  type Outcome,
  refusalOf,
  titleOf,
  undoNoteOf,
  undoOutcome,
} from "./mail-card-model";
// The danger button and the card's surface (see EventDraftCard.tsx on cold starts).
import "../../ui/sheet.css";
import "../calendar/calendar.css";
import "./mail-card.css";

const ROWS = 3;

type Phase =
  | { at: "idle" }
  | { at: "busy" }
  | { at: "done"; outcome: Outcome }
  /** `final`: the card cannot be used again. */
  | { at: "refused"; outcome: Outcome; final: boolean };

function useLine() {
  const { t, tn } = useI18n();
  return (line: Line) =>
    "plural" in line ? tn(line.plural, line.count, line.params) : t(line.key, line.params);
}

/**
 * True once the card's time is up, re-rendering at that moment. It says nothing
 * about whether the card was used: a card that ran before the app was left looks
 * the same here, so the text must not claim that nothing changed.
 */
function useExpired(card: MailCard): boolean {
  const [expired, setExpired] = useState(() => cardExpired(card, Date.now()));
  useEffect(() => {
    if (expired) return;
    // Timers past ~24 days overflow; an undo card that far out stays usable.
    const wait = Math.min(cardDeadline(card) - Date.now(), 2 ** 31 - 1);
    const timer = setTimeout(() => setExpired(cardExpired(card, Date.now())), Math.max(0, wait));
    return () => clearTimeout(timer);
  }, [card, expired]);
  return expired;
}

/** One request at a time (a double tap sends once), and what came of it. */
function useCardAction() {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const busy = useRef(false);
  const run = async (action: () => Promise<Outcome>, kind: "run" | "cancel" = "run") => {
    if (busy.current) return;
    busy.current = true;
    setPhase({ at: "busy" });
    try {
      const outcome = await action();
      if (!outcome.problem) hapticSuccess();
      setPhase({ at: "done", outcome });
    } catch (err) {
      const refusal = refusalOf(isApiError(err) ? err.serverCode : null, kind);
      setPhase({
        at: "refused",
        outcome: { lines: [{ key: refusal.key }], problem: true },
        final: refusal.final,
      });
    } finally {
      busy.current = false;
      // After a failure too: part of it may have run.
      void queryClient.invalidateQueries({ queryKey: ["mail"] });
    }
  };
  const usable =
    phase.at === "idle" || phase.at === "busy" || (phase.at === "refused" && !phase.final);
  return { phase, run, usable };
}

function Result({ phase }: { phase: Phase }) {
  const say = useLine();
  if (phase.at !== "done" && phase.at !== "refused") return null;
  const { lines, problem } = phase.outcome;
  return (
    <p className={problem ? "form-error" : "mail-card__done"} role={problem ? "alert" : "status"}>
      {lines.map(say).join(" ")}
    </p>
  );
}

function PlanFacts({ card }: { card: MailPlanCard }) {
  const { t, tn } = useI18n();
  if (card.block) {
    return (
      <>
        <p>{t(BLOCK_MODE_KEYS[card.block.mode])}</p>
        <p>
          {card.block.applyToExisting && card.count > 0
            ? tn("assistant.mailCard.block.existing", card.count)
            : t("assistant.mailCard.block.keep")}
          {card.block.truncated ? ` ${t("assistant.mailCard.block.truncated")}` : null}
        </p>
      </>
    );
  }
  if (card.unsubscribe) {
    return (
      <>
        <ul>
          {card.unsubscribe.senders.map((sender) => (
            <li key={sender}>{sender}</li>
          ))}
        </ul>
        {card.unsubscribe.alsoArchive ? (
          <p>{t("assistant.mailCard.unsubscribe.alsoArchive")}</p>
        ) : null}
        {card.unsubscribe.needsConfirmation > 0 ? (
          <p>{tn("assistant.mailCard.unsubscribe.others", card.unsubscribe.needsConfirmation)}</p>
        ) : null}
      </>
    );
  }
  return (
    <>
      {card.topSenders.length > 0 ? (
        <p>
          {t("assistant.mailCard.topSenders", {
            list: card.topSenders
              .slice(0, ROWS)
              .map((s) => `${s.address} (${s.count})`)
              .join(", "),
          })}
        </p>
      ) : null}
      {card.sample.length > 0 ? (
        <ul>
          {card.sample.slice(0, ROWS).map((m) => (
            <li key={m.id} className="mail-card__subject">
              {m.subject || m.from}
            </li>
          ))}
        </ul>
      ) : null}
      {card.kind === "not_spam" ? null : <p>{t("assistant.mailCard.starred")}</p>}
    </>
  );
}

function PlanCard({ card, onAskAgain }: { card: MailPlanCard; onAskAgain?: () => void }) {
  const { t } = useI18n();
  const say = useLine();
  const expired = useExpired(card);
  const { phase, run, usable } = useCardAction();
  const busy = phase.at === "busy";
  const confirm = () =>
    run(async () =>
      confirmOutcome(
        (await getServices().ep.assistant.confirmMailPlan(card.planId, card.idsHash)).data,
      ),
    );
  const cancel = () =>
    run(async () => {
      await getServices().ep.assistant.cancelMailPlan(card.planId);
      return { lines: [{ key: "assistant.mailCard.cancelled" }], problem: false };
    }, "cancel");
  return (
    <section className="event-draft mail-card" aria-label={t("assistant.mailCard.label")}>
      <span className="event-draft__title">{say(titleOf(card))}</span>
      <div className="mail-card__facts">
        {card.accounts.length > 0 ? (
          <p>{t("assistant.mailCard.accounts", { list: card.accounts.join(", ") })}</p>
        ) : null}
        <PlanFacts card={card} />
      </div>
      <Result phase={phase} />
      {usable && expired && !busy ? (
        <>
          <p className="event-draft__fine" role="status">
            {t("assistant.mailCard.expired")}
          </p>
          {onAskAgain ? (
            <div className="mail-card__actions">
              <button type="button" className="button button--quiet" onClick={onAskAgain}>
                {t("assistant.mailCard.askAgain")}
              </button>
            </div>
          ) : null}
        </>
      ) : usable ? (
        <>
          <p className="event-draft__fine">{t(undoNoteOf(card.kind))}</p>
          <div className="mail-card__actions">
            <button
              type="button"
              className={`button ${isDangerKind(card.kind) ? "button--danger" : "button--primary"}`}
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy ? t("assistant.mailCard.working") : t(CONFIRM_KEYS[card.kind])}
            </button>
            <button
              type="button"
              className="button button--quiet"
              disabled={busy}
              onClick={() => void cancel()}
            >
              {t("assistant.mailCard.cancel")}
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

function UndoCard({ card }: { card: Extract<MailCard, { type: "undo" }> }) {
  const { t } = useI18n();
  const say = useLine();
  const expired = useExpired(card);
  const { phase, run, usable } = useCardAction();
  const busy = phase.at === "busy";
  const restore = () =>
    run(async () =>
      undoOutcome((await getServices().ep.assistant.undoMailBatch(card.batchId)).data),
    );
  return (
    <section className="event-draft mail-card" aria-label={t("assistant.mailCard.label")}>
      <span className="event-draft__title">{t("assistant.mailCard.undo.title")}</span>
      <div className="mail-card__facts">
        <p>{say(doneLine(card.action, card.count))}</p>
      </div>
      <Result phase={phase} />
      {usable && expired && !busy ? (
        <p className="event-draft__fine" role="status">
          {t("assistant.mailCard.undo.expired")}
        </p>
      ) : usable ? (
        <div className="mail-card__actions">
          <button
            type="button"
            className="button button--primary"
            disabled={busy}
            onClick={() => void restore()}
          >
            {busy ? t("assistant.mailCard.working") : t("assistant.mailCard.undo.action")}
          </button>
        </div>
      ) : null}
    </section>
  );
}

export function MailActionCard({
  card,
  onAskAgain,
}: {
  card: MailCard;
  /** Sends the question that made this card once more; offered when it expired. */
  onAskAgain?: () => void;
}) {
  return card.type === "plan" ? (
    <PlanCard card={card} onAskAgain={onAskAgain} />
  ) : (
    <UndoCard card={card} />
  );
}

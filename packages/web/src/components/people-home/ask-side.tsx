"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { pendingActionIdsOf } from "../../lib/chat-action-model";
import type { AssistantContext } from "../../lib/chat-context";
import { useChatFeatures } from "../../lib/chat-features";
import { useT } from "../../lib/i18n";
import { splitLead } from "../../lib/people-home";
import { PHONE_QUERY } from "../../lib/shell-v3";
import { useAssistantPanel } from "../../lib/use-assistant-panel";
import { useAutosizeTextarea } from "../../lib/use-autosize-textarea";
import { useMediaQuery } from "../../lib/use-media-query";
import { COMPOSER_MAX_LENGTH } from "../assistant/composer";
import { AssistantMessage, UserMessage } from "../assistant/message";
import { LiveStepTrace } from "../assistant/step-trace";
import { type OpenMail, OpenMailContext } from "../chat-action-cards";
import { Icon, Icons } from "../icons";
import { useRightPanel } from "../shell-v3/right-panel";
import { AskBar } from "./ask-bar";

/** Between "Back" and the question under it, and between a card and the question bar. */
const GAP = 8;
/** About six lines of a question are seen at once; a longer one scrolls in its field. */
const ASK_MAX_HEIGHT = 164;

function scrollPane(of: Element): HTMLElement | null {
  let pane = of.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  return pane;
}

/**
 * Keeps a prepared mail's buttons clear above the question bar, which stays at
 * the pane's end. The question moves up for it: what is about to be sent, and a
 * warning about it, must never wait under the bar.
 */
function revealSend(talk: Element) {
  const send = [...talk.querySelectorAll(".chat-send")].at(-1);
  const card = send?.closest("article");
  const pane = card && scrollPane(card);
  if (!card || !pane) return;
  const bar = talk.parentElement?.querySelector(".ph-ask");
  const end =
    bar && getComputedStyle(bar).position === "sticky"
      ? bar.getBoundingClientRect().top - GAP
      : pane.getBoundingClientRect().bottom -
        Number.parseFloat(getComputedStyle(pane).paddingBottom);
  const under = card.getBoundingClientRect().bottom + 1 - end;
  if (under > 0) pane.scrollTop += under;
}

/**
 * Brings the newest question under "Back". Only the pane that scrolls moves:
 * scrollIntoView() would push the whole frame up with it.
 */
function scrollUnder(back: Element | null, target: Element) {
  const pane = scrollPane(target);
  if (!pane) return;
  const room = pane.getBoundingClientRect().top + (back?.getBoundingClientRect().height ?? 0) + GAP;
  pane.scrollTop += target.getBoundingClientRect().top - room;
}

interface AskSideProps {
  /** What the question is about, sent with it. */
  context: AssistantContext | null;
  /** The open mail's account, once known: a card that leaves from another says so. */
  openMail?: OpenMail | null;
  label: string;
  chips: readonly string[];
  /** Offered beside an answer: a click acts, nothing is asked. */
  after?: { label: string; busy: boolean; onClick: () => void };
  /** The conversation covers the sheet's own content, or gave it back. */
  onAsking?: (asking: boolean) => void;
  children: ReactNode;
}

/**
 * The right side of Home (founder design v10, picture 4): the sheet's own
 * content, and in its place the conversation once something is asked, with the
 * mail still open beside it. What was being written stays as it was.
 *
 * The conversation is the Assistant's own: the same store, history and cards.
 * Where the panel is open, on a phone, or without CHAT_PANEL_V2, a question goes
 * to the Assistant as before.
 */
export function AskSide({ children, onAsking, ...ask }: AskSideProps) {
  const { features, loading } = useChatFeatures();
  const phone = useMediaQuery(PHONE_QUERY);
  const panelOpen = useRightPanel()?.open === true;
  const here = !loading && !phone && !panelOpen && features.panelV2;
  const [asking, setAsking] = useState(false);

  // The conversation goes on in the panel; the sheet has its content back.
  useEffect(() => {
    if (!here) setAsking(false);
  }, [here]);

  const notify = useRef(onAsking);
  notify.current = onAsking;
  useEffect(() => {
    if (!asking) return;
    notify.current?.(true);
    return () => notify.current?.(false);
  }, [asking]);

  // The content sits at one place in the tree, so a reply being written stays.
  return (
    <>
      <div className="ph-answer-main" hidden={here && asking}>
        {children}
      </div>
      {here ? (
        <AskHere {...ask} asking={asking} setAsking={setAsking} />
      ) : (
        <AskBar context={ask.context} label={ask.label} chips={ask.chips} />
      )}
    </>
  );
}

function AskHere({
  context,
  openMail = null,
  label,
  chips,
  after,
  asking,
  setAsking,
}: Omit<AskSideProps, "children" | "onAsking"> & {
  asking: boolean;
  setAsking: (asking: boolean) => void;
}) {
  const { t } = useT();
  const { features } = useChatFeatures();
  const chat = useAssistantPanel({ enabled: asking, features, context });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutosizeTextarea(inputRef, chat.input, ASK_MAX_HEIGHT);
  const talkRef = useRef<HTMLElement>(null);

  const visible = asking ? chat.messages.filter((m) => m.role !== "SYSTEM") : [];
  const last = visible.at(-1);
  const lastQuestion = [...visible].reverse().find((m) => m.role === "USER")?.content;
  const answered = asking && !chat.busyHere && last?.role === "ASSISTANT";

  const growth = `${asking}:${visible.length}:${chat.pendingText ?? ""}:${answered}`;
  // The newest question comes to the top, its answer under it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the conversation as it grows
  useEffect(() => {
    const questions = talkRef.current?.querySelectorAll(".ph-asked");
    const newest = questions?.item(questions.length - 1);
    if (newest) scrollUnder(talkRef.current?.querySelector(".ph-ghost") ?? null, newest);
    if (talkRef.current) revealSend(talkRef.current);
  }, [growth]);

  // The card comes after its answer, and grows once its accounts are read; the
  // question bar grows with what is typed.
  useEffect(() => {
    const talk = talkRef.current;
    if (!asking || !talk) return;
    const grown = new ResizeObserver(() => revealSend(talk));
    grown.observe(talk);
    const bar = talk.parentElement?.querySelector(".ph-ask");
    if (bar) grown.observe(bar);
    return () => grown.disconnect();
  }, [asking]);

  const ask = (text: string) => {
    if (!text.trim() || chat.busyHere) return;
    const draft = chat.input;
    if (asking) chat.send(text);
    else {
      chat.sendNew(text);
      setAsking(true);
    }
    // A suggestion does not cost the words being typed.
    if (draft.trim() && draft.trim() !== text.trim()) chat.setInput(draft);
    inputRef.current?.focus({ preventScroll: true });
  };
  const draftReady = answered && last !== undefined && pendingActionIdsOf(last.metadata).length > 0;
  const shown = draftReady ? [t("peopleHome.ask.softer"), t("peopleHome.ask.shorter")] : chips;

  return (
    <>
      {asking && (
        <section
          ref={talkRef}
          aria-label={t("peopleHome.ask.talk")}
          className="ph-answer-main ph-talk"
          data-testid="people-talk"
        >
          <button type="button" onClick={() => setAsking(false)} className="ph-ghost focus-ring">
            <Icon icon={Icons.back} size={16} />
            {t("peopleHome.back")}
          </button>
          <OpenMailContext value={openMail}>
            {visible.map((message, index) =>
              message.role === "USER" ? (
                <UserMessage key={message.id} text={message.content} start />
              ) : (
                <AssistantMessage
                  key={message.id}
                  message={message}
                  conversationId={chat.activeId}
                  capCode={chat.capCodeFor(message)}
                  editableDrafts={features.draftEdit}
                  lead={index === visible.length - 1 ? splitLead(message.content) : null}
                  onRetry={
                    !chat.busyHere && message.id === last?.id && lastQuestion
                      ? () => chat.send(lastQuestion)
                      : undefined
                  }
                  onAskAgain={
                    !chat.busyHere && lastQuestion ? () => chat.send(lastQuestion) : undefined
                  }
                />
              ),
            )}
          </OpenMailContext>
          {chat.pendingText && <UserMessage text={chat.pendingText} start />}
          {chat.liveTurn ? (
            <div aria-busy="true">
              <LiveStepTrace
                steps={chat.liveTurn.steps}
                lastActivityAt={chat.liveTurn.lastActivityAt}
                reconnecting={chat.liveTurn.phase === "reconnecting"}
              />
            </div>
          ) : (
            chat.busyHere && (
              <p role="status" className="ph-why">
                {t("chat.thinking")}
              </p>
            )
          )}
          {chat.sendFailed && (
            <p role="alert" className="ph-send-error">
              {t("chat.sendFailed")}
            </p>
          )}
        </section>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {answered ? t("chat.panel.answerReady") : ""}
      </p>
      <form
        className="ph-ask"
        onSubmit={(event) => {
          event.preventDefault();
          ask(chat.input);
        }}
      >
        <Icon icon={Icons.assistant} size={20} className="shrink-0 text-nav-assistant" />
        <textarea
          ref={inputRef}
          rows={1}
          className="ph-ask-main ph-ask-input"
          aria-label={asking ? t("peopleHome.ask.more") : label}
          placeholder={asking ? t("peopleHome.ask.more") : label}
          maxLength={COMPOSER_MAX_LENGTH}
          autoComplete="off"
          value={chat.input}
          onChange={(event) => chat.setInput(event.target.value)}
          onKeyDown={(event) => {
            // The Enter that ends a Hangul syllable is not a question yet.
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              ask(chat.input);
            }
            if (event.key === "Escape" && asking && !event.nativeEvent.isComposing) {
              event.preventDefault();
              setAsking(false);
            }
          }}
        />
        {chat.liveTurn && chat.canStop ? (
          <button
            type="button"
            onClick={chat.stop}
            disabled={chat.liveTurn.stopping}
            className="ph-ask-chip focus-ring"
          >
            {t("chat.panel.stop")}
          </button>
        ) : chat.input.trim() ? (
          <button type="submit" disabled={chat.busyHere} className="ph-ask-chip focus-ring">
            {t("peopleHome.ask.send")}
          </button>
        ) : (
          <span className="ph-ask-chips">
            {shown.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => ask(chip)}
                disabled={chat.busyHere}
                className="ph-ask-chip focus-ring"
              >
                {chip}
              </button>
            ))}
            {answered && after && (
              <button
                type="button"
                onClick={after.onClick}
                disabled={after.busy}
                className="ph-ask-chip focus-ring"
              >
                {after.label}
              </button>
            )}
          </span>
        )}
      </form>
    </>
  );
}

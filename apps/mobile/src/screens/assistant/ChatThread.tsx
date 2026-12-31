/**
 * The assistant thread (Assistant artboard, "대화"): resumes the latest
 * conversation, sends one turn at a time, and renders the assistant's event
 * drafts as confirm cards. Shared by the Assistant tab and the expanded
 * layout's side sheet (same query cache, so both show the same thread).
 *
 * Chat only ever drafts (agentcore/chat-engine.ts): an event is written by the
 * card's Save alone, mail is cleaned up by the card's own button alone, and mail
 * is sent only through the confirm sheet of its own card (SendCards.tsx).
 */
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { isTasteUsed } from "../../api/client";
import { qk, useMe } from "../../api/queries";
import { hk, useChatMessages, useConversations } from "../../api/queries-hub";
import { type ChatMessageWire, createDraftOf } from "../../api/wire";
import { getServices } from "../../app/services";
import { CHAT_HISTORY, CHAT_SEND } from "../../config";
import { useI18n } from "../../i18n/I18nProvider";
import { useSpeechInput } from "../../platform/speech";
import { Icon } from "../../ui/Icon";
import { PlansLink } from "../../ui/PlansLink";
import { ProblemState, SkeletonRows } from "../../ui/StateView";
import { EventDraftCard } from "../calendar/EventDraftCard";
import { isKnownZone } from "../today/model";
import { ChatHistorySheet } from "./ChatHistorySheet";
import { onAssistantRequest, takeAssistantRequest } from "./handoff";
import { MailActionCard } from "./MailActionCard";
import { readMailCard } from "./mail-card-model";
import { type ChatCapNotice, capNoticeOf, chatCapNotice, visibleMessages } from "./model";
import { SendCards } from "./SendCards";
import { pendingActionIdsOf } from "./send-card-model";

const CHIPS = ["assistant.chip.urgent", "assistant.chip.receipts", "assistant.chip.week"] as const;

function SparkAvatar() {
  return (
    <span className="chat-avatar" aria-hidden="true">
      <Icon name="assistant" size={15} strokeWidth={2} />
    </span>
  );
}

function Message({
  message,
  conversationId,
  zone,
  cap,
  onAskAgain,
  onDecide,
  onNavigate,
}: {
  message: ChatMessageWire;
  conversationId: string | null;
  zone: string;
  /** This reply is the server's allowance-reached text: say it in the app's language. */
  cap: ChatCapNotice | null;
  /** Sends the question this reply answered once more (an expired clean-up card). */
  onAskAgain?: () => void;
  /** The user is about to send a prepared mail from this conversation: stay on it. */
  onDecide?: () => void;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  if (message.role === "USER") {
    return <p className="chat-bubble selectable">{message.content}</p>;
  }
  const draft = createDraftOf(message.metadata?.eventDraft);
  const mailCard = readMailCard(message.metadata?.mailActionDraft);
  const sendIds = CHAT_SEND ? pendingActionIdsOf(message.metadata) : [];
  return (
    <div className="chat-reply">
      <SparkAvatar />
      <div className="chat-reply__body">
        {cap ? (
          <p className="chat-reply__text selectable">
            {t(cap.key)}
            {cap.plans ? (
              <>
                {" "}
                <PlansLink onNavigate={onNavigate} />
              </>
            ) : null}
          </p>
        ) : (
          <p className="chat-reply__text selectable">{message.content}</p>
        )}
        {draft ? <EventDraftCard draft={draft} zone={zone} onNavigate={onNavigate} /> : null}
        {mailCard ? <MailActionCard card={mailCard} onAskAgain={onAskAgain} /> : null}
        {conversationId && sendIds.length > 0 ? (
          <SendCards
            conversationId={conversationId}
            ids={sendIds}
            onDecide={onDecide}
            onNavigate={onNavigate}
          />
        ) : null}
        {message.metadata?.turnError && !cap ? (
          <p className="chat-reply__error">{t("assistant.chat.turnError")}</p>
        ) : null}
      </div>
    </div>
  );
}

export function ChatThread({
  variant = "page",
  newChat = false,
  historyOpen = false,
  onHistory,
  onNavigate,
}: {
  variant?: "page" | "sheet";
  /** Start a new conversation instead of resuming the latest one. */
  newChat?: boolean;
  /** The list of earlier conversations is open; the host owns the button on a page. */
  historyOpen?: boolean;
  onHistory?: (open: boolean) => void;
  /** Runs when a link in the thread (See plans) is followed; the side sheet closes itself with it. */
  onNavigate?: () => void;
}) {
  const { t, intlTag } = useI18n();
  const queryClient = useQueryClient();
  const me = useMe();
  const tz = me.data?.timezone;
  const zone = isKnownZone(tz) ? tz : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const conversations = useConversations();
  // undefined = resume the latest conversation; null = a new one (created on first send).
  const [chosen, setChosen] = useState<string | null | undefined>(newChat ? null : undefined);
  const activeId = chosen === undefined ? (conversations.data?.[0]?.id ?? null) : chosen;
  const messages = useChatMessages(activeId);
  const [input, setInput] = useState("");
  const [contextEmailId, setContextEmailId] = useState<string | null>(null);
  // The turn being answered, and the conversation it belongs to: another one can
  // be opened meanwhile, and must not show it.
  const [turn, setTurn] = useState<{ text: string; id: string | null } | null>(null);
  const pending = turn && turn.id === activeId ? turn.text : null;
  const [failedIn, setFailedIn] = useState<{ id: string | null; tasteUsed: boolean } | null>(null);
  const failed = failedIn !== null && failedIn.id === activeId;
  // Replies that stopped at the daily allowance in this session, by the server's
  // reply text: the fallback for a server that stores no code on the message.
  const [capped, setCapped] = useState<ReadonlyMap<string, ChatCapNotice>>(new Map());
  const scroll = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  const voice = useSpeechInput(intlTag, (text) =>
    setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text)),
  );

  // Another screen asked the assistant something: put it in the composer.
  useEffect(() => {
    const take = () => {
      const request = takeAssistantRequest();
      if (!request) return;
      setInput(request.text);
      setContextEmailId(request.emailId ?? null);
      requestAnimationFrame(() => field.current?.focus());
    };
    take();
    return onAssistantRequest(take);
  }, []);

  const shown = visibleMessages(messages.data ?? []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on new content only
  useEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, pending]);

  /** `fromBox`: the text is the composer's own. A chip or "Ask again" leaves the box as it is. */
  const send = async (raw: string, fromBox = false) => {
    const text = raw.trim();
    if (!text || turn) return;
    let id = activeId;
    setFailedIn(null);
    setTurn({ text, id });
    if (fromBox) setInput("");
    try {
      const { ep } = getServices();
      if (!id) {
        const created = await ep.assistant.createConversation();
        id = created.id;
        setTurn({ text, id });
        // Unless an earlier conversation was opened while this one was being made.
        setChosen((prev) => prev ?? created.id);
      }
      const answer = await ep.assistant.send(id, text, contextEmailId);
      const notice = chatCapNotice(answer.errorCode);
      if (notice) setCapped((prev) => new Map(prev).set(answer.reply, notice));
      setContextEmailId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: hk.messages(id) }),
        queryClient.invalidateQueries({ queryKey: hk.conversations }),
        queryClient.invalidateQueries({ queryKey: hk.chatActions(id) }),
        // A mail the reply prepared is on Approvals too.
        queryClient.invalidateQueries({ queryKey: qk.approvals }),
      ]);
    } catch (err) {
      // Never eat the user's words: back into the box.
      setInput((prev) => (prev.trim() ? prev : text));
      setFailedIn({ id, tasteUsed: isTasteUsed(err) });
    } finally {
      setTurn(null);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input, true);
  };

  const loading =
    conversations.isPending || (activeId !== null && messages.isPending && !messages.data);
  const loadFailed = conversations.isError && !conversations.data;

  return (
    <div className={`chat chat--${variant}`}>
      <div
        ref={scroll}
        className="chat__scroll"
        aria-live="polite"
        aria-busy={loading || undefined}
      >
        {variant === "page" ? null : (
          <div className="chat__tools">
            <button type="button" className="chat__new" onClick={() => setChosen(null)}>
              <Icon name="plus" size={16} strokeWidth={2} />
              {t("assistant.chat.new")}
            </button>
            {CHAT_HISTORY && onHistory ? (
              <button type="button" className="chat__new" onClick={() => onHistory(true)}>
                <Icon name="clock" size={16} strokeWidth={2} />
                {t("assistant.history.title")}
              </button>
            ) : null}
          </div>
        )}
        {loadFailed ? (
          <ProblemState kind="error" onRetry={() => void conversations.refetch()} compact />
        ) : messages.isError && !messages.data ? (
          <ProblemState kind="error" onRetry={() => void messages.refetch()} compact />
        ) : loading ? (
          <SkeletonRows rows={2} />
        ) : shown.length === 0 && !pending ? (
          <div className="chat-reply chat-reply--welcome">
            <SparkAvatar />
            <div className="chat-reply__body">
              <p className="chat-reply__text">{t("assistant.chat.welcome")}</p>
              <p className="chat-reply__hint">{t("assistant.chat.scope")}</p>
            </div>
          </div>
        ) : (
          shown.map((m, i) => {
            const question = shown
              .slice(0, i)
              .reverse()
              .find((q) => q.role === "USER")?.content;
            return (
              <Message
                key={m.id}
                message={m}
                conversationId={activeId}
                zone={zone}
                cap={capNoticeOf(m, capped)}
                onAskAgain={question ? () => void send(question) : undefined}
                onDecide={() => setChosen(activeId)}
                onNavigate={onNavigate}
              />
            );
          })
        )}
        {pending ? (
          <>
            <p className="chat-bubble chat-bubble--pending">{pending}</p>
            <div className="chat-reply" role="status">
              <SparkAvatar />
              <span className="chat-typing">
                <span />
                <span />
                <span />
                <span className="sr-only">{t("assistant.chat.thinking")}</span>
              </span>
            </div>
          </>
        ) : null}
        {failed ? (
          <p className="form-error" role="alert">
            {t(failedIn.tasteUsed ? "taste.questions" : "assistant.chat.sendFailed")}
          </p>
        ) : null}
      </div>
      <form className="chat-composer" aria-label={t("assistant.chat.composer")} onSubmit={onSubmit}>
        <div className="chat-composer__chips">
          {CHIPS.map((key) => (
            <button
              key={key}
              type="button"
              className="chat-composer__chip"
              disabled={!!turn}
              onClick={() => void send(t(key))}
            >
              {t(key)}
            </button>
          ))}
        </div>
        <div className="chat-composer__row">
          <label className="chat-composer__field">
            <span className="sr-only">{t("assistant.chat.message")}</span>
            <textarea
              ref={field}
              rows={1}
              value={input}
              maxLength={4000}
              placeholder={t("assistant.chat.placeholder")}
              enterKeyHint="send"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(input, true);
                }
              }}
            />
            {voice.supported ? (
              <button
                type="button"
                className="chat-composer__mic"
                aria-pressed={voice.listening}
                onClick={voice.toggle}
              >
                <Icon
                  name={voice.listening ? "stop" : "mic"}
                  size={20}
                  label={t(voice.listening ? "assistant.chat.voiceStop" : "assistant.chat.voice")}
                />
              </button>
            ) : null}
          </label>
          <button type="submit" className="chat-composer__send" disabled={!input.trim() || !!turn}>
            <Icon name="arrowUp" size={20} strokeWidth={2.2} label={t("assistant.chat.send")} />
          </button>
        </div>
        {contextEmailId ? (
          <span className="chat-composer__context">{t("assistant.chat.aboutMail")}</span>
        ) : null}
      </form>
      {CHAT_HISTORY && onHistory ? (
        <ChatHistorySheet
          open={historyOpen}
          activeId={activeId}
          onClose={() => onHistory(false)}
          onChoose={(id) => {
            setChosen(id);
            // The mail a question was about belongs to the thread it came with.
            if (id !== activeId) setContextEmailId(null);
          }}
        />
      ) : null}
    </div>
  );
}

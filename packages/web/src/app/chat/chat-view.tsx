"use client";

// Assistant chat — the user-facing conversational surface, scoped to Klorn
// data (mail / calendar / briefing) by the server-side chat engine. Calendar
// drafts render as confirm cards (EventDraftCard); the save stays on the
// Pro-gated POST /api/calendar. Mail clean-ups render as MailActionCard: the
// chat only proposes, the user's Confirm there runs it.

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChatHistory } from "../../components/assistant/history";
import { ChatActionCards } from "../../components/chat-action-cards";
import { ChatMarkdown } from "../../components/chat-markdown";
import { DailyCapLine } from "../../components/daily-cap-line";
import EventDraftCard from "../../components/event-draft-card";
import MailActionCard from "../../components/mail-action-card";
import ErrorAlert from "../../components/ui/error-alert";
import LoadingState from "../../components/ui/loading-state";
import { Sheet } from "../../components/ui/sheet";
import VoiceButton from "../../components/voice-button";
import { pendingActionIdsOf } from "../../lib/chat-action-model";
import { useChatFeatures } from "../../lib/chat-features";
import { readMailActionCard } from "../../lib/chat-mail-card";
import type { DailyCapCode } from "../../lib/daily-cap";
import { useT } from "../../lib/i18n";
import {
  type AssistantChatMessage as ChatMessage,
  useAssistantChat,
} from "../../lib/use-assistant-chat";
import { useAutosizeTextarea } from "../../lib/use-autosize-textarea";
import { useMediaQuery } from "../../lib/use-media-query";
import { useVisualViewport } from "../../lib/use-visual-viewport";

/** Below the rail step (globals.css, --breakpoint-rail): the phone shell. */
const PHONE_QUERY = "(width < 37.5rem)";
/** Room left between the composer and the top of the on-screen keyboard. */
const KEYBOARD_GAP_PX = 8;
/** The hub chat never measures shorter than this (a tiny window scrolls instead). */
const MIN_FILL_PX = 240;

/**
 * The hub chat's height: whatever <main> has left below the section's top,
 * measured, never assumed from the viewport (R15). The section used to be
 * `md:h-dvh`, but `100dvh` is not the room <main> has: the Windows app's
 * custom title bar takes 48px off the top (its bridge shortens `.h-dvh`, not
 * `md:h-dvh`), and from 768px to 839px the hub tab row sits above the
 * section. Either way the section outgrew <main>, the page scrolled, and the
 * composer slid under the bottom edge while the thread shrank to fit what was
 * left on screen. Undefined until measured (the class's fallback holds).
 */
function useFillMain(active: boolean, sectionRef: { current: HTMLElement | null }) {
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const section = sectionRef.current;
    const main = section?.closest("main");
    if (!active || !section || !main) {
      setHeight(undefined);
      return;
    }
    const measure = () => {
      const padBottom = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
      // The section's top inside <main>'s scrolled content, so a scrolled
      // <main> measures the same as an unscrolled one.
      const top =
        section.getBoundingClientRect().top -
        main.getBoundingClientRect().top -
        main.clientTop +
        main.scrollTop;
      const next = Math.max(MIN_FILL_PX, Math.floor(main.clientHeight - padBottom - top));
      setHeight((prev) => (prev === next ? prev : next));
    };
    measure();
    // <main> resizes with the window, the tab bar, the title bar and the
    // rail / sidebar switching over; nothing else above the section moves.
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [active, sectionRef]);
  return height;
}

/**
 * The hub chat on a phone (mobile redesign PR5): while the on-screen keyboard
 * is up, the page is capped at the top of the keyboard so the composer stays
 * in view (the keyboard shrinks only the visual viewport, so the page's own
 * height would leave the composer under it). Undefined otherwise.
 */
function useKeyboardCap(active: boolean, sectionRef: { current: HTMLElement | null }) {
  const keyboard = useVisualViewport(active);
  const [cap, setCap] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (!section || !keyboard || keyboard.bottomInset === 0) {
      setCap(undefined);
      return;
    }
    const visibleBottom = window.innerHeight - keyboard.bottomInset;
    const top = section.getBoundingClientRect().top;
    setCap(Math.max(0, Math.round(visibleBottom - top - KEYBOARD_GAP_PX)));
  }, [keyboard, sectionRef]);
  return cap;
}

// Suggestion labels resolve via t() inside the component.
const SUGGESTION_KEYS = [
  "chat.suggestion1",
  "chat.suggestion2",
  "chat.suggestion3",
  "chat.suggestion4",
];

/** The reader's own message. The legacy page keeps its classes byte for byte. */
const LEGACY_USER_BUBBLE =
  "max-w-[85%] rounded-card rounded-br-chip bg-slate-900 px-4 py-2.5 text-role-body text-slate-50 shadow-[0_1px_2px_rgba(15,23,42,0.16)]";
/** The header's New chat / Chats buttons: 44px tall on every pointer (WCAG 2.5.8). */
const HEADER_BUTTON =
  "focus-ring ease-strong inline-flex min-h-[44px] shrink-0 items-center rounded-control border border-line bg-surface-panel/70 px-3 text-role-label text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-40";
/** The hub tracks no unseen replies per chat (the dock's single dot covers it). */
const NO_IDS: readonly string[] = [];
const HUB_USER_BUBBLE =
  "max-w-[85%] rounded-card rounded-br-chip bg-accent-solid px-4 py-2.5 text-role-body text-accent-solid-ink";

/**
 * `hub` is the Assistant hub's Chat page (productization plan P7): the same
 * thread and composer, sized for the hub frame, with every string translated.
 * Without it this is the legacy /chat page, unchanged.
 */
export function ChatView({ hub = false }: { hub?: boolean }) {
  const { t } = useT();
  const {
    activeId,
    input,
    setInput,
    send,
    newChat,
    select,
    forget,
    runningIds,
    pendingText,
    sendError,
    capCodeFor,
    sending,
    busy,
    messages,
    messagesLoading,
  } = useAssistantChat();
  const threadEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const phone = useMediaQuery(PHONE_QUERY);
  const keyboardCap = useKeyboardCap(hub && phone, sectionRef);
  const fillHeight = useFillMain(hub, sectionRef);
  // Rename / Pin / Delete answer 404 while CHAT_PANEL_V2 is closed.
  const { features } = useChatFeatures(hub);
  const [chatsOpen, setChatsOpen] = useState(false);
  const chatsHeadingId = useId();
  useAutosizeTextarea(inputRef, input);

  // Keep the newest message in view as the thread grows, and on opening another chat.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on thread growth
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    threadEndRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "end" });
  }, [messages.length, pendingText, sending, activeId]);

  const sectionStyle =
    fillHeight === undefined && keyboardCap === undefined
      ? undefined
      : { height: fillHeight, maxHeight: keyboardCap };

  /** The Chats list (R14): beside the thread when there is room, else in a sheet. */
  const chatList = (inSheet: boolean) => (
    <ChatHistory
      activeId={activeId}
      runningIds={runningIds}
      unseenIds={NO_IDS}
      actions={features.panelV2}
      onSelect={(id) => {
        select(id);
        if (inSheet) setChatsOpen(false);
      }}
      onNewChat={() => {
        newChat();
        if (inSheet) setChatsOpen(false);
      }}
      onDeleted={forget}
    />
  );

  const column = (
    <>
      <div className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className={hub ? "text-role-page text-ink" : "text-role-page text-ink"}>
            {hub ? t("nav.v2.chat") : t("nav.assistant")}
          </h1>
          {/* The hub page's empty thread already says what to ask. */}
          {!hub && (
            <p className="mt-2 text-role-body text-ink-mid">
              Ask about your mail, calendar, and briefing
            </p>
          )}
        </div>
        {hub ? (
          // Beside the list (≥ 42rem of chat), its own New chat is the one.
          <div className="flex shrink-0 items-center gap-2 @2xl:hidden">
            <button
              type="button"
              onClick={() => setChatsOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={chatsOpen}
              className={HEADER_BUTTON}
            >
              {t("chat.sessions.title")}
            </button>
            <button
              type="button"
              onClick={newChat}
              disabled={!activeId || busy}
              className={HEADER_BUTTON}
            >
              {t("chat.newChat")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={newChat}
            disabled={!activeId || busy}
            className={`${HEADER_BUTTON} md:min-h-9`}
          >
            {t("chat.newChat")}
          </button>
        )}
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto pr-1" aria-live="polite">
        {messagesLoading ? (
          <LoadingState rows={3} rowHeight="h-12" label={t("chat.loadingConversation")} />
        ) : messages.length === 0 && !pendingText ? (
          <div className="mt-8 space-y-3">
            <p className="text-role-body text-ink-mid">{t("chat.emptyState")}</p>
            <ul className="space-y-2">
              {SUGGESTION_KEYS.map((key) => (
                <li key={key}>
                  <button
                    type="button"
                    onClick={() => send(t(key))}
                    className="focus-ring ease-strong row-wash min-h-[44px] w-full rounded-control border border-line bg-surface-panel/70 px-4 py-2.5 text-left text-role-body text-ink-muted shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:text-ink active:scale-[0.99]"
                  >
                    {t(key)}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            {messages.map((m) => (
              <MessageBubble
                key={m.id}
                message={m}
                hub={hub}
                capCode={capCodeFor(m)}
                conversationId={activeId}
              />
            ))}
            {pendingText && (
              <div className="flex justify-end transition duration-150 ease-strong starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
                <div className={hub ? HUB_USER_BUBBLE : LEGACY_USER_BUBBLE}>
                  <p className="whitespace-pre-wrap">{pendingText}</p>
                </div>
              </div>
            )}
            {sending && (
              <div role="status" className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="avatar-ring flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-role-caption font-semibold text-accent-solid-ink"
                >
                  K
                </span>
                <p className="text-role-body text-ink-mid">{t("chat.thinking")}</p>
              </div>
            )}
          </>
        )}
        {sendError && (
          <ErrorAlert title={hub ? t("assistantHub.error.title") : undefined}>
            {t("chat.sendFailed")}
          </ErrorAlert>
        )}
        <div ref={threadEndRef} />
      </div>

      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <div className="panel-elevated flex min-h-[44px] min-w-0 flex-1 items-end gap-2 rounded-control border border-line/70 bg-surface-panel px-3.5 py-2 transition duration-150 ease-out focus-within:border-accent-muted/70 focus-within:ring-2 focus-within:ring-accent/15">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder={t("chat.inputPlaceholder")}
            aria-label={hub ? t("today.ask.label") : "Message the assistant"}
            // Grows with its content (useAutosizeTextarea), then scrolls.
            // The hub's composer avoids iOS zoom-on-focus (16px on touch, P10).
            className={`min-w-0 flex-1 resize-none self-center bg-transparent py-0.5 text-role-body text-ink outline-none placeholder:text-ink-dim${
              hub ? " pointer-coarse:text-field max-rail:text-field" : ""
            }`}
          />
          <VoiceButton
            onTranscript={(text) =>
              setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
            }
          />
        </div>
        <button
          type="submit"
          disabled={!input.trim() || busy}
          className="focus-ring glow-primary ease-strong inline-flex min-h-[44px] items-center rounded-control bg-accent-solid px-4 text-role-label font-semibold text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {t("chat.send")}
        </button>
      </form>
    </>
  );

  if (!hub) {
    return (
      <section
        ref={sectionRef}
        className="mx-auto flex h-[calc(100dvh-4rem)] w-full max-w-3xl flex-col px-4 pb-24 pt-4 md:pb-6"
      >
        {column}
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      style={sectionStyle}
      // The class height is only the first frame's guess; useFillMain sets the real one.
      className="@container flex h-[calc(100dvh-154px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full min-w-0 flex-col pb-4 pt-6 md:pb-6 md:pt-8"
    >
      <div className="flex min-h-0 flex-1 gap-6">
        <aside
          aria-labelledby={chatsHeadingId}
          className="hidden min-h-0 w-72 shrink-0 flex-col border-r border-line pr-2 @2xl:flex"
        >
          <h2 id={chatsHeadingId} className="px-pane pb-3 pt-2 text-role-label text-ink-mid">
            {t("chat.sessions.title")}
          </h2>
          {chatList(false)}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{column}</div>
      </div>
      <Sheet
        open={chatsOpen}
        onClose={() => setChatsOpen(false)}
        title={t("chat.sessions.title")}
        closeLabel={t("chat.sessions.close")}
        handle
      >
        {/* The sheet pads its body; the list pads its own rows. */}
        <div className="-mx-3">{chatList(true)}</div>
      </Sheet>
    </section>
  );
}

function MessageBubble({
  message,
  hub,
  capCode,
  conversationId,
}: {
  message: ChatMessage;
  hub: boolean;
  capCode: DailyCapCode | null;
  conversationId: string | null;
}) {
  if (message.role === "USER") {
    return (
      <div className="flex justify-end transition duration-150 ease-strong starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
        <div className={hub ? HUB_USER_BUBBLE : LEGACY_USER_BUBBLE}>
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  const draft = message.metadata?.eventDraft;
  const mailCard = readMailActionCard(message.metadata?.mailActionDraft);
  const actionIds = pendingActionIdsOf(message.metadata);
  // The reply reads as a document: the thread's full width, no bubble.
  return (
    <div className="flex justify-start gap-2.5 transition duration-150 ease-strong starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
      <span
        aria-hidden="true"
        className="avatar-ring mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-role-caption font-semibold text-accent-solid-ink"
      >
        K
      </span>
      <div className="min-w-0 flex-1 space-y-3 pt-0.5 text-role-body text-ink-strong">
        {capCode ? <DailyCapLine code={capCode} /> : <ChatMarkdown content={message.content} />}
        {draft && <EventDraftCard draft={draft} />}
        {mailCard && <MailActionCard card={mailCard} />}
        {conversationId && actionIds.length > 0 && (
          <ChatActionCards conversationId={conversationId} ids={actionIds} />
        )}
      </div>
    </div>
  );
}

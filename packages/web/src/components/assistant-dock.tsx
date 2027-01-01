"use client";

// Global assistant dock — the K chat lives bottom-right on EVERY app page
// instead of being exiled to its own nav destination. FAB toggles a floating
// panel; conversation state/cache is shared with /chat via useAssistantChat,
// so the thread follows the user across surfaces.

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ASSISTANT_ASK_EVENT,
  ASSISTANT_OPEN_EVENT,
  type AssistantAskDetail,
} from "../lib/assistant-ask";
import { pendingActionIdsOf } from "../lib/chat-action-model";
import { readMailActionCard } from "../lib/chat-mail-card";
import { getChatSession, subscribeChatSession } from "../lib/chat-turn-store";
import type { DailyCapCode } from "../lib/daily-cap";
import { trapTab } from "../lib/focusable";
import { useT } from "../lib/i18n";
import { type AssistantChatMessage, useAssistantChat } from "../lib/use-assistant-chat";
import { useAutosizeTextarea } from "../lib/use-autosize-textarea";
import { useMediaQuery } from "../lib/use-media-query";
import { useVisualViewport } from "../lib/use-visual-viewport";
import { AiModelLine } from "./ai-model-line";
import { ChatActionCards } from "./chat-action-cards";
import { ChatMarkdown } from "./chat-markdown";
import { DailyCapLine } from "./daily-cap-line";
import EventDraftCard from "./event-draft-card";
import MailActionCard from "./mail-action-card";
import ErrorAlert from "./ui/error-alert";
import VoiceButton from "./voice-button";

const SUGGESTION_KEYS = [
  "chat.suggestion1",
  "chat.suggestion2",
  "chat.suggestion3",
  "chat.suggestion4",
];

/**
 * UNIFIED_HOME phone layout (P10): the button and the panel sit one row above
 * the tab bar *including* the home-indicator inset, so they never touch it on
 * an iPhone; the undo bar and the reader's action bar share that row and stop
 * short of the button. Off: the earlier fixed 96px, unchanged.
 */
const LIFTED_BOTTOM = "bottom-[calc(74px+env(safe-area-inset-bottom))]";

/** Focus sits in another overlay ([data-overlay], e.g. a Sheet) than the dock. */
function overlayAbove(dock: HTMLElement | null): boolean {
  const active = document.activeElement;
  const overlay = active instanceof HTMLElement ? active.closest("[data-overlay]") : null;
  return overlay !== null && overlay !== dock;
}

/** Below the rail step (globals.css, --breakpoint-rail): the phone shell. */
const PHONE_QUERY = "(width < 37.5rem)";
/** The floating panel is at most 600px tall: its composer stops at about eight lines. */
const DOCK_COMPOSER_CEILING_PX = 200;

/**
 * The open dock's frame. On a phone (mobile redesign PR5) it is the whole
 * screen: over the tab bar and the header, inside the safe areas, its bottom
 * edge on the top of the on-screen keyboard (see the inline `bottom`). From
 * 600px, the floating panel beside the button.
 */
function panelFrame(phone: boolean, unified: boolean): string {
  if (phone) {
    return "fixed inset-x-0 top-0 bottom-0 z-[80] flex flex-col overflow-hidden bg-surface-panel pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]";
  }
  return `panel-elevated ease-strong fixed ${unified ? LIFTED_BOTTOM : "bottom-24"} right-4 z-[80] flex h-[min(600px,calc(100dvh-8rem))] w-[min(400px,calc(100vw-2rem))] origin-bottom-right flex-col overflow-hidden rounded-sheet border border-line/70 bg-surface-panel transition duration-200 starting:translate-y-2 starting:scale-[0.97] starting:opacity-0 motion-reduce:transition-none md:bottom-[5.25rem] md:right-5`;
}

export default function AssistantDock({
  unified = false,
  fullScreenReader = false,
}: {
  unified?: boolean;
  /** The phone reader is open (MB1): the button stands down below 600px. */
  fullScreenReader?: boolean;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  // The dock floats over whatever page the user is on; on an email page that
  // means the mail they are reading. Sending its id is what makes "이 메일"
  // answerable without the model guessing through tools.
  const pathname = usePathname();
  const contextEmailId = pathname?.startsWith("/email/") ? (pathname.split("/")[2] ?? null) : null;
  const chat = useAssistantChat({ enabled: open, contextEmailId });
  const threadEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const phone = useMediaQuery(PHONE_QUERY);
  // Full screen on a phone: keep the composer above the on-screen keyboard.
  const keyboard = useVisualViewport(open && phone);
  // Full screen on a phone the composer may take its usual share; in the
  // floating panel it stops lower, so the thread keeps most of the room.
  const resizeComposer = useAutosizeTextarea(
    inputRef,
    chat.input,
    phone ? undefined : DOCK_COMPOSER_CEILING_PX,
  );
  // A reply that landed while no chat was on screen: the button carries a dot.
  const unseenReply = useSyncExternalStore(
    subscribeChatSession,
    () => getChatSession().unseenReply,
    () => false,
  );

  // Keep the newest message in view as the thread grows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on thread growth
  useEffect(() => {
    if (!open) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    threadEndRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "end" });
  }, [chat.messages.length, chat.pendingText, chat.sending, open]);

  // Another surface (Today's ask box) hands over a question: open with it in
  // the composer. It is sent only when the user sends it here.
  const setInput = chat.setInput;
  useEffect(() => {
    const onAsk = (event: Event) => {
      const text = (event as CustomEvent<AssistantAskDetail>).detail?.text;
      if (typeof text !== "string" || !text.trim()) return;
      // Never drop a draft already in the composer: the question joins it.
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
      setOpen(true);
      // Already open: the focus-on-open effect will not run again.
      window.setTimeout(() => inputRef.current?.focus(), 0);
    };
    window.addEventListener(ASSISTANT_ASK_EVENT, onAsk);
    return () => window.removeEventListener(ASSISTANT_ASK_EVENT, onAsk);
  }, [setInput]);

  // The phone reader has no floating button (it would sit on the action bar);
  // its top bar opens the dock instead.
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(ASSISTANT_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(ASSISTANT_OPEN_EVENT, onOpen);
  }, []);
  // The phone reader has no button; on a phone the open dock is the whole
  // screen, so the button would float over its composer.
  const fabHidden = fullScreenReader || open ? "max-rail:hidden" : "";

  // Focus the composer when the panel opens; Escape closes it.
  useEffect(() => {
    if (!open) return;
    // The composer mounts with the panel, holding any draft kept meanwhile.
    resizeComposer();
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!overlayAbove(panelRef.current)) setOpen(false);
      }
      // Full screen on a phone it is modal: Tab stays inside, unless another
      // overlay (a sheet, a confirm) opened above it owns the keyboard.
      else if (phone && !overlayAbove(panelRef.current)) trapTab(e, panelRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, phone, resizeComposer]);

  // Phone sizes: 44px targets, the body type size, a 16px field (no iOS zoom).
  const iconButton = phone ? "size-11" : "h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11";
  const textButton = phone ? "h-11 px-3" : "h-7 px-2 pointer-coarse:h-11 pointer-coarse:px-3";
  const messageText = phone ? "text-role-body" : "text-role-meta";

  return (
    <>
      {/* Panel */}
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t("nav.assistant")}
          aria-modal={phone || undefined}
          data-overlay={phone || undefined}
          className={panelFrame(phone, unified)}
          style={phone && keyboard ? { bottom: keyboard.bottomInset } : undefined}
        >
          {/* Head */}
          <div className="flex items-center gap-2.5 border-b border-line-soft px-4 py-3">
            <span
              aria-hidden="true"
              className="avatar-ring flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-role-caption font-semibold text-accent-solid-ink"
            >
              K
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-role-body font-semibold leading-none text-ink">
                {t("nav.assistant")}
              </p>
              <p className="mt-1 truncate text-role-caption text-ink-dim">
                {t("assistantDock.scope")}
              </p>
            </div>
            <button
              type="button"
              onClick={chat.newChat}
              disabled={!chat.activeId || chat.busy}
              className={`focus-ring ease-strong ${textButton} rounded-chip text-role-caption font-medium text-ink-dim transition duration-150 hover:bg-surface-hover hover:text-ink active:scale-[0.97] disabled:opacity-40`}
            >
              {t("chat.newChat")}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("assistantDock.close")}
              className={`focus-ring ease-strong flex ${iconButton} items-center justify-center rounded-chip text-ink-dim transition duration-150 hover:bg-surface-hover hover:text-ink active:scale-[0.97]`}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Thread */}
          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
            {chat.messagesLoading ? (
              <p className="text-role-body text-ink-mid">{t("chat.loadingConversation")}</p>
            ) : chat.messages.length === 0 && !chat.pendingText ? (
              <div className="space-y-2.5 pt-1">
                <p className="text-role-body text-ink-mid">{t("chat.emptyState")}</p>
                <ul className="space-y-1.5">
                  {SUGGESTION_KEYS.map((key) => (
                    <li key={key}>
                      <button
                        type="button"
                        onClick={() => chat.send(t(key))}
                        className={`focus-ring ease-strong row-wash w-full rounded-control border border-line bg-surface-panel/70 px-3 py-2 text-left ${phone ? "min-h-11 text-role-body" : "text-role-meta"} text-ink-muted transition duration-150 hover:text-ink active:scale-[0.99]`}
                      >
                        {t(key)}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <>
                {chat.messages.map((m) => (
                  <DockBubble
                    key={m.id}
                    message={m}
                    capCode={chat.capCodeFor(m)}
                    textClass={messageText}
                    conversationId={chat.activeId}
                  />
                ))}
                {chat.pendingText && (
                  <div className="ease-strong flex justify-end transition duration-150 starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
                    <div
                      className={`max-w-[85%] rounded-card rounded-br-chip bg-slate-900 px-3.5 py-2 ${messageText} text-slate-50 shadow-[0_1px_2px_rgba(15,23,42,0.16)]`}
                    >
                      <p className="whitespace-pre-wrap">{chat.pendingText}</p>
                    </div>
                  </div>
                )}
                {chat.sending && (
                  <div role="status" className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="avatar-ring flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-role-caption font-semibold text-accent-solid-ink"
                    >
                      K
                    </span>
                    <p className="text-role-meta text-ink-mid">{t("chat.thinking")}</p>
                  </div>
                )}
              </>
            )}
            {chat.sendError && <ErrorAlert>{t("chat.sendFailed")}</ErrorAlert>}
            <div ref={threadEndRef} />
          </div>

          {/* Composer */}
          <form
            className={`border-t border-line-soft p-3 ${
              phone && !keyboard?.bottomInset ? "pb-[max(0.75rem,env(safe-area-inset-bottom))]" : ""
            }`}
            onSubmit={(e) => {
              e.preventDefault();
              chat.send(chat.input);
            }}
          >
            <div className="flex items-end gap-1.5 rounded-control border border-line bg-surface-panel px-3 py-2 transition duration-150 ease-out focus-within:border-accent-muted/70 focus-within:ring-2 focus-within:ring-accent/15">
              <textarea
                ref={inputRef}
                value={chat.input}
                onChange={(e) => chat.setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    chat.send(chat.input);
                  }
                }}
                rows={1}
                maxLength={4000}
                placeholder={t("chat.inputPlaceholder")}
                aria-label={t("assistantDock.input")}
                // Grows with its content (useAutosizeTextarea), then scrolls.
                className={`min-w-0 flex-1 resize-none self-center bg-transparent text-ink outline-none placeholder:text-ink-dim ${
                  phone
                    ? "text-field"
                    : `text-role-meta${unified ? " pointer-coarse:text-field" : ""}`
                }`}
              />
              <VoiceButton
                onTranscript={(text) =>
                  chat.setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
                }
              />
              <button
                type="submit"
                disabled={!chat.input.trim() || chat.busy}
                aria-label={t("chat.send")}
                className={`glow-primary ease-strong flex ${phone ? "size-11" : "h-8 w-8 pointer-coarse:h-11 pointer-coarse:w-11"} shrink-0 items-center justify-center rounded-chip bg-accent-solid text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40`}
              >
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m22 2-7 20-4-9-9-4Z" />
                  <path d="M22 2 11 13" />
                </svg>
              </button>
            </div>
            <AiModelLine kind="chat" />
          </form>
        </div>
      )}

      {/* FAB — sits above the mobile bottom tab bar, right-aligned on desktop. */}
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        aria-expanded={open}
        aria-label={
          open
            ? t("assistantDock.close")
            : unseenReply
              ? t("assistantDock.openNewReply")
              : t("assistantDock.open")
        }
        className={`glow-primary ease-strong fixed ${unified ? LIFTED_BOTTOM : "bottom-24"} right-4 z-[81] ${fabHidden} flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-accent-solid-ink transition duration-150 hover:opacity-90 active:scale-[0.94] md:bottom-5 md:right-5`}
      >
        {!open && unseenReply && (
          <span
            aria-hidden="true"
            className="absolute -right-0.5 -top-0.5 size-3.5 rounded-full border-2 border-surface-panel bg-danger-solid"
          />
        )}
        {open ? (
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        ) : (
          <span className="text-[15px] font-bold">K</span>
        )}
      </button>
    </>
  );
}

function DockBubble({
  message,
  capCode,
  textClass,
  conversationId,
}: {
  message: AssistantChatMessage;
  capCode: DailyCapCode | null;
  /** The bubble's type role: the body size full screen on a phone, else meta. */
  textClass: string;
  conversationId: string | null;
}) {
  if (message.role === "USER") {
    return (
      <div className="ease-strong flex justify-end transition duration-150 starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
        <div
          className={`max-w-[85%] rounded-card rounded-br-chip bg-slate-900 px-3.5 py-2 ${textClass} text-slate-50 shadow-[0_1px_2px_rgba(15,23,42,0.16)]`}
        >
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  const draft = message.metadata?.eventDraft;
  const mailCard = readMailActionCard(message.metadata?.mailActionDraft);
  const actionIds = pendingActionIdsOf(message.metadata);
  // The reply reads as a document: the panel's full width, no bubble.
  return (
    <div className="ease-strong flex justify-start gap-2 transition duration-150 starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
      <span
        aria-hidden="true"
        className="avatar-ring mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-solid to-accent-solid-hover text-role-caption font-semibold text-accent-solid-ink"
      >
        K
      </span>
      <div className={`min-w-0 flex-1 space-y-3 pt-0.5 ${textClass} text-ink-strong`}>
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

"use client";

/**
 * AssistantPanel — the Assistant as a self-contained right-side panel
 * (chat-assistant.md §4–§5, §12 B1–B3; CHAT_PANEL_V2).
 *
 * MOUNT CONTRACT (for the app shell's RightPanelSlot):
 *
 *   <AssistantPanel open={open} onClose={close} context={context} />
 *
 * - `open`: render the panel. Closed, it renders nothing; the conversation,
 *   the draft and any running turn live at module scope
 *   (lib/assistant-panel-store.ts), so closing mid-turn loses nothing.
 * - `onClose`: Escape in an idle composer and the ✕ button call it. The shell
 *   owns the open state (and ⌘/Ctrl+J) and returns focus to its toggle.
 * - `context`: what the user is looking at (lib/chat-context.ts
 *   `AssistantContext` — the reader's mail or thread, a selection, an event,
 *   the briefing), or null. It shows as a removable chip and is sent as the
 *   question's `context`; a new value replaces the chip.
 * - `variant`: "panel" (default) is a `complementary` landmark sized by its
 *   slot; "page" fills a route (the /chat page uses it until the shell lands).
 * - `onOpenSource`: optional — open a cited mail in place (the reader);
 *   without it a source navigates to /email/:id.
 *
 * - `features`: optional — the chat flags (lib/chat-features.ts). Omitted,
 *   the panel reads them itself (GET /api/chat/features, cached).
 *
 * The panel does not gate itself on CHAT_PANEL_V2: mount it only when
 * `useChatFeatures().features.panelV2` is true (the /chat route does).
 */

import type { ChatFeaturesResponse } from "@klorn/contract";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { type AssistantContext, activeContext, contextKey } from "../../lib/chat-context";
import { useChatFeatures } from "../../lib/chat-features";
import { useT } from "../../lib/i18n";
import { useAssistantPanel } from "../../lib/use-assistant-panel";
import { Icon, Icons } from "../icons";
import Button from "../ui/button";
import { Composer } from "./composer";
import { ChatHistory } from "./history";
import type { OpenSource } from "./sources";
import { Thread } from "./thread";

export interface AssistantPanelProps {
  open: boolean;
  onClose: () => void;
  context?: AssistantContext | null;
  variant?: "panel" | "page";
  onOpenSource?: OpenSource;
  /** The flags from useChatFeatures(); read by the panel when omitted. */
  features?: ChatFeaturesResponse;
  className?: string;
}

const isMod = (event: KeyboardEvent) => event.metaKey || event.ctrlKey;

export function AssistantPanel({
  open,
  onClose,
  context = null,
  variant = "panel",
  onOpenSource,
  features: featuresProp,
  className = "",
}: AssistantPanelProps) {
  const { t } = useT();
  const fetched = useChatFeatures(open && !featuresProp);
  const features = featuresProp ?? fetched.features;
  const headingId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const chip = activeContext(context, dismissedKey);
  const chat = useAssistantPanel({ enabled: open, features, context: chip });
  const [announcement, setAnnouncement] = useState("");
  const wasRunning = useRef(false);

  // Opening puts the cursor in the composer (§10).
  useEffect(() => {
    if (open && !showHistory) inputRef.current?.focus();
  }, [open, showHistory]);

  // "Answer ready", once, when this conversation's turn ends (§5.4).
  const running = chat.liveTurn !== null;
  useEffect(() => {
    if (wasRunning.current && !running) setAnnouncement(t("chat.panel.answerReady"));
    if (running) setAnnouncement("");
    wasRunning.current = running;
  }, [running, t]);

  if (!open) return null;

  const lastQuestion = [...chat.messages].reverse().find((m) => m.role === "USER")?.content;

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!isMod(event) || !event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === "o") {
      event.preventDefault();
      chat.newChat();
      setShowHistory(false);
    } else if (key === "f") {
      event.preventDefault();
      setShowHistory(true);
      window.setTimeout(() => searchRef.current?.focus(), 0);
    }
  };

  const body = (
    <>
      <header className="flex min-h-12 items-center gap-1 border-b border-hairline px-2">
        <h2 id={headingId} className="min-w-0 flex-1 truncate px-2 text-role-head text-ink">
          {t("nav.assistant")}
        </h2>
        <Button
          variant={showHistory ? "chip" : "ghost"}
          size="sm"
          aria-expanded={showHistory}
          aria-pressed={showHistory}
          onClick={() => setShowHistory((v) => !v)}
        >
          {t("chat.history.title")}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("chat.newChat")}
          onClick={() => {
            chat.newChat();
            setShowHistory(false);
          }}
        >
          <Icon icon={Icons.compose} size={16} />
        </Button>
        {variant === "panel" && (
          <Button variant="ghost" size="icon" aria-label={t("chat.panel.close")} onClick={onClose}>
            <Icon icon={Icons.close} size={16} />
          </Button>
        )}
      </header>

      {showHistory ? (
        <ChatHistory
          activeId={chat.activeId}
          runningIds={chat.runningIds}
          unseenIds={chat.unseenIds}
          searchRef={searchRef}
          onSelect={(id) => {
            chat.select(id);
            setShowHistory(false);
          }}
          onNewChat={() => {
            chat.newChat();
            setShowHistory(false);
          }}
        />
      ) : (
        <>
          <Thread
            conversationId={chat.activeId}
            messages={chat.messages}
            loading={chat.messagesLoading}
            liveTurn={chat.liveTurn}
            serverBusy={chat.busyHere && chat.liveTurn === null}
            pendingText={chat.pendingText}
            context={chip}
            editableDrafts={features.draftEdit}
            capCodeFor={chat.capCodeFor}
            onAsk={chat.send}
            onRetry={() => lastQuestion && chat.send(lastQuestion)}
            onOpenSource={onOpenSource}
          />
          <div className="border-t border-hairline px-pane pt-2 pb-3">
            <Composer
              inputRef={inputRef}
              value={chat.input}
              onChange={chat.setInput}
              onSend={chat.send}
              onStop={chat.stop}
              onEscape={variant === "panel" ? onClose : () => {}}
              running={chat.busyHere}
              canStop={chat.canStop}
              stopping={chat.liveTurn?.stopping ?? false}
              context={chip}
              onRemoveContext={() => chip && setDismissedKey(contextKey(chip))}
              failed={chat.sendFailed}
            />
          </div>
        </>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </>
  );

  const frame = `flex min-h-0 flex-col bg-surface-canvas text-ink ${className}`;
  return variant === "panel" ? (
    <aside aria-labelledby={headingId} onKeyDown={onKeyDown} className={`h-full ${frame}`}>
      {body}
    </aside>
  ) : (
    <section aria-labelledby={headingId} onKeyDown={onKeyDown} className={frame}>
      {body}
    </section>
  );
}

export default AssistantPanel;

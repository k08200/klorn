"use client";

/**
 * The Assistant thread: messages, the live turn (echo + step trace), and the
 * empty state. It follows new content only while the reader is at the bottom;
 * scrolled up, a "New content ↓" chip appears instead (chat-assistant.md §9).
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LiveTurn } from "../../lib/assistant-panel-store";
import type { AssistantContext } from "../../lib/chat-context";
import type { DailyCapCode } from "../../lib/daily-cap";
import { useT } from "../../lib/i18n";
import type { AssistantChatMessage } from "../../lib/use-assistant-chat";
import Button from "../ui/button";
import LoadingState from "../ui/loading-state";
import { AssistantMessage, UserMessage } from "./message";
import type { OpenSource } from "./sources";
import { LiveStepTrace } from "./step-trace";

/** Within this many px of the end counts as "at the bottom". */
const STICK_PX = 48;

const GENERAL_SUGGESTIONS = [
  "chat.suggestion1",
  "chat.suggestion2",
  "chat.suggestion3",
  "chat.suggestion4",
];
const CONTEXT_SUGGESTIONS = [
  "chat.panel.suggest.summarize",
  "chat.panel.suggest.todos",
  "chat.panel.suggest.reply",
  "chat.panel.suggest.history",
];

function EmptyState({
  context,
  onAsk,
}: {
  context: AssistantContext | null;
  onAsk: (text: string) => void;
}) {
  const { t } = useT();
  const keys = context && context.kind !== "briefing" ? CONTEXT_SUGGESTIONS : GENERAL_SUGGESTIONS;
  return (
    <div className="mx-auto max-w-[72ch] space-y-4 py-6">
      <div className="space-y-1">
        <h3 className="text-role-head text-ink [word-break:keep-all]">
          {t("chat.panel.emptyTitle")}
        </h3>
        <p className="text-role-body text-ink-2 [word-break:keep-all]">
          {t("chat.panel.emptyScope")}
        </p>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {keys.map((key) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => onAsk(t(key))}
              className="focus-ring min-h-11 w-full rounded-card border border-hairline bg-surface-panel px-3 py-2.5 text-left text-role-label text-ink hover:bg-hover"
            >
              {t(key)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Thread({
  conversationId,
  messages,
  loading,
  liveTurn,
  serverBusy,
  pendingText,
  context,
  editableDrafts,
  capCodeFor,
  onAsk,
  onRetry,
  onOpenSource,
}: {
  conversationId: string | null;
  messages: readonly AssistantChatMessage[];
  loading: boolean;
  liveTurn: LiveTurn | null;
  /** The server reports a turn running that this tab is not following (another tab, a reload). */
  serverBusy: boolean;
  pendingText: string | null;
  context: AssistantContext | null;
  editableDrafts: boolean;
  capCodeFor: (message: AssistantChatMessage) => DailyCapCode | null;
  onAsk: (text: string) => void;
  onRetry: () => void;
  onOpenSource?: OpenSource;
}) {
  const { t } = useT();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Following the end: only the reader scrolling up stops it, never our own scroll.
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const [fresh, setFresh] = useState(false);
  const visible = messages.filter((m) => m.role !== "SYSTEM");
  const lastAssistant = [...visible].reverse().find((m) => m.role === "ASSISTANT");
  const working = liveTurn !== null || serverBusy;
  const growth = `${visible.length}:${pendingText ?? ""}:${liveTurn?.steps.length ?? 0}:${working}`;

  /** Re-sends the question before this message; none while a turn runs. */
  const askAgainFrom = (index: number) => {
    const question = visible
      .slice(0, index)
      .reverse()
      .find((m) => m.role === "USER")?.content;
    return working || pendingText || !question ? undefined : () => onAsk(question);
  };

  const scrollToEnd = (smooth: boolean) => {
    const el = scrollRef.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduce ? "smooth" : "auto" });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the thread as it grows
  useLayoutEffect(() => {
    if (followRef.current) scrollToEnd(liveTurn !== null || pendingText !== null);
    else setFresh(true);
  }, [growth]);

  // A different conversation starts at its end.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per conversation
  useEffect(() => {
    setFresh(false);
    setAtBottom(true);
    followRef.current = true;
    lastTopRef.current = 0;
    scrollToEnd(false);
  }, [conversationId]);

  // Cards fill in after their message is drawn (a clean-up card's list, a
  // table): keep the end in view while following, or the newest card is cut off.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const el = scrollRef.current;
      if (el && followRef.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX;
          if (bottom) followRef.current = true;
          else if (el.scrollTop < lastTopRef.current - 1) followRef.current = false;
          lastTopRef.current = el.scrollTop;
          setAtBottom(bottom || followRef.current);
          if (bottom) setFresh(false);
        }}
        className="h-full overflow-y-auto px-pane py-4"
      >
        <div ref={contentRef} className="space-y-5">
          {loading ? (
            <LoadingState rows={3} rowHeight="h-12" label={t("chat.loadingConversation")} />
          ) : visible.length === 0 && !pendingText && !working ? (
            <EmptyState context={context} onAsk={onAsk} />
          ) : (
            <>
              {visible.map((message, index) =>
                message.role === "USER" ? (
                  <UserMessage key={message.id} text={message.content} />
                ) : (
                  <AssistantMessage
                    key={message.id}
                    message={message}
                    conversationId={conversationId}
                    capCode={capCodeFor(message)}
                    editableDrafts={editableDrafts}
                    onOpenSource={onOpenSource}
                    onRetry={!working && message.id === lastAssistant?.id ? onRetry : undefined}
                    onAskAgain={askAgainFrom(index)}
                  />
                ),
              )}
              {pendingText && <UserMessage text={pendingText} />}
              {liveTurn ? (
                <div aria-busy="true">
                  <LiveStepTrace
                    steps={liveTurn.steps}
                    lastActivityAt={liveTurn.lastActivityAt}
                    reconnecting={liveTurn.phase === "reconnecting"}
                  />
                  {liveTurn.stopping && (
                    <p className="mt-1 text-role-label text-ink-3">{t("chat.panel.stopping")}</p>
                  )}
                </div>
              ) : (
                serverBusy && (
                  <p role="status" className="text-role-label text-ink-2">
                    {t("chat.thinking")}
                  </p>
                )
              )}
            </>
          )}
        </div>
      </div>
      {fresh && !atBottom && (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button
            variant="secondary"
            size="sm"
            className="pointer-events-auto shadow-menu"
            onClick={() => {
              setFresh(false);
              followRef.current = true;
              scrollToEnd(true);
            }}
          >
            {t("chat.panel.newContent")}
          </Button>
        </div>
      )}
    </div>
  );
}

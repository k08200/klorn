"use client";

/**
 * /assistant/quick — Quick Ask (founder decision F3): the page the Windows
 * shell's small Ask window loads when the global shortcut (Ctrl+Alt+K by
 * default) is pressed anywhere. A compact Assistant on the same engine and
 * conversation as the Assistant panel (lib/use-assistant-panel.ts): ask,
 * read the answer, go back to what you were doing.
 *
 * Answers only. Nothing here approves: an answer that carries a draft to
 * send, an event to add or mail to clean up shows its text and "Open in
 * Klorn to review", which hands the conversation to the main window
 * (quick-model.ts `needsAppReview`). No approval card is imported here.
 *
 * Esc hides the window (in the shell); "Open in Klorn" hands off. In a plain
 * browser tab the page still works, and "Open in Klorn" opens the Assistant
 * page in place.
 */

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Composer } from "../../../components/assistant/composer";
import { UserMessage } from "../../../components/assistant/message";
import { ChatMarkdown, CitationContext } from "../../../components/chat-markdown";
import { DailyCapLine } from "../../../components/daily-cap-line";
import { Icon, Icons } from "../../../components/icons";
import Button from "../../../components/ui/button";
import LoadingState from "../../../components/ui/loading-state";
import { useChatFeatures } from "../../../lib/chat-features";
import type { DailyCapCode } from "../../../lib/daily-cap";
import { useT } from "../../../lib/i18n";
import type { AssistantChatMessage } from "../../../lib/use-assistant-chat";
import { selectPanelConversation, useAssistantPanel } from "../../../lib/use-assistant-panel";
import { HANDOFF_PATH, needsAppReview, type QuickShell, quickShell } from "./quick-model";

/** Answers only: a citation shows nothing here (sources live in the app). */
const noCitation = () => null;

function useQuickShell(): QuickShell | null {
  const [shell, setShell] = useState<QuickShell | null>(null);
  useEffect(() => {
    setShell(quickShell(window));
  }, []);
  return shell;
}

function QuickAnswer({
  message,
  capCode,
  onReview,
}: {
  message: AssistantChatMessage;
  capCode: DailyCapCode | null;
  onReview: () => void;
}) {
  const { t } = useT();
  const meta = message.metadata as Record<string, unknown> | null;
  const failed = !capCode && typeof meta?.turnError === "string" && meta.turnError !== "";
  const review = needsAppReview(meta);
  return (
    <article className="space-y-2 text-role-body text-ink" aria-label={t("chat.panel.answer")}>
      {capCode ? (
        <DailyCapLine code={capCode} />
      ) : (
        <CitationContext.Provider value={noCitation}>
          <ChatMarkdown content={message.content} className="[word-break:keep-all]" />
        </CitationContext.Provider>
      )}
      {failed && <p className="text-role-label text-state-danger-ink">{t("chat.panel.failed")}</p>}
      {review && (
        <div className="flex flex-wrap items-center gap-2 rounded-card border border-hairline bg-surface-panel px-3 py-2">
          <p className="min-w-0 flex-1 text-role-label text-ink-2 [word-break:keep-all]">
            {t("quickAsk.reviewInApp")}
          </p>
          <Button variant="secondary" size="sm" onClick={onReview}>
            {t("quickAsk.openToReview")}
          </Button>
        </div>
      )}
    </article>
  );
}

function QuickAsk() {
  const { t } = useT();
  const router = useRouter();
  const shell = useQuickShell();
  const headingId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const { features, loading } = useChatFeatures();
  const enabled = !loading && features.panelV2;
  const chat = useAssistantPanel({ enabled, features, context: null });

  const hide = useCallback(() => {
    void shell?.quickHide().catch(() => {});
  }, [shell]);

  const handoff = useCallback(() => {
    const id = chat.activeId;
    if (id) selectPanelConversation({ kind: "id", id });
    if (shell) {
      void shell.quickHandoff(id).catch(() => {});
    } else {
      router.push(HANDOFF_PATH);
    }
  }, [chat.activeId, shell, router]);

  // The shortcut (or the tray) brought the window up: cursor in the composer.
  useEffect(() => {
    if (!shell) return;
    return shell.on("quick-open", () => inputRef.current?.focus());
  }, [shell]);

  useEffect(() => {
    if (enabled) inputRef.current?.focus();
  }, [enabled]);

  // Esc anywhere but a running composer hides the window.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hide]);

  const visible = chat.messages.filter((m) => m.role !== "SYSTEM");
  const working = chat.busyHere;
  const growth = `${visible.length}:${chat.pendingText ?? ""}:${working}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the thread as it grows
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    endRef.current?.scrollIntoView({ block: "end", behavior: reduce ? "auto" : "smooth" });
  }, [growth]);

  return (
    <main
      aria-labelledby={headingId}
      className="flex h-dvh min-h-0 flex-col bg-surface-canvas text-ink"
    >
      <header
        data-tauri-drag-region
        className="flex min-h-12 shrink-0 items-center gap-1 border-b border-hairline px-2"
      >
        <h1
          id={headingId}
          data-tauri-drag-region
          className="min-w-0 flex-1 truncate px-2 text-role-head text-ink"
        >
          {t("quickAsk.title")}
        </h1>
        {enabled && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("chat.newChat")}
            onClick={() => chat.newChat()}
          >
            <Icon icon={Icons.compose} size={16} />
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={handoff}>
          {t("quickAsk.openInApp")}
        </Button>
        {shell && (
          <Button variant="ghost" size="icon" aria-label={t("quickAsk.hide")} onClick={hide}>
            <Icon icon={Icons.close} size={16} />
          </Button>
        )}
      </header>

      {loading ? (
        <div className="flex-1 px-4 py-4">
          <LoadingState rows={2} rowHeight="h-10" label={t("chat.loadingConversation")} />
        </div>
      ) : !features.panelV2 ? (
        <div className="flex-1 space-y-2 px-4 py-6">
          <p className="text-role-body text-ink-2 [word-break:keep-all]">
            {t("quickAsk.unavailable")}
          </p>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3" aria-live="polite">
            {chat.messagesLoading ? (
              <LoadingState rows={2} rowHeight="h-10" label={t("chat.loadingConversation")} />
            ) : visible.length === 0 && !chat.pendingText && !working ? (
              <p className="py-4 text-role-body text-ink-2 [word-break:keep-all]">
                {t("quickAsk.empty")}
              </p>
            ) : (
              <>
                {visible.map((message) =>
                  message.role === "USER" ? (
                    <UserMessage key={message.id} text={message.content} />
                  ) : (
                    <QuickAnswer
                      key={message.id}
                      message={message}
                      capCode={chat.capCodeFor(message)}
                      onReview={handoff}
                    />
                  ),
                )}
                {chat.pendingText && <UserMessage text={chat.pendingText} />}
                {working && (
                  <p role="status" className="text-role-label text-ink-2">
                    {chat.liveTurn?.stopping ? t("chat.panel.stopping") : t("chat.thinking")}
                  </p>
                )}
              </>
            )}
            <div ref={endRef} />
          </div>
          <div className="shrink-0 border-t border-hairline px-4 pt-2 pb-3">
            <Composer
              inputRef={inputRef}
              value={chat.input}
              onChange={chat.setInput}
              onSend={chat.send}
              onStop={chat.stop}
              onEscape={hide}
              running={chat.busyHere}
              canStop={chat.canStop}
              stopping={chat.liveTurn?.stopping ?? false}
              context={null}
              onRemoveContext={() => {}}
              failed={chat.sendFailed}
            />
            <p className="mt-1 text-role-caption text-ink-3">{t("quickAsk.hint")}</p>
          </div>
        </>
      )}
    </main>
  );
}

export default function QuickAskPage() {
  return <QuickAsk />;
}

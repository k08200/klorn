"use client";

/**
 * One message in the Assistant thread (chat-assistant.md §5.1). The user's
 * words are a right-aligned accent-wash bubble; an answer is a document at
 * the thread's width, in this order: folded StepTrace → the answer (Markdown
 * with inline citations) → Sources → action cards → Copy · Retry.
 */

import { useCallback, useMemo } from "react";
import { pendingActionIdsOf } from "../../lib/chat-action-model";
import { citationNumbers, orderedSources, storedSources } from "../../lib/chat-citations";
import { readMailActionCard } from "../../lib/chat-mail-card";
import { blocksText, parseMarkdown } from "../../lib/chat-markdown";
import { storedSteps } from "../../lib/chat-step-model";
import type { DailyCapCode } from "../../lib/daily-cap";
import { useT } from "../../lib/i18n";
import type { AssistantChatMessage } from "../../lib/use-assistant-chat";
import { ChatActionCards } from "../chat-action-cards";
import { ChatMarkdown, CitationContext, CopyButton } from "../chat-markdown";
import { DailyCapLine } from "../daily-cap-line";
import EventDraftCard from "../event-draft-card";
import MailActionCard from "../mail-action-card";
import Button from "../ui/button";
import { CitationChip, type OpenSource, SourcesRow } from "./sources";
import { FoldedStepTrace } from "./step-trace";

export function UserMessage({ text, start = false }: { text: string; start?: boolean }) {
  if (start) return <p className="ph-asked">{text}</p>;
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-card rounded-br-chip bg-accent-solid/10 px-3.5 py-2 text-role-body text-ink">
        <p className="whitespace-pre-wrap break-words [word-break:keep-all]">{text}</p>
      </div>
    </div>
  );
}

export function AssistantMessage({
  message,
  conversationId,
  capCode,
  editableDrafts,
  onOpenSource,
  onRetry,
  onAskAgain,
  lead,
}: {
  message: AssistantChatMessage;
  conversationId: string | null;
  capCode: DailyCapCode | null;
  /** CHAT_DRAFT_EDIT_ENABLED: send cards offer Edit. */
  editableDrafts: boolean;
  onOpenSource?: OpenSource;
  /** Offered on the last answer and on a failed one. */
  onRetry?: () => void;
  /** Sends the question this message answers once more (an expired clean-up card). */
  onAskAgain?: () => void;
  /** Draws the answer's first sentence large (Home, PEOPLE_HOME); null when there is none. */
  lead?: { text: string; rest: string } | null;
}) {
  const { t } = useT();
  const meta = message.metadata as Record<string, unknown> | null;
  const steps = useMemo(() => storedSteps(meta), [meta]);
  const sources = useMemo(() => storedSources(meta), [meta]);
  const numbers = useMemo(
    () => citationNumbers(message.content, sources),
    [message.content, sources],
  );
  const entries = useMemo(() => orderedSources(sources, numbers), [sources, numbers]);
  const bySource = useMemo(() => new Map(sources.map((s) => [s.ref, s])), [sources]);
  const renderCitation = useCallback(
    (ref: string, key: number) => {
      const source = bySource.get(ref);
      const n = numbers.get(ref);
      // An unknown ref (the server drops them; defensive) shows nothing.
      if (!source || n === undefined) return null;
      return <CitationChip key={key} n={n} source={source} onOpen={onOpenSource} />;
    },
    [bySource, numbers, onOpenSource],
  );
  const copyText = useMemo(() => blocksText(parseMarkdown(message.content)), [message.content]);

  const draft = message.metadata?.eventDraft;
  const mailCard = readMailActionCard(message.metadata?.mailActionDraft);
  const actionIds = pendingActionIdsOf(message.metadata);
  const failed = !capCode && typeof meta?.turnError === "string" && meta.turnError !== "";

  return (
    <article
      className="group space-y-3 text-role-body text-ink"
      aria-label={t("chat.panel.answer")}
    >
      <FoldedStepTrace steps={steps} />
      {capCode ? (
        <DailyCapLine code={capCode} />
      ) : (
        <CitationContext.Provider value={renderCitation}>
          {lead && <h2 className="ph-question">{lead.text}</h2>}
          {lead?.rest !== "" && (
            <ChatMarkdown
              content={lead?.rest ?? message.content}
              className="max-w-[72ch] [word-break:keep-all]"
            />
          )}
        </CitationContext.Provider>
      )}
      {failed && <p className="text-role-label text-state-danger-ink">{t("chat.panel.failed")}</p>}
      <SourcesRow entries={entries} onOpen={onOpenSource} />
      {draft && <EventDraftCard draft={draft} />}
      {mailCard && <MailActionCard card={mailCard} onAskAgain={onAskAgain} />}
      {conversationId && actionIds.length > 0 && (
        <ChatActionCards
          conversationId={conversationId}
          ids={actionIds}
          editable={editableDrafts}
        />
      )}
      <div className="flex flex-wrap items-center gap-1 opacity-100 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
        {!capCode && <CopyButton text={copyText} />}
        {onRetry && (
          <Button variant="ghost" size="sm" onClick={onRetry}>
            {t("chat.panel.retry")}
          </Button>
        )}
      </div>
    </article>
  );
}

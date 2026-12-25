/**
 * Chats: every earlier conversation, newest first, searched on the server by
 * title and message text (routes/chat-conversations.ts GET /conversations).
 * It only opens one; renaming, pinning and deleting stay on the web.
 */
import type { ChatConversationSummary } from "@klorn/contract";
import { useEffect, useState } from "react";
import { useChatHistory } from "../../api/queries-hub";
import { formatClock } from "../../i18n/format";
import { useI18n } from "../../i18n/I18nProvider";
import { Icon } from "../../ui/Icon";
import { Sheet } from "../../ui/Sheet";
import { ProblemState, SkeletonRows } from "../../ui/StateView";
import "./chat-history.css";

const SEARCH_DEBOUNCE_MS = 250;
/** The server refuses a longer search (MAX_QUERY_CHARS). */
const MAX_QUERY_CHARS = 200;

/** Today: the clock. This year: month and day. Before that: with the year. */
export function historyTime(iso: string, now: Date, intlTag: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  if (at.toDateString() === now.toDateString()) return formatClock(at, intlTag);
  return new Intl.DateTimeFormat(intlTag, {
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
  }).format(at);
}

function List({ activeId, onChoose }: { activeId: string | null; onChoose: (id: string) => void }) {
  const { t, intlTag } = useI18n();
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [input]);
  const history = useChatHistory(q);
  // A conversation that moved up between two pages is listed once.
  const rows = [
    ...new Map(
      (history.data?.pages ?? []).flatMap((p) => p.conversations).map((c) => [c.id, c]),
    ).values(),
  ] as ChatConversationSummary[];
  const now = new Date();

  return (
    <div className="chat-history">
      <label className="chat-history__search">
        <Icon name="search" size={17} strokeWidth={2} />
        <span className="sr-only">{t("assistant.history.search")}</span>
        <input
          type="search"
          value={input}
          maxLength={MAX_QUERY_CHARS}
          placeholder={t("assistant.history.search")}
          enterKeyHint="search"
          onChange={(e) => setInput(e.target.value)}
        />
      </label>
      {history.isError && !history.data ? (
        <ProblemState kind="error" onRetry={() => void history.refetch()} compact />
      ) : history.isPending ? (
        <SkeletonRows rows={3} />
      ) : rows.length === 0 ? (
        <p className="chat-history__empty" role="status">
          {t(q ? "assistant.history.noMatches" : "assistant.history.empty")}
        </p>
      ) : (
        <ul className="chat-history__list">
          {rows.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="chat-history__row"
                aria-current={c.id === activeId ? "true" : undefined}
                onClick={() => onChoose(c.id)}
              >
                <span className="chat-history__title">
                  {c.title?.trim() || t("assistant.history.untitled")}
                </span>
                <span className="chat-history__time">{historyTime(c.updatedAt, now, intlTag)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {history.hasNextPage ? (
        <button
          type="button"
          className="chat-history__more"
          disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          {t("assistant.history.more")}
        </button>
      ) : null}
    </div>
  );
}

export function ChatHistorySheet({
  open,
  activeId,
  onClose,
  onChoose,
}: {
  open: boolean;
  /** The conversation on screen, marked in the list. */
  activeId: string | null;
  onClose: () => void;
  onChoose: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("assistant.history.title")}
      closeButton
      // Never the search field: opening the list must not raise the keyboard.
      initialFocus={() =>
        document.querySelector<HTMLElement>(".chat-history__row") ??
        document
          .querySelector<HTMLElement>(".chat-history")
          ?.closest<HTMLElement>("[role=dialog]") ??
        null
      }
    >
      <List
        activeId={activeId}
        onChoose={(id) => {
          onChoose(id);
          onClose();
        }}
      />
    </Sheet>
  );
}

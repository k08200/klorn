"use client";

/**
 * Chats (chat-assistant.md §5.7): the conversation list inside the panel —
 * search (titles and message text, on the server), sections (Pinned / Today
 * / Previous 7 days / Older), a running dot while a turn works and an unseen
 * dot once its answer lands, and per-chat Rename / Pin / Delete. Delete is
 * permanent and asks once (founder decision 2026-12-15).
 */

import type { ChatConversationSummary } from "@klorn/contract";
import { useEffect, useId, useRef, useState } from "react";
import { cleanTitle, groupChats, TITLE_MAX_CHARS } from "../../lib/chat-history";
import { useT } from "../../lib/i18n";
import { useChatHistory, useChatHistoryActions } from "../../lib/use-chat-history";
import { Icon, Icons } from "../icons";
import { RelativeTime } from "../relative-time";
import Button from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Menu } from "../ui/menu";

const SEARCH_DEBOUNCE_MS = 250;

function useDebounced(value: string, ms: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export function ChatHistory({
  activeId,
  runningIds,
  unseenIds,
  onSelect,
  onNewChat,
  onDeleted,
  actions = true,
  searchRef,
}: {
  activeId: string | null;
  runningIds: readonly string[];
  unseenIds: readonly string[];
  onSelect: (id: string) => void;
  onNewChat: () => void;
  /** After a delete succeeds, so a host with its own selection can leave the chat. */
  onDeleted?: (id: string) => void;
  /** Rename / Pin / Delete per row (their endpoints need CHAT_PANEL_V2). */
  actions?: boolean;
  searchRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const { t } = useT();
  const [q, setQ] = useState("");
  const query = useDebounced(q, SEARCH_DEBOUNCE_MS);
  const history = useChatHistory(query, true);
  const { patch, remove } = useChatHistoryActions();
  const [renaming, setRenaming] = useState<ChatConversationSummary | null>(null);
  const [deleting, setDeleting] = useState<ChatConversationSummary | null>(null);
  const searchId = useId();
  const groups = groupChats(history.conversations, new Date());
  const running = new Set(runningIds);
  const unseen = new Set(unseenIds);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-pane pb-2">
        <label htmlFor={searchId} className="sr-only">
          {t("chat.history.search")}
        </label>
        <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-control border border-hairline-control bg-surface-panel px-2.5 focus-within:outline-2 focus-within:outline-focus pointer-coarse:min-h-11">
          <Icon icon={Icons.search} size={16} className="text-ink-3" />
          <input
            id={searchId}
            ref={searchRef}
            type="search"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder={t("chat.history.search")}
            className="min-w-0 flex-1 bg-transparent text-role-label text-ink outline-none placeholder:text-ink-3 pointer-coarse:text-field"
          />
        </div>
        <Button variant="secondary" size="sm" onClick={onNewChat}>
          {t("chat.newChat")}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {history.loading ? (
          <p role="status" className="px-3 py-2 text-role-label text-ink-3">
            {t("chat.history.loading")}
          </p>
        ) : history.error ? (
          <div className="flex items-center gap-2 px-3 py-2 text-role-label text-state-danger-ink">
            <span>{t("chat.history.loadFailed")}</span>
            <Button variant="ghost" size="sm" onClick={history.retry}>
              {t("chat.action.retry")}
            </Button>
          </div>
        ) : groups.length === 0 ? (
          <p className="px-3 py-2 text-role-label text-ink-3">
            {query.trim() ? t("chat.history.noMatches") : t("chat.history.empty")}
          </p>
        ) : (
          groups.map(({ group, items }) => (
            <section key={group} aria-label={t(`chat.history.group.${group}`)} className="mt-2">
              <h3 className="px-3 py-1 text-role-caption font-medium text-ink-3">
                {t(`chat.history.group.${group}`)}
              </h3>
              <ul>
                {items.map((conversation) => {
                  const title = conversation.title?.trim() || t("chat.history.untitled");
                  const current = conversation.id === activeId;
                  return (
                    <li key={conversation.id} className="group/row flex items-center gap-1">
                      <button
                        type="button"
                        aria-current={current ? "true" : undefined}
                        onClick={() => onSelect(conversation.id)}
                        className={`focus-ring flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-control px-3 py-1.5 text-left pointer-coarse:min-h-11 ${
                          current ? "bg-selected" : "hover:bg-hover"
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate text-role-label text-ink">
                          {title}
                        </span>
                        {running.has(conversation.id) ? (
                          <span className="shrink-0 text-role-caption text-ink-3">
                            <span
                              aria-hidden="true"
                              className="mr-1 inline-block size-1.5 rounded-full bg-accent-solid motion-safe:animate-pulse"
                            />
                            {t("chat.history.running")}
                          </span>
                        ) : unseen.has(conversation.id) ? (
                          <span className="shrink-0 text-role-caption font-medium text-accent-deep">
                            <span
                              aria-hidden="true"
                              className="mr-1 inline-block size-1.5 rounded-full bg-accent-solid"
                            />
                            {t("chat.history.unseen")}
                          </span>
                        ) : (
                          <RelativeTime
                            date={conversation.updatedAt}
                            className="shrink-0 text-role-caption text-ink-3"
                          />
                        )}
                      </button>
                      {actions && (
                        <Menu
                          label={t("chat.history.actions", { title })}
                          variant="icon"
                          align="end"
                          sections={[
                            {
                              id: "edit",
                              items: [
                                {
                                  id: "rename",
                                  label: t("chat.history.rename"),
                                  onSelect: () => setRenaming(conversation),
                                },
                                {
                                  id: "pin",
                                  label: conversation.pinned
                                    ? t("chat.history.unpin")
                                    : t("chat.history.pin"),
                                  onSelect: () =>
                                    patch.mutate({
                                      id: conversation.id,
                                      body: { pinned: !conversation.pinned },
                                    }),
                                },
                              ],
                            },
                            {
                              id: "danger",
                              items: [
                                {
                                  id: "delete",
                                  label: t("chat.history.delete"),
                                  destructive: true,
                                  disabled: running.has(conversation.id),
                                  onSelect: () => setDeleting(conversation),
                                },
                              ],
                            },
                          ]}
                        >
                          <Icon icon={Icons.more} size={16} />
                        </Menu>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
        {history.hasMore && (
          <div className="px-3 pt-2">
            <Button
              variant="ghost"
              size="sm"
              loading={history.loadingMore}
              onClick={history.loadMore}
            >
              {t("chat.history.loadMore")}
            </Button>
          </div>
        )}
      </div>

      <RenameDialog
        conversation={renaming}
        onClose={() => setRenaming(null)}
        onSave={(title) => {
          if (!renaming) return;
          patch.mutate(
            { id: renaming.id, body: { title } },
            { onSuccess: () => setRenaming(null) },
          );
        }}
        saving={patch.isPending}
        failed={patch.isError}
      />
      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        alert
        title={t("chat.history.deleteTitle")}
        description={t("chat.history.deleteBody", {
          title: deleting?.title?.trim() || t("chat.history.untitled"),
        })}
        dismissible={!remove.isPending}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={remove.isPending}
              onClick={() => setDeleting(null)}
            >
              {t("chat.history.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={() => {
                if (!deleting) return;
                const id = deleting.id;
                remove.mutate(id, {
                  onSuccess: () => {
                    setDeleting(null);
                    onDeleted?.(id);
                  },
                });
              }}
            >
              {t("chat.history.deleteConfirm")}
            </Button>
          </>
        }
      >
        {remove.isError && (
          <p role="alert" className="text-role-label text-state-danger-ink">
            {t("chat.history.deleteFailed")}
          </p>
        )}
      </Dialog>
    </div>
  );
}

function RenameDialog({
  conversation,
  onClose,
  onSave,
  saving,
  failed,
}: {
  conversation: ChatConversationSummary | null;
  onClose: () => void;
  onSave: (title: string) => void;
  saving: boolean;
  failed: boolean;
}) {
  const { t } = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [value, setValue] = useState("");
  useEffect(() => {
    if (conversation) setValue(conversation.title ?? "");
  }, [conversation]);
  const title = cleanTitle(value);

  return (
    <Dialog
      open={conversation !== null}
      onClose={onClose}
      title={t("chat.history.renameTitle")}
      initialFocusRef={inputRef}
      dismissible={!saving}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t("chat.history.cancel")}
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={title === null}
            onClick={() => title && onSave(title)}
          >
            {t("chat.history.save")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (title && !saving) onSave(title);
        }}
      >
        <label htmlFor={inputId} className="mb-1.5 block text-role-label text-ink-2">
          {t("chat.history.renameLabel")}
        </label>
        <input
          id={inputId}
          ref={inputRef}
          value={value}
          maxLength={TITLE_MAX_CHARS}
          onChange={(event) => setValue(event.target.value)}
          className="focus-ring min-h-11 w-full rounded-control border border-hairline-control bg-surface-panel px-3 text-role-body text-ink pointer-coarse:text-field"
        />
        {failed && (
          <p role="alert" className="mt-2 text-role-label text-state-danger-ink">
            {t("chat.history.renameFailed")}
          </p>
        )}
      </form>
    </Dialog>
  );
}

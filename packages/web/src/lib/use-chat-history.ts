"use client";

/**
 * Chats (CHAT_PANEL_V2): the searchable, paged conversation list and its
 * Rename / Pin / Delete. Search covers titles and message text on the server
 * (`?q=`). Delete is permanent and immediate — the confirmation is the UI's
 * job (history.tsx); the server refuses (409) while a turn still runs.
 */

import type { ChatConversationListResponse } from "@klorn/contract";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { getPanelSession, PANEL_CONVERSATION_KEY } from "./assistant-panel-store";
import { conversationsPath, mergePages } from "./chat-history";
import { queryKeys } from "./query-keys";
import { captureClientError } from "./sentry";
import { selectPanelConversation } from "./use-assistant-panel";

/** Under queryKeys.chat.conversations(), so a turn's invalidation refreshes searches too. */
export const chatHistoryKey = (q: string) =>
  [...queryKeys.chat.conversations(), "search", q] as const;

export function useChatHistory(q: string, enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: chatHistoryKey(q.trim()),
    queryFn: ({ pageParam }) =>
      apiFetch<ChatConversationListResponse>(conversationsPath(q, pageParam)),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
  return {
    conversations: mergePages(query.data?.pages ?? []),
    loading: query.isLoading,
    error: query.isError,
    retry: () => void query.refetch(),
    hasMore: query.hasNextPage,
    loadMore: () => void query.fetchNextPage(),
    loadingMore: query.isFetchingNextPage,
  };
}

export function useChatHistoryActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.chat.conversations() });

  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { title?: string | null; pinned?: boolean } }) =>
      apiFetch(`/api/chat/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    onError: (err) => captureClientError(err, { scope: "chat.history.patch" }),
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/chat/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.chat.messages(id) });
      queryClient.removeQueries({ queryKey: queryKeys.chat.pendingActions(id) });
      const selection = getPanelSession().selection;
      if (selection.kind === "id" && selection.id === id) {
        selectPanelConversation({ kind: "new" });
      }
      try {
        if (localStorage.getItem(PANEL_CONVERSATION_KEY) === id) {
          localStorage.removeItem(PANEL_CONVERSATION_KEY);
        }
      } catch {
        // Storage off: nothing remembered.
      }
    },
    onError: (err) => captureClientError(err, { scope: "chat.history.delete" }),
    onSettled: refresh,
  });

  return { patch, remove };
}

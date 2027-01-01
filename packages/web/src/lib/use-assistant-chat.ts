"use client";

// Shared assistant-chat engine used by BOTH the floating AssistantDock (every
// page, bottom-right) and the full /chat page. One hook, one React Query
// cache — opening the dock after using the page (or vice versa) resumes the
// same conversation with no refetch drift. The turn in flight, the chosen
// conversation and the draft live in lib/chat-turn-store.ts, outside any
// component, so leaving the page mid-turn and coming back keeps "Thinking…"
// and shows the reply when it lands.

import type { ChatMessageContext } from "@klorn/contract";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { EventDraft } from "../components/event-draft-card";
import { apiFetch } from "./api";
import { CHAT_CARDS } from "./chat-cards";
import { contextBody } from "./chat-context";
import {
  baseUserCountOf,
  chatViewers,
  getChatSession,
  isAwaitingReply,
  markChatViewing,
  pendingEcho,
  resolveActiveId,
  runningConversationIds,
  selectionAfterDelete,
  subscribeChatSession,
  turnPollInterval,
  updateChatSession,
} from "./chat-turn-store";
import { capCodeForMessage, capTurnFrom, type DailyCapCode } from "./daily-cap";
import { queryKeys } from "./query-keys";
import { captureClientError } from "./sentry";
import { isTasteUsed } from "./taste-notice";

export interface ConversationSummary {
  id: string;
  title: string | null;
  updatedAt: string;
}

export interface AssistantChatMessage {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  metadata: {
    eventDraft?: EventDraft;
    /** A mail clean-up card (read with readMailActionCard: unknown shapes render as text). */
    mailActionDraft?: unknown;
    turnError?: string;
    turnErrorCode?: string;
    /** PendingAction rows (send_email) this turn proposed; each renders an approval card. */
    pendingActionIds?: string[];
  } | null;
  createdAt: string;
}

export interface MessagesResponse {
  messages: AssistantChatMessage[];
  /** True while the server is still running an assistant turn for this conversation. */
  turnInFlight?: boolean;
}

interface TurnResponse {
  reply: string;
  eventDraft: EventDraft | null;
  error?: string;
  /** DAILY_COST_CAP_FREE | DAILY_COST_CAP when the daily AI allowance is spent; absent on an older API. */
  errorCode?: string;
  pendingActionIds?: string[];
}

type InputUpdate = string | ((prev: string) => string);

function setChatInput(update: InputUpdate): void {
  updateChatSession((prev) => ({
    input: typeof update === "function" ? update(prev.input) : update,
  }));
}

/**
 * Runs one turn at module scope: a view that unmounts mid-turn does not stop
 * it, and the next view to mount picks up its state from the store.
 */
async function runTurn(
  queryClient: QueryClient,
  text: string,
  activeId: string | null,
  context: ChatMessageContext | null,
  onSendError?: () => void,
): Promise<void> {
  const cached = activeId
    ? queryClient.getQueryData<MessagesResponse>(queryKeys.chat.messages(activeId))
    : undefined;
  updateChatSession({
    sendError: false,
    input: "",
    handed: null,
    pending: {
      conversationId: activeId,
      text,
      baseUserCount: activeId ? baseUserCountOf(cached?.messages) : 0,
    },
  });
  let id = activeId;
  try {
    if (!id) {
      const created = await apiFetch<ConversationSummary>("/api/chat/conversations", {
        method: "POST",
      });
      const newId = created.id;
      id = newId;
      updateChatSession((prev) => ({
        selection: { kind: "id", id: newId },
        pending: prev.pending ? { ...prev.pending, conversationId: newId } : prev.pending,
      }));
    }
    const turn = await apiFetch<TurnResponse>(`/api/chat/conversations/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        ...(context ? { context } : {}),
        // This client renders the clean-up and calendar change cards; without
        // them the API adds a line telling the user where to confirm (the Mac app).
        cards: CHAT_CARDS,
      }),
    });
    updateChatSession({ capTurn: capTurnFrom(turn) });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.messages(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.conversations() }),
      ...(turn.pendingActionIds?.length
        ? [queryClient.invalidateQueries({ queryKey: queryKeys.chat.pendingActions(id) })]
        : []),
    ]);
    if (chatViewers() === 0) updateChatSession({ unseenReply: true });
  } catch (err) {
    console.error("[CHAT] send failed:", err);
    captureClientError(err);
    // Never eat the user's words: put the failed message back in the box.
    updateChatSession((prev) => ({
      input: prev.input.trim() ? prev.input : text,
      // A used-up week is no failure: the notice says it.
      sendError: !isTasteUsed(err),
    }));
    onSendError?.();
    // The server may have stored the message before failing: show what it has.
    if (id) void queryClient.invalidateQueries({ queryKey: queryKeys.chat.messages(id) });
  } finally {
    updateChatSession({ pending: null });
  }
}

export function useAssistantChat(options?: {
  enabled?: boolean;
  onSendError?: () => void;
  /** Id of the mail the user is currently reading, so "this email" resolves. */
  contextEmailId?: string | null;
}) {
  const enabled = options?.enabled ?? true;
  const contextEmailId = options?.contextEmailId ?? null;
  const onSendError = options?.onSendError;
  const queryClient = useQueryClient();
  const session = useSyncExternalStore(subscribeChatSession, getChatSession, getChatSession);

  // A view that shows the thread counts as seeing the reply when it lands.
  useEffect(() => (enabled ? markChatViewing() : undefined), [enabled]);

  const conversationsQuery = useQuery({
    queryKey: queryKeys.chat.conversations(),
    queryFn: () => apiFetch<{ conversations: ConversationSummary[] }>("/api/chat/conversations"),
    enabled,
  });

  // Latest conversation resumes by default; "New chat" starts an empty one.
  const activeId = resolveActiveId(
    session.selection,
    conversationsQuery.data?.conversations[0]?.id ?? null,
  );

  const messagesQuery = useQuery({
    queryKey: queryKeys.chat.messages(activeId ?? "none"),
    queryFn: () => apiFetch<MessagesResponse>(`/api/chat/conversations/${activeId}/messages`),
    enabled: enabled && !!activeId,
    // A turn still running on the server (sent before a reload, or from
    // another tab): re-read until it lands.
    refetchInterval: (query) => turnPollInterval(query.state.data),
  });

  const messages = messagesQuery.data?.messages ?? [];
  const sending = isAwaitingReply(session.pending, activeId, messagesQuery.data?.turnInFlight);
  const busy = sending || session.pending !== null;

  const send = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text || getChatSession().pending) return;
      const context =
        contextBody(getChatSession().context) ??
        (contextEmailId ? { emailId: contextEmailId } : null);
      void runTurn(queryClient, text, activeId, context, onSendError);
    },
    [queryClient, activeId, contextEmailId, onSendError],
  );

  const newChat = useCallback(
    () => updateChatSession({ selection: { kind: "new" }, context: null }),
    [],
  );

  /** Opens an earlier conversation (the Chats list). */
  const select = useCallback(
    (id: string) =>
      updateChatSession({ selection: { kind: "id", id }, sendError: false, context: null }),
    [],
  );

  /** A conversation was deleted from the Chats list: leave it if it is on screen. */
  const forget = useCallback(
    (deletedId: string) =>
      updateChatSession((prev) => ({
        selection: selectionAfterDelete(prev.selection, activeId, deletedId),
      })),
    [activeId],
  );

  /** The cap code an assistant bubble stands for; null renders it as written. */
  const capCodeFor = (message: AssistantChatMessage): DailyCapCode | null =>
    capCodeForMessage(message, session.capTurn);

  return {
    activeId,
    input: session.input,
    setInput: setChatInput,
    /** What the questions are about (handed over with one); null takes it away. */
    context: session.context,
    clearContext: () => updateChatSession({ context: null }),
    send,
    newChat,
    select,
    forget,
    /** Conversations with a turn running (the Chats list's running dot). */
    runningIds: runningConversationIds(session.pending, activeId, messagesQuery.data?.turnInFlight),
    pendingText: pendingEcho(session.pending, activeId, messages),
    sendError: session.sendError,
    capCodeFor,
    /** Waiting on a reply in the thread on screen. */
    sending,
    /** A turn is running anywhere: one at a time. */
    busy,
    messages,
    messagesLoading: !!activeId && messagesQuery.isLoading,
  };
}

"use client";

/**
 * The Assistant panel's engine (CHAT_PANEL_V2): the conversation on screen,
 * its messages, the live turn (steps and sources from the SSE stream when
 * CHAT_STEPS_ENABLED, else the plain JSON turn), Stop, and the history
 * actions. Turns run at module scope (lib/assistant-panel-store.ts), so
 * closing the panel or changing route mid-turn does not stop them.
 */

import type { ChatDoneEventData, ChatFeaturesResponse } from "@klorn/contract";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { API_BASE, apiFetch, authHeaders } from "./api";
import {
  applyTurnFrame,
  getPanelSession,
  type LiveTurn,
  markPanelViewing,
  newLiveTurn,
  PANEL_CONVERSATION_KEY,
  panelViewers,
  rekeyNewTurn,
  selectionFromStorage,
  subscribePanelSession,
  turnKey,
  updatePanelSession,
  withFlag,
  withTurn,
} from "./assistant-panel-store";
import { CHAT_CARDS } from "./chat-cards";
import { type AssistantContext, contextBody } from "./chat-context";
import { streamTurn } from "./chat-stream";
import {
  baseUserCountOf,
  type ChatSelection,
  pendingEcho,
  resolveActiveId,
  turnPollInterval,
} from "./chat-turn-store";
import { capCodeForMessage, capTurnFrom, type DailyCapCode } from "./daily-cap";
import { queryKeys } from "./query-keys";
import { captureClientError } from "./sentry";
import { isTasteUsed, noteTasteRefusal } from "./taste-notice";
import { activeUiLocale } from "./ui-locale";
import type { AssistantChatMessage, MessagesResponse } from "./use-assistant-chat";
import { trackWrite } from "./writes-in-flight";

const persistSelection = (selection: ChatSelection) => {
  try {
    if (selection.kind === "id") localStorage.setItem(PANEL_CONVERSATION_KEY, selection.id);
    else localStorage.removeItem(PANEL_CONVERSATION_KEY);
  } catch {
    // Private mode / storage off: the choice just does not survive a reload.
  }
};

export function selectPanelConversation(selection: ChatSelection): void {
  persistSelection(selection);
  updatePanelSession((prev) => ({
    selection,
    unseen: selection.kind === "id" ? withFlag(prev.unseen, selection.id, false) : prev.unseen,
  }));
}

const setTurn = (key: string, update: (turn: LiveTurn) => LiveTurn | null) =>
  updatePanelSession((prev) => {
    const turn = prev.turns[key];
    return turn ? { turns: withTurn(prev.turns, key, update(turn)) } : {};
  });

/** apiFetch's error text starts with the status: "API 409: …". */
const statusOf = (err: unknown): number | null => {
  const match = /^API (\d{3})/.exec(err instanceof Error ? err.message : "");
  return match ? Number(match[1]) : null;
};

async function runPanelTurn(
  queryClient: QueryClient,
  text: string,
  activeId: string | null,
  context: AssistantContext | null,
  features: ChatFeaturesResponse,
): Promise<void> {
  const cached = activeId
    ? queryClient.getQueryData<MessagesResponse>(queryKeys.chat.messages(activeId))
    : undefined;
  const now = Date.now();
  updatePanelSession((prev) => ({
    input: "",
    failed: withFlag(prev.failed, turnKey(activeId), false),
    turns: withTurn(
      prev.turns,
      turnKey(activeId),
      newLiveTurn(activeId, text, activeId ? baseUserCountOf(cached?.messages) : 0, now),
    ),
  }));
  let id = activeId;
  try {
    if (!id) {
      const created = await apiFetch<{ id: string }>("/api/chat/conversations", {
        method: "POST",
      });
      const newId = created.id;
      id = newId;
      persistSelection({ kind: "id", id: newId });
      updatePanelSession((prev) => ({
        selection: prev.selection.kind === "new" ? { kind: "id", id: newId } : prev.selection,
        turns: rekeyNewTurn(prev.turns, newId),
      }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.chat.conversations() });
    }
    const conversationId = id;
    const ctx = contextBody(context);
    const body = { text, ...(ctx ? { context: ctx } : {}), cards: CHAT_CARDS };
    let done: Omit<ChatDoneEventData, "messageId"> | null;
    if (features.steps) {
      done = await streamTurn(
        {
          conversationId,
          body,
          onFrame: (frame) => setTurn(conversationId, (t) => applyTurnFrame(t, frame, Date.now())),
          onReconnect: () => setTurn(conversationId, (t) => ({ ...t, phase: "reconnecting" })),
        },
        {
          fetch: (input, init) => trackWrite(fetch(input, init)),
          base: API_BASE,
          headers: () => authHeaders({ "Accept-Language": activeUiLocale() }),
        },
      );
    } else {
      done = await apiFetch<Omit<ChatDoneEventData, "messageId">>(
        `/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`,
        { method: "POST", body: JSON.stringify(body) },
      );
    }
    if (done) updatePanelSession({ capTurn: capTurnFrom(done) });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.messages(conversationId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.conversations() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.chat.pendingActions(conversationId) }),
    ]);
    const visible = (() => {
      const session = getPanelSession();
      return (
        panelViewers() > 0 &&
        session.selection.kind === "id" &&
        session.selection.id === conversationId
      );
    })();
    if (!visible) {
      updatePanelSession((prev) => ({ unseen: withFlag(prev.unseen, conversationId, true) }));
    }
  } catch (err) {
    // Another tab (or a reconnect) is already answering this conversation:
    // not a failure — the thread polls while the server reports it in flight.
    if (isTasteUsed(err)) {
      noteTasteRefusal(err);
      // Nothing was asked: the words are back in the box.
      updatePanelSession((prev) => ({ input: prev.input.trim() ? prev.input : text }));
    } else if (statusOf(err) !== 409) {
      console.error("[CHAT] panel send failed:", err);
      captureClientError(err, { scope: "chat.panel.send" });
      updatePanelSession((prev) => ({
        input: prev.input.trim() ? prev.input : text,
        failed: withFlag(prev.failed, turnKey(id), true),
      }));
    }
    if (id) void queryClient.invalidateQueries({ queryKey: queryKeys.chat.messages(id) });
  } finally {
    updatePanelSession((prev) => ({
      turns: withTurn(prev.turns, turnKey(id), null),
    }));
  }
}

export interface UseAssistantPanelOptions {
  enabled: boolean;
  features: ChatFeaturesResponse;
  context: AssistantContext | null;
}

export function useAssistantPanel({ enabled, features, context }: UseAssistantPanelOptions) {
  const queryClient = useQueryClient();
  const session = useSyncExternalStore(subscribePanelSession, getPanelSession, getPanelSession);

  useEffect(() => (enabled ? markPanelViewing() : undefined), [enabled]);

  // The conversation chosen before a reload (first mount only).
  useEffect(() => {
    if (getPanelSession().selection.kind !== "latest") return;
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(PANEL_CONVERSATION_KEY);
    } catch {
      stored = null;
    }
    const selection = selectionFromStorage(stored);
    if (selection.kind === "id") updatePanelSession({ selection });
  }, []);

  const conversationsQuery = useQuery({
    queryKey: queryKeys.chat.conversations(),
    queryFn: () => apiFetch<{ conversations: { id: string }[] }>("/api/chat/conversations"),
    enabled,
  });

  const activeId = resolveActiveId(
    session.selection,
    conversationsQuery.data?.conversations[0]?.id ?? null,
  );

  useEffect(() => {
    if (enabled && activeId && session.unseen[activeId]) {
      updatePanelSession((prev) => ({ unseen: withFlag(prev.unseen, activeId, false) }));
    }
  }, [enabled, activeId, session.unseen]);

  const messagesQuery = useQuery({
    queryKey: queryKeys.chat.messages(activeId ?? "none"),
    queryFn: async () => {
      try {
        return await apiFetch<MessagesResponse>(
          `/api/chat/conversations/${encodeURIComponent(activeId ?? "")}/messages`,
        );
      } catch (err) {
        // The remembered conversation was deleted (here or elsewhere): start fresh.
        if (statusOf(err) === 404) selectPanelConversation({ kind: "latest" });
        throw err;
      }
    },
    enabled: enabled && !!activeId,
    refetchInterval: (query) => turnPollInterval(query.state.data),
  });

  const messages: AssistantChatMessage[] = messagesQuery.data?.messages ?? [];
  const liveTurn: LiveTurn | null = session.turns[turnKey(activeId)] ?? null;
  const serverTurn = messagesQuery.data?.turnInFlight === true;
  const busyHere = liveTurn !== null || serverTurn;

  const send = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text) return;
      const session = getPanelSession();
      // One turn per conversation (the server's 409 rule); other chats stay free.
      if (session.turns[turnKey(activeId)]) return;
      void runPanelTurn(queryClient, text, activeId, context, features);
    },
    [queryClient, activeId, context, features],
  );

  /** Asks in a new conversation, whatever the panel had open. */
  const sendNew = useCallback(
    (raw: string) => {
      const text = raw.trim();
      if (!text || getPanelSession().turns[turnKey(null)]) return;
      selectPanelConversation({ kind: "new" });
      void runPanelTurn(queryClient, text, null, context, features);
    },
    [queryClient, context, features],
  );

  const stop = useCallback(() => {
    if (!activeId || !features.steps) return;
    setTurn(activeId, (t) => ({ ...t, stopping: true }));
    void apiFetch(`/api/chat/conversations/${encodeURIComponent(activeId)}/turn/cancel`, {
      method: "POST",
      body: "{}",
    }).catch((err) => {
      captureClientError(err, { scope: "chat.panel.cancel" });
      setTurn(activeId, (t) => ({ ...t, stopping: false }));
    });
  }, [activeId, features.steps]);

  const echoTurn = liveTurn
    ? {
        conversationId: liveTurn.conversationId,
        text: liveTurn.text,
        baseUserCount: liveTurn.baseUserCount,
      }
    : null;

  return {
    activeId,
    input: session.input,
    setInput: (update: string | ((prev: string) => string)) =>
      updatePanelSession((prev) => ({
        input: typeof update === "function" ? update(prev.input) : update,
      })),
    send,
    sendNew,
    stop,
    /** Stop is offered only where the server can cancel (CHAT_STEPS_ENABLED). */
    canStop: features.steps && liveTurn !== null && liveTurn.conversationId !== null,
    newChat: () => selectPanelConversation({ kind: "new" }),
    select: (id: string) => selectPanelConversation({ kind: "id", id }),
    messages,
    messagesLoading: !!activeId && messagesQuery.isLoading,
    liveTurn,
    /** Waiting on a reply on screen: this tab's turn or the server's. */
    busyHere,
    pendingText: pendingEcho(echoTurn, activeId, messages),
    sendFailed: session.failed[turnKey(activeId)] === true,
    runningIds: Object.keys(session.turns),
    unseenIds: Object.keys(session.unseen),
    capCodeFor: (message: AssistantChatMessage): DailyCapCode | null =>
      capCodeForMessage(message, session.capTurn),
  };
}

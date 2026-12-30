/**
 * The assistant chat's session state, kept OUTSIDE any component.
 *
 * A turn used to live in the chat view's own state (the echoed message, the
 * mutation's pending flag), so leaving the page mid-turn threw both away: on
 * return there was no "Thinking…", and the reply only showed after a manual
 * refresh, although the server had kept working. Here the turn, the chosen
 * conversation and the composer draft live at module scope, shared by the
 * Chat page and the floating dock and surviving every route change; the
 * request itself runs here too, so nothing aborts it when a view unmounts.
 *
 * Pure parts are exported for the api vitest suite.
 */

import type { AssistantContext } from "./chat-context";
import type { CapTurn } from "./daily-cap";

/** Which conversation the chat shows. */
export type ChatSelection = { kind: "latest" } | { kind: "new" } | { kind: "id"; id: string };

/** A turn on its way: the user's words, echoed until the server's copy arrives. */
export interface PendingTurn {
  /** Null until a new conversation has been created for it. */
  conversationId: string | null;
  text: string;
  /** USER messages the thread held when this was sent (null: not loaded). */
  baseUserCount: number | null;
}

export interface ChatSessionState {
  selection: ChatSelection;
  input: string;
  /** What this conversation's questions are about, handed over with one. */
  context: AssistantContext | null;
  /** The words last handed over: a next question replaces them while untouched. */
  handed: string | null;
  pending: PendingTurn | null;
  sendError: boolean;
  capTurn: CapTurn | null;
  /** A reply landed while no chat surface was on screen (the dock shows a dot). */
  unseenReply: boolean;
}

const INITIAL: ChatSessionState = {
  selection: { kind: "latest" },
  input: "",
  context: null,
  handed: null,
  pending: null,
  sendError: false,
  capTurn: null,
  unseenReply: false,
};

let state: ChatSessionState = INITIAL;
const listeners = new Set<() => void>();
let viewers = 0;

export function getChatSession(): ChatSessionState {
  return state;
}

export function subscribeChatSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateChatSession(
  patch: Partial<ChatSessionState> | ((prev: ChatSessionState) => Partial<ChatSessionState>),
): void {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** The composer after a hand-over: words typed by the user are never lost. */
export function handedInput(current: string, handed: string, before: string | null): string {
  const text = handed.trim();
  const typed = current.trim();
  if (!typed || typed === before) return text;
  return text ? `${typed}\n${text}` : current;
}

/**
 * A question from another page, for the Chat page to open with: the words wait
 * in the composer and nothing is sent. A question about something, or a new
 * one, starts its own conversation. With neither, the chat opens as it was.
 */
export function handToChat(text: string, about?: AssistantContext | null): void {
  if (!text.trim() && !about) {
    if (about === null) updateChatSession({ context: null });
    return;
  }
  updateChatSession((prev) => ({
    selection: { kind: "new" },
    sendError: false,
    input: handedInput(prev.input, text, prev.handed),
    handed: text.trim() || null,
    context: about ?? null,
  }));
}

/** Words in the assistant's box that no button put there. */
export const chatWordsWait = (): boolean =>
  state.input.trim() !== "" && state.input.trim() !== state.handed;

/** Back to a fresh session (sign-out, tests). */
export function resetChatSession(): void {
  state = INITIAL;
  viewers = 0;
  for (const listener of listeners) listener();
}

/**
 * A chat surface is on screen (the Chat page, the open dock) while the
 * returned cleanup has not run. A reply that lands with none on screen is
 * flagged unseen; showing a surface clears the flag.
 */
export function markChatViewing(): () => void {
  viewers++;
  if (state.unseenReply) updateChatSession({ unseenReply: false });
  return () => {
    viewers = Math.max(0, viewers - 1);
  };
}

export function chatViewers(): number {
  return viewers;
}

/** The conversation on screen: the chosen one, else the latest, none for a new chat. */
export function resolveActiveId(selection: ChatSelection, latestId: string | null): string | null {
  if (selection.kind === "id") return selection.id;
  if (selection.kind === "new") return null;
  return latestId;
}

interface MessageLike {
  role: string;
  content: string;
}

const userCount = (messages: readonly MessageLike[]) =>
  messages.filter((m) => m.role === "USER").length;

export function baseUserCountOf(messages: readonly MessageLike[] | undefined): number | null {
  return messages ? userCount(messages) : null;
}

/**
 * The echo of the user's own words while the turn runs, or null once the
 * thread on screen holds the server's copy (or it is another thread). The
 * server stores the user message before it answers, so a poll can bring it in
 * before the reply: counting USER messages keeps "yes" sent twice from
 * hiding behind the first "yes".
 */
export function pendingEcho(
  pending: PendingTurn | null,
  activeId: string | null,
  messages: readonly MessageLike[],
): string | null {
  if (!pending) return null;
  if (pending.conversationId !== null && pending.conversationId !== activeId) return null;
  if (pending.baseUserCount !== null) {
    return userCount(messages) > pending.baseUserCount ? null : pending.text;
  }
  const lastUser = [...messages].reverse().find((m) => m.role === "USER");
  return lastUser?.content.trim() === pending.text ? null : pending.text;
}

/** How often to re-read the thread: every 2s while the server says a turn runs. */
export const TURN_POLL_MS = 2_000;

export function turnPollInterval(data: { turnInFlight?: boolean } | undefined): number | false {
  return data?.turnInFlight === true ? TURN_POLL_MS : false;
}

/**
 * The thread is waiting on an answer: this tab sent a turn for it, or the
 * server reports one running (sent before a reload, from another tab).
 */
export function isAwaitingReply(
  pending: PendingTurn | null,
  activeId: string | null,
  turnInFlight: boolean | undefined,
): boolean {
  if (pending && (pending.conversationId === null || pending.conversationId === activeId)) {
    return true;
  }
  return turnInFlight === true;
}

/**
 * The conversations a turn is running in, for the Chats list's running dot
 * (and to keep Delete off them: the server refuses it with 409). This tab's
 * own turn, plus the thread on screen while the server reports one.
 */
export function runningConversationIds(
  pending: PendingTurn | null,
  activeId: string | null,
  activeTurnInFlight: boolean | undefined,
): string[] {
  const ids = new Set<string>();
  if (pending?.conversationId) ids.add(pending.conversationId);
  if (activeId && activeTurnInFlight === true) ids.add(activeId);
  return [...ids];
}

/**
 * The selection once a conversation is deleted from the Chats list: the
 * thread on screen was the deleted one → an empty new chat (falling back to
 * "latest" could land on the deleted row until the list refetches);
 * otherwise unchanged.
 */
export function selectionAfterDelete(
  selection: ChatSelection,
  activeId: string | null,
  deletedId: string,
): ChatSelection {
  return activeId === deletedId ? { kind: "new" } : selection;
}

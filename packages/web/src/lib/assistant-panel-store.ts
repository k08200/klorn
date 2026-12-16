/**
 * The Assistant panel's session state (CHAT_PANEL_V2), kept outside any
 * component like lib/chat-turn-store.ts does for the legacy chat: a turn, its
 * live steps and sources, the chosen conversation and the composer draft
 * survive the panel closing and every route change.
 *
 * Unlike the legacy store, turns are tracked PER CONVERSATION
 * (chat-assistant.md §9): a turn running in one chat does not block asking in
 * another; the server still allows one turn per conversation (409
 * TURN_IN_FLIGHT), and so does this store.
 *
 * Pure parts are exported for the api vitest suite.
 */

import type { ChatSource, ChatTurnEventFrame } from "@klorn/contract";
import { applyStepEvent, type TraceStep } from "./chat-step-model";
import type { ChatSelection } from "./chat-turn-store";
import type { CapTurn } from "./daily-cap";

/** The key of a turn whose conversation is still being created. */
export const NEW_CHAT_KEY = "new";

export type LiveTurnPhase =
  /** POST sent, nothing back yet. */
  | "sending"
  /** Events arriving. */
  | "streaming"
  /** The stream dropped; replaying from the last event. */
  | "reconnecting";

export interface LiveTurn {
  /** Null until the conversation for a new chat exists. */
  conversationId: string | null;
  text: string;
  /** USER messages the thread held when this was sent (null: not loaded). */
  baseUserCount: number | null;
  steps: TraceStep[];
  sources: ChatSource[];
  phase: LiveTurnPhase;
  /** The user pressed Stop; the server stops before its next round. */
  stopping: boolean;
  startedAt: number;
  /** Last event (or the send itself), for the 15 s "still working" line. */
  lastActivityAt: number;
}

export interface PanelSessionState {
  selection: ChatSelection;
  input: string;
  /** Running turns by conversation id (NEW_CHAT_KEY before it has one). */
  turns: Readonly<Record<string, LiveTurn>>;
  /** Conversations whose last send failed (the composer shows the error). */
  failed: Readonly<Record<string, true>>;
  /** Replies that landed while their conversation was not on screen. */
  unseen: Readonly<Record<string, true>>;
  capTurn: CapTurn | null;
}

export const INITIAL_PANEL_SESSION: PanelSessionState = {
  selection: { kind: "latest" },
  input: "",
  turns: {},
  failed: {},
  unseen: {},
  capTurn: null,
};

let state: PanelSessionState = INITIAL_PANEL_SESSION;
const listeners = new Set<() => void>();
let viewers = 0;

export function getPanelSession(): PanelSessionState {
  return state;
}

export function subscribePanelSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updatePanelSession(
  patch: Partial<PanelSessionState> | ((prev: PanelSessionState) => Partial<PanelSessionState>),
): void {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export function resetPanelSession(): void {
  state = INITIAL_PANEL_SESSION;
  viewers = 0;
  for (const listener of listeners) listener();
}

/** A panel is on screen while the returned cleanup has not run. */
export function markPanelViewing(): () => void {
  viewers++;
  return () => {
    viewers = Math.max(0, viewers - 1);
  };
}

export function panelViewers(): number {
  return viewers;
}

/** The key a conversation's turn is stored under. */
export const turnKey = (conversationId: string | null): string => conversationId ?? NEW_CHAT_KEY;

/** A new turn, as sent. */
export function newLiveTurn(
  conversationId: string | null,
  text: string,
  baseUserCount: number | null,
  now: number,
): LiveTurn {
  return {
    conversationId,
    text,
    baseUserCount,
    steps: [],
    sources: [],
    phase: "sending",
    stopping: false,
    startedAt: now,
    lastActivityAt: now,
  };
}

/** The turn after one stream frame. */
export function applyTurnFrame(turn: LiveTurn, frame: ChatTurnEventFrame, now: number): LiveTurn {
  const event = frame.event;
  const next: LiveTurn = { ...turn, phase: "streaming", lastActivityAt: now };
  if (event.type === "step.start" || event.type === "step.end") {
    next.steps = applyStepEvent(turn.steps, event);
  } else if (event.type === "sources") {
    next.sources = event.data.items;
  }
  return next;
}

/** The turns map with `key` replaced (or dropped, for null). */
export function withTurn(
  turns: Readonly<Record<string, LiveTurn>>,
  key: string,
  turn: LiveTurn | null,
): Record<string, LiveTurn> {
  const next = { ...turns };
  if (turn) next[key] = turn;
  else delete next[key];
  return next;
}

/** A new chat's turn moves to its conversation's key once the conversation exists. */
export function rekeyNewTurn(
  turns: Readonly<Record<string, LiveTurn>>,
  conversationId: string,
): Record<string, LiveTurn> {
  const turn = turns[NEW_CHAT_KEY];
  if (!turn) return { ...turns };
  const next = withTurn(turns, NEW_CHAT_KEY, null);
  next[conversationId] = { ...turn, conversationId };
  return next;
}

/** A flag set with `key` on or off. */
export function withFlag(
  flags: Readonly<Record<string, true>>,
  key: string,
  on: boolean,
): Record<string, true> {
  const next = { ...flags };
  if (on) next[key] = true;
  else delete next[key];
  return next;
}

/** Where the chosen conversation is remembered across reloads (§4: state survives a refresh). */
export const PANEL_CONVERSATION_KEY = "klorn.assistant.conversation";

/** The remembered selection: a conversation id, else the latest. */
export function selectionFromStorage(raw: string | null): ChatSelection {
  return raw && /^[\w-]{1,64}$/.test(raw) ? { kind: "id", id: raw } : { kind: "latest" };
}

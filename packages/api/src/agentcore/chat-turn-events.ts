/**
 * Chat turns in flight, and the event stream each one emits
 * (chat-assistant.md §12 A1, A3, A4).
 *
 * One registry entry per conversation: when the turn started, the
 * AbortController that cancels it (POST …/turn/cancel), and a sequenced
 * buffer of its events (step.start / step.end / sources / card / done /
 * error). The POST that runs the turn streams them as SSE when the client
 * asks for `text/event-stream`; a client that reconnects replays the buffer
 * from `GET …/turn/events?after=<seq>` and then follows it live.
 *
 * In-process on purpose: the API runs as a single instance (render.yaml). A
 * turn is not tied to its HTTP request — it finishes and persists its reply
 * even if every listener has left. A finished turn's buffer is kept briefly so
 * a client that dropped just before `done` can still replay it.
 */

import type { ChatStep, ChatStepKind, ChatTurnEvent } from "@klorn/contract";

export interface TurnEventRecord {
  seq: number;
  event: ChatTurnEvent;
}

type Listener = (record: TurnEventRecord) => void;

interface TurnState {
  userId: string;
  startedAt: number;
  controller: AbortController;
  events: TurnEventRecord[];
  nextSeq: number;
  listeners: Set<Listener>;
  finishedAt: number | null;
}

/** A turn older than this is treated as gone (defense against a leaked entry). */
export const TURN_IN_FLIGHT_MAX_MS = 10 * 60 * 1000;
/** How long a finished turn's events stay replayable. */
export const FINISHED_TURN_REPLAY_MS = 60 * 1000;
/** Events buffered per turn (a turn makes at most ~50: 24 tool steps × 2 + a few). */
const MAX_BUFFERED_EVENTS = 500;

const turns = new Map<string, TurnState>();

function expired(state: TurnState, now: number): boolean {
  if (state.finishedAt !== null) return now - state.finishedAt > FINISHED_TURN_REPLAY_MS;
  return now - state.startedAt > TURN_IN_FLIGHT_MAX_MS;
}

/** The live entry for a conversation, dropping (and aborting) an expired one. */
function current(conversationId: string, now: number): TurnState | undefined {
  const state = turns.get(conversationId);
  if (!state) return undefined;
  if (expired(state, now)) {
    if (state.finishedAt === null) state.controller.abort();
    turns.delete(conversationId);
    return undefined;
  }
  return state;
}

/** Whether a turn for this conversation is still running. */
export function turnRunning(conversationId: string, now = Date.now()): boolean {
  const state = current(conversationId, now);
  return state !== undefined && state.finishedAt === null;
}

export interface TurnHandle {
  /** Aborted by cancelTurn; the engine checks it before each round and tool call. */
  readonly signal: AbortSignal;
  emit(event: ChatTurnEvent): void;
  /** Ends the turn: no more events, listeners released, conversation free for the next turn. */
  finish(): void;
}

/**
 * Register a turn for this conversation. Null when one is already running —
 * the caller answers 409 TURN_IN_FLIGHT.
 */
export function beginTurn(
  conversationId: string,
  userId: string,
  now = Date.now(),
): TurnHandle | null {
  if (turnRunning(conversationId, now)) return null;
  const state: TurnState = {
    userId,
    startedAt: now,
    controller: new AbortController(),
    events: [],
    nextSeq: 1,
    listeners: new Set(),
    finishedAt: null,
  };
  turns.set(conversationId, state);
  return {
    signal: state.controller.signal,
    emit(event) {
      if (state.finishedAt !== null) return;
      const record = { seq: state.nextSeq++, event };
      state.events.push(record);
      if (state.events.length > MAX_BUFFERED_EVENTS) state.events.shift();
      for (const listener of state.listeners) {
        try {
          listener(record);
        } catch {
          // A broken listener (closed socket) must not stop the turn.
          state.listeners.delete(listener);
        }
      }
    },
    finish() {
      if (state.finishedAt !== null) return;
      // The entry stays (replayable) until it expires or the next turn replaces it.
      state.finishedAt = Date.now();
      state.listeners.clear();
    },
  };
}

/** Stop the running turn before its next round. False when none is running for this user. */
export function cancelTurn(conversationId: string, userId: string, now = Date.now()): boolean {
  const state = current(conversationId, now);
  if (!state || state.finishedAt !== null || state.userId !== userId) return false;
  state.controller.abort();
  return true;
}

export interface TurnReplay {
  /** Buffered events with seq > after, oldest first. */
  records: TurnEventRecord[];
  /** Whether the turn is still running (follow it with subscribe). */
  running: boolean;
}

/** The events after `after` for this user's turn, or null when there is nothing to replay. */
export function replayTurn(
  conversationId: string,
  userId: string,
  after: number,
  now = Date.now(),
): TurnReplay | null {
  const state = current(conversationId, now);
  if (!state || state.userId !== userId) return null;
  const records = state.events.filter((r) => r.seq > after);
  const running = state.finishedAt === null;
  if (!running && records.length === 0) return null;
  return { records, running };
}

/**
 * Follow a running turn. Returns the unsubscribe function, or null when the
 * turn already finished (nothing more will come).
 */
export function subscribeTurn(conversationId: string, listener: Listener): (() => void) | null {
  const state = turns.get(conversationId);
  if (!state || state.finishedAt !== null) return null;
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

/** Test hook: forget every turn. */
export function resetTurnsForTest(): void {
  turns.clear();
}

/** One SSE frame. `id` is the seq a reconnect passes back as `after`. */
export function sseFrame(record: TurnEventRecord): string {
  return `id: ${record.seq}\nevent: ${record.event.type}\ndata: ${JSON.stringify(record.event.data)}\n\n`;
}

// ─── Steps (A3) ────────────────────────────────────────────────────────────

const STEP_KINDS: Record<string, { kind: ChatStepKind; label: string }> = {
  list_emails: { kind: "search", label: "Searched mail" },
  list_matters: { kind: "search", label: "Looked through your mail" },
  read_email: { kind: "read", label: "Read an email" },
  read_thread: { kind: "read_thread", label: "Read a conversation" },
  list_events: { kind: "calendar", label: "Checked the calendar" },
  check_calendar_conflicts: { kind: "calendar", label: "Checked for conflicts" },
  team_availability: { kind: "calendar", label: "Checked team availability" },
  create_event: { kind: "draft", label: "Drafted an event" },
  propose_send_email: { kind: "draft", label: "Drafted an email" },
  propose_mail_action: { kind: "cleanup", label: "Prepared a clean-up" },
  undo_last_mail_action: { kind: "cleanup", label: "Prepared an undo" },
  sender_context: { kind: "other", label: "Looked up the sender" },
  classify_emails: { kind: "other", label: "Sorted mail" },
  generate_briefing: { kind: "other", label: "Read the briefing" },
  get_current_time: { kind: "other", label: "Checked the time" },
};

export interface StepStart {
  id: string;
  kind: ChatStepKind;
  label: string;
  account?: string;
}

/** The step a tool call opens. `index` numbers the turn's steps from 1. */
export function stepFor(toolName: string, args: Record<string, unknown>, index: number): StepStart {
  const known = STEP_KINDS[toolName] ?? { kind: "other" as const, label: "Worked on it" };
  const account =
    typeof args.account === "string" && args.account.trim()
      ? args.account.trim().slice(0, 200)
      : undefined;
  return { id: `t${index}`, ...known, ...(account ? { account } : {}) };
}

/** How many results a tool returned, when its result says (mails, messages, events). */
export function stepCount(raw: string): number | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (Array.isArray(parsed)) return parsed.length;
  if (typeof parsed !== "object" || parsed === null || "error" in parsed) return undefined;
  const obj = parsed as Record<string, unknown>;
  for (const key of ["emails", "messages", "events"]) {
    const list = obj[key];
    if (Array.isArray(list)) return list.length;
  }
  return undefined;
}

/** A finished step as stored in metadata.steps. */
export function finishedStep(start: StepStart, ms: number, count: number | undefined): ChatStep {
  return { ...start, ms, ...(count !== undefined ? { count } : {}) };
}

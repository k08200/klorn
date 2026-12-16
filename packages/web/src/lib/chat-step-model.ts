/**
 * The step trace's model (chat-assistant.md §5.4): what a turn is doing,
 * built from the live `step.start` / `step.end` events while it runs and
 * from `metadata.steps` once it is stored. Every line is a plain sentence
 * keyed by the step's kind — never a tool or API name.
 *
 * Pure and React-free so the api vitest suite can pin it.
 */

import type { ChatStep, ChatStepKind, ChatTurnEvent } from "@klorn/contract";

export interface TraceStep {
  id: string;
  kind: ChatStepKind;
  count?: number;
  account?: string;
  /** Set once the step ended. */
  ms?: number;
  done: boolean;
}

const STEP_KINDS: ReadonlySet<ChatStepKind> = new Set([
  "search",
  "read",
  "read_thread",
  "calendar",
  "draft",
  "cleanup",
  "other",
]);

const kindOf = (kind: unknown): ChatStepKind =>
  typeof kind === "string" && STEP_KINDS.has(kind as ChatStepKind)
    ? (kind as ChatStepKind)
    : "other";

/** The trace after one more event; events that are not steps leave it as it was. */
export function applyStepEvent(steps: readonly TraceStep[], event: ChatTurnEvent): TraceStep[] {
  if (event.type === "step.start") {
    const { id, kind, count, account } = event.data;
    if (steps.some((step) => step.id === id)) return [...steps];
    return [
      ...steps,
      {
        id,
        kind: kindOf(kind),
        done: false,
        ...(count !== undefined ? { count } : {}),
        ...(account ? { account } : {}),
      },
    ];
  }
  if (event.type === "step.end") {
    const { id, count, ms } = event.data;
    return steps.map((step) =>
      step.id === id
        ? { ...step, done: true, ms, ...(count !== undefined ? { count } : {}) }
        : step,
    );
  }
  return [...steps];
}

/** A stored message's steps (free-form metadata, read defensively). */
export function storedSteps(metadata: unknown): TraceStep[] {
  if (!metadata || typeof metadata !== "object") return [];
  const raw = (metadata as { steps?: unknown }).steps;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): TraceStep[] => {
    if (!item || typeof item !== "object") return [];
    const step = item as Partial<ChatStep>;
    if (typeof step.id !== "string") return [];
    return [
      {
        id: step.id,
        kind: kindOf(step.kind),
        done: true,
        ...(typeof step.count === "number" ? { count: step.count } : {}),
        ...(typeof step.account === "string" && step.account ? { account: step.account } : {}),
        ...(typeof step.ms === "number" ? { ms: step.ms } : {}),
      },
    ];
  });
}

/** The locale key of a step's line. */
export function stepLabelKey(kind: ChatStepKind): string {
  return `chat.step.${kind}`;
}

export interface TraceSummary {
  /** Mails the search steps found. */
  found: number;
  /** Mails and threads read. */
  read: number;
  /** Distinct inboxes the steps were limited to. */
  accounts: number;
  /** Total step time, in tenths of a second (4.2 s → 42). */
  tenths: number;
}

/** The folded one-liner after a turn: "6 found · 3 read · 4.2s". */
export function traceSummary(steps: readonly TraceStep[]): TraceSummary {
  let found = 0;
  let read = 0;
  let ms = 0;
  const accounts = new Set<string>();
  for (const step of steps) {
    if (step.kind === "search") found += step.count ?? 0;
    if (step.kind === "read" || step.kind === "read_thread") read += 1;
    ms += step.ms ?? 0;
    if (step.account) accounts.add(step.account);
  }
  return { found, read, accounts: accounts.size, tenths: Math.round(ms / 100) };
}

/** "4.2" from tenths (42), "0.3" from 3. */
export function formatTenths(tenths: number): string {
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

/** No step for this long while a turn runs: say it is still working (no fake progress). */
export const STALL_MS = 15_000;
/** No step within this long of sending: draw a client-side "Understanding…" step. */
export const FIRST_FEEDBACK_MS = 300;

export function isStalled(lastActivityAt: number, now: number): boolean {
  return now - lastActivityAt >= STALL_MS;
}

/**
 * What the polite live region announces: only when a step starts or ends
 * (§10 — never every line). Returns the step and its edge, or null.
 */
export function announcedEdge(
  before: readonly TraceStep[],
  after: readonly TraceStep[],
): { step: TraceStep; edge: "start" | "end" } | null {
  const previous = new Map(before.map((step) => [step.id, step]));
  for (let i = after.length - 1; i >= 0; i--) {
    const step = after[i];
    const was = previous.get(step.id);
    if (!was) return { step, edge: "start" };
    if (!was.done && step.done) return { step, edge: "end" };
  }
  return null;
}

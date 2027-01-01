/**
 * Shorter stops: how background work learns that it shall end.
 *
 * A stop ends work in two steps:
 *   1. At once, between two mails, two users and two steps: `endIfStopping()`
 *      throws BackgroundStoppedError. What is not finished stays as it was, and
 *      the next process takes it again.
 *   2. A moment later, in an open model call or mailbox read (`openCallSignal()`):
 *      most of them end by themselves before that.
 *
 * Only work started by `stoppable` is ended: scheduler ticks, and what a new mail
 * starts. A person's own request never is, nor anything inside `finishAlways`: a
 * send that has begun is sent and noted, and a move is made and recorded.
 *
 * A catch that would store a second-best answer (the keyword lane, a plain
 * briefing) calls `endIfBrokenOff()` first: a stopped call is not a failed one.
 *
 * Imports nothing of ours: role.ts raises it, the model and mail clients read it.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** How long an open call may still answer after the stop was asked for. */
export const OPEN_CALL_GRACE_MS = 3_000;

export class BackgroundStoppedError extends Error {
  constructor() {
    super("background work ended for a stop");
    this.name = "BackgroundStoppedError";
  }
}

export function isBackgroundStopped(err: unknown): err is BackgroundStoppedError {
  return err instanceof BackgroundStoppedError;
}

/** One stop order, as the work begun before it sees it. */
export class StopOrder {
  private readonly asking = new AbortController();
  private readonly calls = new AbortController();

  /** Aborts as soon as the work shall end. */
  get asked(): AbortSignal {
    return this.asking.signal;
  }

  /** Aborts once open calls shall be broken off. */
  get signal(): AbortSignal {
    return this.calls.signal;
  }

  ask(graceMs: number): void {
    if (this.asking.signal.aborted) return;
    this.asking.abort();
    setTimeout(() => this.calls.abort(new BackgroundStoppedError()), graceMs);
  }
}

/** `null`: finish, whatever is ordered. */
const storage = new AsyncLocalStorage<StopOrder | null>();
let current = new StopOrder();

/** role.ts: the process is to end its background work. */
export function askToStop(graceMs = OPEN_CALL_GRACE_MS): void {
  current.ask(graceMs);
}

/** role.ts: the process is no longer stopping. Work that begins now has a new order. */
export function endStopping(): void {
  if (current.asked.aborted) current = new StopOrder();
}

/** Run `fn` as background work that a stop ends. */
export function stoppable<T>(fn: () => T): T {
  return storage.run(current, fn);
}

/** Run `fn` to its end even during a stop: a send, a move, and the note about it. */
export function finishAlways<T>(fn: () => T): T {
  return storage.run(null, fn);
}

/** The order this work obeys; undefined for a person's request and `finishAlways`. */
export function stopOrder(): StopOrder | undefined {
  return storage.getStore() ?? undefined;
}

/** Between two mails, two users or two steps: throws when the work shall end here. */
export function endIfStopping(): void {
  if (stopOrder()?.asked.aborted) throw new BackgroundStoppedError();
}

/** In a catch: throws when the call was broken off by a stop instead of failing. */
export function endIfBrokenOff(): void {
  if (stopOrder()?.signal.aborted) throw new BackgroundStoppedError();
}

/** For an open read or model call; undefined where nothing may break it off. */
export function openCallSignal(): AbortSignal | undefined {
  return stopOrder()?.signal;
}

/** `signal` and the stop together. */
export function withStop(signal: AbortSignal): AbortSignal {
  const stop = openCallSignal();
  return stop ? AbortSignal.any([signal, stop]) : signal;
}

/** Waits `ms`, or until the work shall end. */
export function waitOrStop(ms: number): Promise<void> {
  const asked = stopOrder()?.asked;
  return new Promise((resolve) => {
    const end = () => {
      clearTimeout(timer);
      asked?.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    if (asked?.aborted) end();
    else asked?.addEventListener("abort", end, { once: true });
  });
}

/**
 * Settles as `work` does, or rejects once open calls are broken off. For a call
 * that does not obey a signal itself, or waits for its turn.
 */
export function untilBrokenOff<T>(work: Promise<T>, order = stopOrder()): Promise<T> {
  if (!order) return work;
  const { signal } = order;
  return new Promise<T>((resolve, reject) => {
    const end = () => reject(new BackgroundStoppedError());
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", end));
  });
}

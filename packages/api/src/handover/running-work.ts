/**
 * What is running now apart from open requests, so that a process can say
 * "all of it has ended" before another one takes over, and before it exits.
 *
 * - `background`: scheduler runs and what they or a new mail start (sorting,
 *   drafts, sweeps). Another process would do the same work, so a hand-over
 *   waits for these.
 * - `request`: what a person's own action left running (a bulk move). Only this
 *   process does it, so a hand-over does not wait, but the exit does.
 *
 * No imports: work-context.ts uses it.
 */

export type WorkKind = "background" | "request";

interface Running {
  name: string;
  kind: WorkKind;
  since: number;
}

const running = new Set<Running>();
const waiters = new Set<() => void>();

/**
 * Counts `work` until it settles. Use the returned promise: it settles as
 * `work` does, so a rejection stays the caller's to handle.
 */
export function track<T>(
  name: string,
  work: Promise<T>,
  kind: WorkKind = "background",
): Promise<T> {
  const entry: Running = { name, kind, since: Date.now() };
  running.add(entry);
  return Promise.resolve(work).finally(() => {
    running.delete(entry);
    for (const wake of [...waiters]) wake();
  });
}

/** Names and ages, oldest first. */
export function runningWork(kind?: WorkKind): { name: string; forMs: number }[] {
  const now = Date.now();
  return [...running]
    .filter((entry) => kind === undefined || entry.kind === kind)
    .map(({ name, since }) => ({ name, forMs: now - since }))
    .sort((a, b) => b.forMs - a.forMs);
}

/**
 * Resolves true once nothing of `kind` runs, false after `timeoutMs`. One run
 * can start the next (a new mail's sorting starts a draft), so it must still be
 * empty a moment later.
 */
export async function whenIdle(
  kind: WorkKind | undefined,
  timeoutMs: number,
  settleMs = 250,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (runningWork(kind).length === 0) {
      await pause(settleMs);
      if (runningWork(kind).length === 0) return true;
    }
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await nextEnd(left);
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextEnd(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    waiters.add(done);
  });
}

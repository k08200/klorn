/**
 * One large forward at a time in this process. A forward near the size limit is
 * held in memory several times over while it is fetched, stored, read back and
 * encoded, and the server has 1 GB: two at once could end it, and every other
 * request with it. The next one waits its turn; a request waits at most
 * `waitMs`, then is told to try again.
 */

/** Files whose stored sizes add up to more than this go one at a time. */
export const LARGE_FILES_BYTES = 4 * 1024 * 1024;
/** How long a request waits for its turn before it is refused. */
export const LARGE_FORWARD_WAIT_MS = 20_000;

export type Release = () => void;

let busy = false;
const waiting: Array<() => void> = [];

function leave(): void {
  const next = waiting.shift();
  if (next) next();
  else busy = false;
}

function once(run: () => void): Release {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}

/** Take the turn, first come first served; null when `waitMs` passes first. */
export function enterLargeForward(waitMs = Number.POSITIVE_INFINITY): Promise<Release | null> {
  if (!busy) {
    busy = true;
    return Promise.resolve(once(leave));
  }
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const turn = () => {
      clearTimeout(timer);
      resolve(once(leave));
    };
    waiting.push(turn);
    if (!Number.isFinite(waitMs)) return;
    timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(turn), 1);
      resolve(null);
    }, waitMs);
  });
}

/** An unknown size counts as large. */
export function isLargeForward(sizes: ReadonlyArray<number | null>): boolean {
  return (
    sizes.some((size) => size === null) ||
    sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0) > LARGE_FILES_BYTES
  );
}

/**
 * Mail with attachments takes turns in this process, to keep memory steady: a
 * file is held in memory several times over while it is received, stored, read
 * back and encoded. One large mail goes alone; smaller ones share the room.
 * First come, first served, so a large one is never passed over for good.
 */

const MB = 1024 * 1024;

/** The attachments of one mail, all together. */
export const MAX_MAIL_FILES_BYTES = 20 * MB;
/** More than this goes alone. */
export const LARGE_MAIL_BYTES = 5 * MB;
/** What smaller ones may add up to at the same moment. */
export const SHARED_ROOM_BYTES = 10 * MB;
/** A mail this small needs no turn. */
export const FREE_MAIL_BYTES = MB / 4;
/** How long a request waits for its turn before it is told to try again. */
export const TURN_WAIT_MS = 20_000;
/** How long the client may take to send its files once it has its turn. */
export const UPLOAD_LIMIT_MS = 120_000;
/** The longest any mail keeps its turn, whatever it hangs on. */
export const TURN_LIMIT_MS = 5 * 60_000;

export type Release = () => void;

interface Waiter {
  cost: number;
  start: () => void;
}

const waiting: Waiter[] = [];
let inUse = 0;

/** What a mail takes of the room; an unknown size counts as large. */
function costOf(bytes: number | null): number {
  if (bytes === null || !(bytes <= LARGE_MAIL_BYTES)) return SHARED_ROOM_BYTES;
  return bytes <= FREE_MAIL_BYTES ? 0 : bytes;
}

function startNext(): void {
  while (waiting.length > 0 && inUse + waiting[0].cost <= SHARED_ROOM_BYTES) {
    waiting.shift()?.start();
  }
}

function occupy(cost: number, limitMs: number): Release {
  inUse += cost;
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    clearTimeout(limit);
    inUse -= cost;
    startNext();
  };
  const limit = setTimeout(() => {
    console.warn("[MAIL] a mail with attachments kept its turn too long; the next one goes on");
    release();
  }, limitMs);
  limit.unref?.();
  return release;
}

/** Take a turn for a mail of `bytes`; null when `waitMs` passes first. */
export function takeAttachmentTurn(
  bytes: number | null,
  { waitMs, limitMs = TURN_LIMIT_MS }: { waitMs?: number; limitMs?: number } = {},
): Promise<Release | null> {
  const cost = costOf(bytes);
  if (cost === 0) return Promise.resolve(() => {});
  if (waiting.length === 0 && inUse + cost <= SHARED_ROOM_BYTES) {
    return Promise.resolve(occupy(cost, limitMs));
  }
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const waiter: Waiter = {
      cost,
      start: () => {
        clearTimeout(timer);
        resolve(occupy(cost, limitMs));
      },
    };
    waiting.push(waiter);
    if (waitMs === undefined) return;
    timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(waiter), 1);
      resolve(null);
      // It may have been the one the rest were waiting behind.
      startNext();
    }, waitMs);
  });
}

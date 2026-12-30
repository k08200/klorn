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
/** A mail this small never waits behind files. */
export const SMALL_MAIL_BYTES = MB / 4;
/** How many small ones may be handled at the same moment. */
export const SMALL_MAILS_AT_ONCE = 40;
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

interface Room {
  readonly capacity: number;
  inUse: number;
  readonly waiting: Waiter[];
}

const room = (capacity: number): Room => ({ capacity, inUse: 0, waiting: [] });
/** Counted in bytes. */
const files = room(SHARED_ROOM_BYTES);
/** Counted in mails: they never wait behind files, only behind each other. */
const small = room(SMALL_MAILS_AT_ONCE);

/** Where a mail goes and what it takes there; an unknown size counts as large. */
function placeOf(bytes: number | null): { place: Room; cost: number } {
  if (bytes === null || !(bytes <= LARGE_MAIL_BYTES)) {
    return { place: files, cost: SHARED_ROOM_BYTES };
  }
  return bytes <= SMALL_MAIL_BYTES ? { place: small, cost: 1 } : { place: files, cost: bytes };
}

function startNext(place: Room): void {
  const { waiting, capacity } = place;
  while (waiting.length > 0 && place.inUse + waiting[0].cost <= capacity) {
    waiting.shift()?.start();
  }
}

function occupy(place: Room, cost: number, limitMs: number): Release {
  place.inUse += cost;
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    clearTimeout(limit);
    place.inUse -= cost;
    startNext(place);
  };
  const limit = setTimeout(() => {
    console.warn("[MAIL] a mail kept its turn too long; the next one goes on");
    release();
  }, limitMs);
  limit.unref?.();
  return release;
}

/**
 * Take a turn for a mail of `bytes`; null when `waitMs` passes first, or when
 * `signal` says that nobody waits for it any more.
 */
export function takeAttachmentTurn(
  bytes: number | null,
  {
    waitMs,
    limitMs = TURN_LIMIT_MS,
    signal,
  }: { waitMs?: number; limitMs?: number; signal?: AbortSignal } = {},
): Promise<Release | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const { place, cost } = placeOf(bytes);
  const { waiting } = place;
  if (waiting.length === 0 && place.inUse + cost <= place.capacity) {
    return Promise.resolve(occupy(place, cost, limitMs));
  }
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const waiter: Waiter = {
      cost,
      start: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        resolve(occupy(place, cost, limitMs));
      },
    };
    const leave = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", leave);
      waiting.splice(waiting.indexOf(waiter), 1);
      resolve(null);
      // It may have been the one the rest were waiting behind.
      startNext(place);
    };
    waiting.push(waiter);
    signal?.addEventListener("abort", leave);
    if (waitMs !== undefined) timer = setTimeout(leave, waitMs);
  });
}

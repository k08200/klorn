/**
 * Mail with attachments takes turns in this process, to keep memory steady: a
 * file is held in memory several times over while it is received, stored, read
 * back and encoded. One large mail goes alone; smaller ones share the room.
 * First come, first served, so a large one is never passed over for good.
 *
 * A picture shown on screen (takePictureTurn) uses the same room but ranks behind
 * mail: it starts only while no mail waits, pictures together fill at most half
 * of the room, and each person has one at a time, however many windows are open.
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
/** The longest a picture keeps its turn: fetched, and taken by the reader. */
export const PICTURE_LIMIT_MS = 30_000;

export type Release = () => void;

interface Waiter {
  cost: number;
  start: () => void;
}

interface PictureWaiter extends Waiter {
  userId: string;
}

interface Room {
  readonly capacity: number;
  inUse: number;
  readonly waiting: Waiter[];
  /** The part of `inUse` that is pictures. */
  picturesInUse: number;
  readonly pictures: PictureWaiter[];
}

const room = (capacity: number): Room => ({
  capacity,
  inUse: 0,
  waiting: [],
  picturesInUse: 0,
  pictures: [],
});
/** Counted in bytes. */
const files = room(SHARED_ROOM_BYTES);
/** Counted in mails: they never wait behind files, only behind each other. */
const small = room(SMALL_MAILS_AT_ONCE);
/** Who has a picture in hand right now, in either room. */
const viewers = new Set<string>();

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
  startPictures(place);
}

/** Pictures in their order; one whose reader has another in hand is passed over. */
function startPictures(place: Room): void {
  for (const next of [...place.pictures]) {
    if (viewers.has(next.userId)) continue;
    if (!pictureFits(place, next.cost)) return;
    place.pictures.splice(place.pictures.indexOf(next), 1);
    next.start();
  }
}

function pictureFits(place: Room, cost: number): boolean {
  if (place.waiting.length > 0) return false;
  // One that needs the whole room goes when nothing else is in it.
  if (cost >= place.capacity) return place.inUse === 0;
  return place.picturesInUse + cost <= place.capacity / 2 && place.inUse + cost <= place.capacity;
}

function occupy(place: Room, cost: number, limitMs: number, onLimit?: () => void): Release {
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
    console.warn(
      `[MAIL] a ${onLimit ? "picture" : "mail"} kept its turn too long; the next one goes on`,
    );
    release();
    onLimit?.();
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
  return waitIn(waiting, { cost }, () => occupy(place, cost, limitMs), {
    waitMs,
    signal,
    // It may have been the one the rest were waiting behind.
    onLeave: () => startNext(place),
  });
}

/**
 * Take a turn for a picture that `userId` opened; null when `waitMs` passes
 * first or when they closed it. `onLimit` is called when PICTURE_LIMIT_MS ends
 * the turn, so that the caller can drop the bytes too.
 */
export function takePictureTurn(
  userId: string,
  bytes: number | null,
  { waitMs, signal, onLimit }: { waitMs?: number; signal?: AbortSignal; onLimit?: () => void } = {},
): Promise<Release | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const { place, cost } = placeOf(bytes);
  const begin = () => {
    viewers.add(userId);
    place.picturesInUse += cost;
    const leaveRoom = occupy(place, cost, PICTURE_LIMIT_MS, () => {
      release();
      onLimit?.();
    });
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      viewers.delete(userId);
      place.picturesInUse -= cost;
      leaveRoom();
      // Their next picture may wait in either room.
      startNext(files);
      startNext(small);
    };
    return release;
  };
  const turn = waitIn(place.pictures, { cost, userId }, begin, {
    waitMs,
    signal,
    onLeave: () => startNext(place),
  });
  startNext(place);
  return turn;
}

/** Stand in `line` until started; null when the wait is over or nobody waits any more. */
function waitIn<W extends Waiter>(
  line: W[],
  facts: Omit<W, "start">,
  begin: () => Release,
  { waitMs, signal, onLeave }: { waitMs?: number; signal?: AbortSignal; onLeave: () => void },
): Promise<Release | null> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const waiter = {
      ...facts,
      start: () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", leave);
        resolve(begin());
      },
    } as W;
    const leave = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", leave);
      line.splice(line.indexOf(waiter), 1);
      resolve(null);
      onLeave();
    };
    line.push(waiter);
    signal?.addEventListener("abort", leave);
    if (waitMs !== undefined) timer = setTimeout(leave, waitMs);
  });
}

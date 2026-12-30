/**
 * The photos of the senders of the mails on screen (POST
 * /api/profile-photo/senders). Everything drawn in one moment asks together:
 * one request for a page of mails, never one per face.
 *
 * Answers live in memory only, for SENDER_PHOTO_TTL_MS, so a photo its owner
 * hides or removes is gone from an open screen within that time, and nothing
 * stays on the device. A mail without a photo is remembered as such. A failed
 * request shows initials and is asked again after the same time.
 */

import type { SenderPhotosResponse } from "@klorn/contract";

export const SENDER_PHOTO_TTL_MS = 5 * 60_000;
/** The server's limit for one request. */
export const SENDER_PHOTO_BATCH = 50;
const MAX_KEPT = 1_000;
const MAX_KNOWN = 200;

export type AskSenderPhotos = (body: {
  emailIds: string[];
  known: string[];
}) => Promise<SenderPhotosResponse>;

export interface SenderPhotoStore {
  /** The `data:` URL now, or null; asks for it when nothing fresh is known. */
  want(emailId: string): void;
  read(emailId: string): string | null;
  subscribe(listener: () => void): () => void;
  /** Forget everything: another account, or the own photo changed. */
  clear(): void;
}

interface Entry {
  image: string | null;
  at: number;
}

export function createSenderPhotoStore(
  ask: AskSenderPhotos,
  now: () => number = Date.now,
  schedule: (run: () => void) => void = (run) => void setTimeout(run, 0),
): SenderPhotoStore {
  let entries = new Map<string, Entry>();
  let images = new Map<string, string>();
  let waiting = new Set<string>();
  let scheduled = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };

  async function send(emailIds: string[]): Promise<void> {
    const asked = generation;
    let answer: SenderPhotosResponse = { photos: {}, images: {} };
    try {
      answer = await ask({ emailIds, known: [...images.keys()].slice(-MAX_KNOWN) });
    } catch {
      // Initials stay. The mail itself already reports a broken connection.
    }
    // Cleared meanwhile: this answer belongs to someone else's session.
    if (asked !== generation) return;
    for (const [id, image] of Object.entries(answer.images)) images.set(id, image);
    for (const emailId of emailIds) {
      const id = answer.photos[emailId];
      entries.set(emailId, { image: (id && images.get(id)) || null, at: now() });
    }
    while (entries.size > MAX_KEPT) entries.delete(entries.keys().next().value as string);
    const used = new Set([...entries.values()].map((entry) => entry.image));
    images = new Map([...images].filter(([, image]) => used.has(image)));
    tell();
  }

  function flush(): void {
    scheduled = false;
    const all = [...waiting];
    waiting = new Set();
    for (let at = 0; at < all.length; at += SENDER_PHOTO_BATCH) {
      void send(all.slice(at, at + SENDER_PHOTO_BATCH));
    }
  }

  return {
    want(emailId) {
      const entry = entries.get(emailId);
      if (entry && now() - entry.at < SENDER_PHOTO_TTL_MS) return;
      if (waiting.has(emailId)) return;
      // Held as asked, so a second face for the same mail does not ask again.
      entries.set(emailId, { image: entry?.image ?? null, at: now() });
      waiting.add(emailId);
      if (scheduled) return;
      scheduled = true;
      schedule(flush);
    },
    read: (emailId) => entries.get(emailId)?.image ?? null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    clear() {
      generation += 1;
      entries = new Map();
      images = new Map();
      waiting = new Set();
      tell();
    },
  };
}

/**
 * The pictures of profile photos, in the ProfilePhoto row itself (at most 64 KB
 * each). This is the one place that reads or writes `bytes`: every query that
 * decides who may see a photo selects its columns by name and leaves them out.
 *
 * Replacing and removing are one statement, so they count at once and leave
 * nothing behind; deleting the account or its data deletes the row.
 */

import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import type { CheckedPhoto } from "./image-check.js";

/** Bytes of recently shown photos kept in process. */
export const PHOTO_CACHE_BYTES = 4 * 1024 * 1024;

export interface PhotoRef {
  userId: string;
  version: string;
  contentType: string;
}

// By version, which is new with every upload: an entry can be unused, never
// wrong. It is asked only after the row said that the photo may be shown.
const cache = new Map<string, Buffer>();
let cachedBytes = 0;

function remember(version: string, bytes: Buffer): void {
  cachedBytes += bytes.length - (cache.get(version)?.length ?? 0);
  cache.delete(version);
  cache.set(version, bytes);
  for (const [oldest, held] of cache) {
    if (cachedBytes <= PHOTO_CACHE_BYTES) break;
    cache.delete(oldest);
    cachedBytes -= held.length;
  }
}

/** Tests only. */
export function clearPhotoCache(): void {
  cache.clear();
  cachedBytes = 0;
}

export async function savePhoto(userId: string, photo: CheckedPhoto): Promise<void> {
  const next = {
    bytes: new Uint8Array(photo.bytes),
    version: randomUUID(),
    contentType: photo.contentType,
    sidePx: photo.sidePx,
  };
  await prisma.profilePhoto.upsert({
    where: { userId },
    create: { userId, ...next },
    update: next,
    select: { userId: true },
  });
}

/** Remove the photo. The sharing choice stays for the next one. */
export async function removePhoto(userId: string): Promise<void> {
  await prisma.profilePhoto.updateMany({
    where: { userId },
    data: { bytes: null, version: null, contentType: null, sidePx: null },
  });
}

/**
 * The pictures as data URLs, by version, in at most one query. One that was
 * replaced or removed since it was named is absent.
 */
export async function readPhotos(photos: readonly PhotoRef[]): Promise<Map<string, string>> {
  const missing = photos.filter((photo) => !cache.has(photo.version));
  const read = new Map<string, Buffer>();
  if (missing.length > 0) {
    const rows = await prisma.profilePhoto.findMany({
      where: {
        userId: { in: missing.map((photo) => photo.userId) },
        version: { in: missing.map((photo) => photo.version) },
      },
      select: { version: true, bytes: true },
    });
    for (const { version, bytes } of rows) {
      if (version && bytes) read.set(version, Buffer.from(bytes));
    }
  }
  const urls = new Map<string, string>();
  for (const { version, contentType } of photos) {
    const bytes = read.get(version) ?? cache.get(version);
    if (!bytes) continue;
    urls.set(version, `data:${contentType};base64,${bytes.toString("base64")}`);
    remember(version, bytes);
  }
  return urls;
}

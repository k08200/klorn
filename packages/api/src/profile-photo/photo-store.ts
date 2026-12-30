/**
 * The bytes of profile photos: one object per upload under the person's own
 * storage prefix, so an account deletion or a data wipe takes it with the rest
 * (storage/runtime.ts purgeUserObjects).
 *
 * The row decides what is shown; an object without a row is never served. So
 * replacing and removing change the row first, which counts at once, and then
 * delete the object. The key waits in `retiredKeys` until its deletion worked:
 * the hourly storage sweep retries what the bucket refused.
 */

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import { allowContentTypes } from "../storage/limits.js";
import { isStoragePurgePending } from "../storage/purge-queue.js";
import { getUserStorage } from "../storage/runtime.js";
import type { UserStorage } from "../storage/user-storage.js";
import { ProfilePhotoError } from "./errors.js";
import { type CheckedPhoto, MAX_PHOTO_BYTES } from "./image-check.js";

/** Bytes of recently shown photos kept in process (keys are never reused). */
export const PHOTO_CACHE_BYTES = 4 * 1024 * 1024;
/** A bucket slower than this costs the picture, never the page. */
export const PHOTO_READ_TIMEOUT_MS = 3_000;
const READS_AT_ONCE = 4;
const RETIRED_SWEEP_BATCH = 50;

const unavailable = () =>
  new ProfilePhotoError(503, "PHOTO_UNAVAILABLE", "Photos cannot be saved right now. Try again.");

async function storageOrRefuse(): Promise<UserStorage> {
  const storage = await getUserStorage();
  if (!storage) throw unavailable();
  return storage;
}

const cache = new Map<string, Buffer>();
let cachedBytes = 0;

function forget(key: string): void {
  cachedBytes -= cache.get(key)?.length ?? 0;
  cache.delete(key);
}

function remember(key: string, bytes: Buffer): void {
  forget(key);
  cache.set(key, bytes);
  cachedBytes += bytes.length;
  for (const oldest of cache.keys()) {
    if (cachedBytes <= PHOTO_CACHE_BYTES) break;
    forget(oldest);
  }
}

/** Tests only. */
export function clearPhotoCache(): void {
  cache.clear();
  cachedBytes = 0;
}

/** Delete these objects and take the ones that went off the row's waiting list. */
async function deleteRetired(userId: string, keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  for (const key of keys) forget(key);
  try {
    const storage = await getUserStorage();
    if (!storage) return;
    for (const key of keys) {
      await storage.delete(userId, key);
      await prisma.$executeRaw`
        UPDATE "ProfilePhoto" SET "retiredKeys" = array_remove("retiredKeys", ${key})
        WHERE "userId" = ${userId}`;
    }
  } catch (err) {
    // The row still names the key: the sweep tries again.
    captureDbFailure("[PROFILE-PHOTO] deleting a replaced photo failed", err, {
      tags: { scope: "profile-photo.delete" },
    });
  }
}

interface NewPhoto {
  storageKey: string | null;
  version: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  sidePx: number | null;
}

/** Put `next` on the row and answer every key that is no longer used. */
async function swapPhoto(userId: string, next: NewPhoto): Promise<string[]> {
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // ON CONFLICT DO NOTHING: two first uploads at once must not fail on the key.
    await tx.profilePhoto.createMany({ data: [{ userId }], skipDuplicates: true });
    // Two uploads at once: the second waits here and retires the first's object.
    await tx.$queryRaw`SELECT 1 FROM "ProfilePhoto" WHERE "userId" = ${userId} FOR UPDATE`;
    const row = await tx.profilePhoto.findUniqueOrThrow({
      where: { userId },
      select: { storageKey: true, retiredKeys: true },
    });
    const retired = [...new Set([...row.retiredKeys, ...(row.storageKey ? [row.storageKey] : [])])];
    await tx.profilePhoto.update({
      where: { userId },
      data: { ...next, retiredKeys: retired },
      select: { userId: true },
    });
    return retired;
  }, INTERACTIVE_TX_OPTIONS);
}

export async function savePhoto(userId: string, photo: CheckedPhoto): Promise<void> {
  const storage = await storageOrRefuse();
  // While the account's objects are being deleted nothing new may land there.
  if (await isStoragePurgePending(userId)) throw unavailable();
  let key: string;
  try {
    const stored = await storage.put(userId, "avatar", photo.bytes, {
      contentType: photo.contentType,
      size: photo.bytes.length,
      maxBytes: MAX_PHOTO_BYTES,
      contentTypePolicy: allowContentTypes(["image/jpeg", "image/webp"]),
    });
    key = stored.key;
  } catch (err) {
    captureDbFailure("[PROFILE-PHOTO] storing a photo failed", err, {
      tags: { scope: "profile-photo.put" },
    });
    throw unavailable();
  }
  let retired: string[];
  try {
    retired = await swapPhoto(userId, {
      storageKey: key,
      version: randomUUID(),
      contentType: photo.contentType,
      sizeBytes: photo.bytes.length,
      sidePx: photo.sidePx,
    });
  } catch (err) {
    // No row names the new object: take it back, best effort.
    await storage.delete(userId, key).catch(() => undefined);
    throw err;
  }
  remember(key, photo.bytes);
  await deleteRetired(userId, retired);
}

/** Remove the photo. The sharing choice stays for the next one. */
export async function removePhoto(userId: string): Promise<void> {
  const row = await prisma.profilePhoto.findUnique({
    where: { userId },
    select: { storageKey: true },
  });
  if (!row?.storageKey) return;
  const retired = await swapPhoto(userId, {
    storageKey: null,
    version: null,
    contentType: null,
    sizeBytes: null,
    sidePx: null,
  });
  await deleteRetired(userId, retired);
}

export interface StoredPhoto {
  userId: string;
  storageKey: string;
  contentType: string;
}

async function fetchBytes(storage: UserStorage, photo: StoredPhoto): Promise<Buffer | null> {
  const object = await storage.get(photo.userId, photo.storageKey);
  if (!object) return null;
  const chunks: Uint8Array[] = [];
  for await (const chunk of object.body) chunks.push(chunk as Uint8Array);
  return Buffer.concat(chunks);
}

function withinTimeout<T>(work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PHOTO_READ_TIMEOUT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const dataUrl = (contentType: string, bytes: Buffer) =>
  `data:${contentType};base64,${bytes.toString("base64")}`;

/**
 * The photos as data URLs, by storage key. One that cannot be read is absent
 * and reported: the caller shows initials.
 */
export async function readPhotos(photos: readonly StoredPhoto[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  const missing: StoredPhoto[] = [];
  for (const photo of photos) {
    const kept = cache.get(photo.storageKey);
    if (!kept) missing.push(photo);
    else {
      remember(photo.storageKey, kept);
      urls.set(photo.storageKey, dataUrl(photo.contentType, kept));
    }
  }
  if (missing.length === 0) return urls;
  try {
    const storage = await getUserStorage();
    if (!storage) return urls;
    const queue = [...missing];
    const worker = async () => {
      for (let photo = queue.shift(); photo; photo = queue.shift()) {
        const bytes = await withinTimeout(fetchBytes(storage, photo));
        if (!bytes) continue;
        remember(photo.storageKey, bytes);
        urls.set(photo.storageKey, dataUrl(photo.contentType, bytes));
      }
    };
    await Promise.all(Array.from({ length: READS_AT_ONCE }, worker));
  } catch (err) {
    captureDbFailure("[PROFILE-PHOTO] reading photos failed", err, {
      tags: { scope: "profile-photo.read" },
    });
  }
  return urls;
}

/** The hourly retry of deletions the bucket refused (storage/purge-sweep.ts). */
export async function sweepRetiredPhotos(): Promise<number> {
  const rows = await prisma.profilePhoto.findMany({
    where: { retiredKeys: { isEmpty: false } },
    orderBy: { updatedAt: "asc" },
    take: RETIRED_SWEEP_BATCH,
    select: { userId: true, retiredKeys: true },
  });
  for (const row of rows) await deleteRetired(row.userId, row.retiredKeys);
  return rows.length;
}

/**
 * The stored text of mails that are read again and again. Today asks for the
 * same few mails on every refresh, and their text is by far the largest part of
 * the answer, so it is kept in memory and read again only when the row changed.
 *
 * `updatedAt` tells: every write to a mail's text goes through Prisma and stamps
 * it. A row is always looked up first, by the caller's own query with the user
 * in its filter, so nothing here can bring back a deleted or a foreign mail.
 * In memory only, per process, and dropped when nobody asked for an hour.
 */

import { prisma } from "../db.js";

/** Characters kept in all; the least recently used mails go first. */
const MAX_CHARS = 12_000_000;
/** A longer mail is read every time instead of pushing the others out. */
const MAX_CHARS_PER_MAIL = 1_000_000;
const IDLE_MS = 60 * 60 * 1000;

interface Kept {
  version: number;
  body: string | null;
  /** undefined: not read, only the plain text was asked for. */
  htmlBody: string | null | undefined;
  usedAt: number;
}

export interface MailText {
  body: string | null;
  htmlBody: string | null;
}

interface MailRef {
  id: string;
  updatedAt: Date;
}

/** Oldest use first: a hit is put back at the end. */
const kept = new Map<string, Kept>();
let chars = 0;

const keyOf = (userId: string, id: string) => `${userId}\n${id}`;
const sizeOf = ({ body, htmlBody }: Pick<Kept, "body" | "htmlBody">) =>
  (body?.length ?? 0) + (htmlBody?.length ?? 0);

function drop(key: string) {
  const entry = kept.get(key);
  if (!entry) return;
  kept.delete(key);
  chars -= sizeOf(entry);
}

function keep(key: string, entry: Kept) {
  drop(key);
  const size = sizeOf(entry);
  if (size > MAX_CHARS_PER_MAIL) return;
  kept.set(key, entry);
  chars += size;
  for (const oldest of kept.keys()) {
    if (chars <= MAX_CHARS) break;
    drop(oldest);
  }
}

function dropIdle(now: number) {
  for (const [key, entry] of kept) {
    if (now - entry.usedAt < IDLE_MS) break;
    drop(key);
  }
}

/**
 * The text of these mails by mail id. A mail deleted since `mails` was read is
 * left out. With `html` false, `htmlBody` is null and was not read.
 */
export async function mailTexts(
  userId: string,
  mails: readonly MailRef[],
  { html }: { html: boolean },
): Promise<Map<string, MailText>> {
  const now = Date.now();
  dropIdle(now);
  const texts = new Map<string, MailText>();
  const missing: string[] = [];
  for (const { id, updatedAt } of mails) {
    const key = keyOf(userId, id);
    const entry = kept.get(key);
    if (entry?.version !== updatedAt.getTime() || (html && entry.htmlBody === undefined)) {
      missing.push(id);
      continue;
    }
    kept.delete(key);
    kept.set(key, { ...entry, usedAt: now });
    texts.set(id, { body: entry.body, htmlBody: html ? (entry.htmlBody ?? null) : null });
  }
  if (!missing.length) return texts;
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: missing } },
    select: { id: true, body: true, updatedAt: true, ...(html ? { htmlBody: true } : {}) },
  });
  for (const row of rows) {
    const htmlBody = html ? (row.htmlBody ?? null) : undefined;
    const version = row.updatedAt.getTime();
    keep(keyOf(userId, row.id), { version, body: row.body, htmlBody, usedAt: now });
    texts.set(row.id, { body: row.body, htmlBody: htmlBody ?? null });
  }
  return texts;
}

/** The mails with their plain text, in their order; one deleted meanwhile is left out. */
export async function withBodies<T extends MailRef>(
  userId: string,
  mails: readonly T[],
): Promise<(Omit<T, "updatedAt"> & { body: string | null })[]> {
  const texts = await mailTexts(userId, mails, { html: false });
  return mails.flatMap(({ updatedAt: _version, ...mail }) => {
    const text = texts.get(mail.id);
    return text ? [{ ...mail, body: text.body }] : [];
  });
}

/** For tests. */
export function clearMailTexts() {
  kept.clear();
  chars = 0;
}

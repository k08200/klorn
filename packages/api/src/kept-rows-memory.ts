/**
 * The memory behind kept-rows.ts: one budget for every table, the least recently
 * used rows leave first, and a row nobody asked for in an hour is dropped.
 */

/** Estimated bytes kept in all; the least recently used rows go first. */
const MAX_BYTES = 24_000_000;
/** A larger row is read every time instead of pushing the others out. */
const MAX_BYTES_PER_ROW = 500_000;
/** What an entry costs beside its row. */
const ENTRY_BYTES = 300;
const IDLE_MS = 60 * 60 * 1000;

export interface Entry {
  version: string;
  row: unknown;
  bytes: number;
  usedAt: number;
}

/** Oldest use first: a hit is put back at the end. */
const kept = new Map<string, Entry>();
let bytes = 0;

export function drop(name: string) {
  const entry = kept.get(name);
  if (!entry) return;
  kept.delete(name);
  bytes -= entry.bytes;
}

export function keep(
  name: string,
  version: string,
  row: unknown,
  now: number,
  maxBytes = MAX_BYTES_PER_ROW,
) {
  drop(name);
  // Two bytes a character: what a string with Korean or Chinese in it takes.
  const size = ENTRY_BYTES + 2 * (JSON.stringify(row ?? null).length + name.length);
  if (size > maxBytes) return;
  kept.set(name, { version, row, bytes: size, usedAt: now });
  bytes += size;
  for (const oldest of kept.keys()) {
    if (bytes <= MAX_BYTES) break;
    drop(oldest);
  }
}

export function dropIdle(now: number) {
  for (const [name, entry] of kept) {
    if (now - entry.usedAt < IDLE_MS) break;
    drop(name);
  }
}

/** The row kept under this name, or undefined. */
export const keptRow = (name: string): Readonly<Entry> | undefined => kept.get(name);

/** Marks a row as used now, so that it stays. */
export function touch(name: string, entry: Readonly<Entry>, now: number) {
  drop(name);
  kept.set(name, { ...entry, usedAt: now });
  bytes += entry.bytes;
}

/** For tests. */
export function clearKeptRows() {
  kept.clear();
  bytes = 0;
}

/** For tests: the estimated bytes held. */
export const keptBytes = () => bytes;

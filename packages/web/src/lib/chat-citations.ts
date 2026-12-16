/**
 * Sources (chat-assistant.md §5.3): a reply cites the mails it read as
 * `[S1]` tokens (the server keeps only refs it knows). On screen the cited
 * ones are numbered 1, 2, 3… in order of first appearance; mails read but not
 * cited only show in the Sources row's "+N".
 *
 * Pure and React-free so the api vitest suite can pin it.
 */

import type { ChatSource } from "@klorn/contract";

/** A citation token in the reply text. */
export const CITATION_TOKEN = /\[S(\d{1,2})\]/g;

/** A stored message's sources (free-form metadata, read defensively). */
export function storedSources(metadata: unknown): ChatSource[] {
  if (!metadata || typeof metadata !== "object") return [];
  const raw = (metadata as { sources?: unknown }).sources;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ChatSource =>
      !!item &&
      typeof item === "object" &&
      typeof (item as ChatSource).ref === "string" &&
      typeof (item as ChatSource).emailId === "string",
  );
}

/** ref → display number, for the refs the text cites that `sources` holds. */
export function citationNumbers(
  content: string,
  sources: readonly ChatSource[],
): Map<string, number> {
  const known = new Set(sources.map((source) => source.ref));
  const numbers = new Map<string, number>();
  for (const match of content.matchAll(CITATION_TOKEN)) {
    const ref = `S${Number.parseInt(match[1], 10)}`;
    if (known.has(ref) && !numbers.has(ref)) numbers.set(ref, numbers.size + 1);
  }
  return numbers;
}

export interface SourceEntry {
  source: ChatSource;
  /** Display number when cited; null for "read, not cited". */
  n: number | null;
}

/** Every source in display order: cited by number, then the rest as stored. */
export function orderedSources(
  sources: readonly ChatSource[],
  numbers: ReadonlyMap<string, number>,
): SourceEntry[] {
  const cited: SourceEntry[] = [];
  const rest: SourceEntry[] = [];
  for (const source of sources) {
    const n = numbers.get(source.ref) ?? null;
    (n === null ? rest : cited).push({ source, n });
  }
  cited.sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  return [...cited, ...rest];
}

/** Chips shown before "+N" in the Sources row. */
export const SOURCE_CHIPS = 3;

/** The row's visible chips and how many more the "+N" folds. */
export function sourceRow(entries: readonly SourceEntry[]): {
  chips: SourceEntry[];
  more: number;
} {
  return {
    chips: entries.slice(0, SOURCE_CHIPS),
    more: Math.max(0, entries.length - SOURCE_CHIPS),
  };
}

/** The sender's name without the address ("Jihoon Park <jh@acme>" → "Jihoon Park"). */
export function senderName(from: string): string {
  const name = from
    .replace(/<[^>]*>/g, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  return name || from.replace(/[<>]/g, "").trim();
}

/** Where a source opens: Mail's reader. */
export function sourceHref(source: ChatSource): string {
  return `/email/${encodeURIComponent(source.emailId)}`;
}

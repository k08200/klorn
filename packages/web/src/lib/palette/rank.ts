/**
 * Ranking for the palette frame. Pure.
 *
 * A query matches an entry when every word of it is found in the entry's
 * label, sublabel or keywords (so "set notif" finds "Settings · Notifications").
 * Score, highest first: the label starts with the query (3), a label word
 * starts with it (2), the label contains it (1), only the sublabel or keywords
 * match (0.5). Groups keep their display order; inside a group the score
 * decides, and ties keep the source's order. Echo entries ("Search mail for …",
 * "Ask Klorn: …") follow the ranked rows of their own group and are never
 * dropped while there is a query.
 */

import { PALETTE_GROUPS, type PaletteEntry, type PaletteGroup } from "./types";

const normalize = (text: string) => text.toLocaleLowerCase().normalize("NFKC").trim();

function words(text: string): string[] {
  return normalize(text)
    .split(/[\s·/,:\-–—]+/u)
    .filter(Boolean);
}

/** The match score of one entry for a query; 0 = no match. An empty query scores 1. */
export function paletteScore(entry: PaletteEntry, query: string): number {
  const q = normalize(query);
  if (!q) return 1;
  const label = normalize(entry.label);
  const rest = normalize([entry.sublabel ?? "", ...(entry.keywords ?? [])].join(" "));
  const all = `${label} ${rest}`;
  if (!q.split(/\s+/u).every((part) => all.includes(part))) return 0;
  if (label.startsWith(q)) return 3;
  if (words(entry.label).some((word) => word.startsWith(q))) return 2;
  if (label.includes(q)) return 1;
  return 0.5;
}

export interface PaletteSection {
  group: PaletteGroup;
  entries: PaletteEntry[];
}

/**
 * The visible sections for a query, in display order, empty ones dropped.
 * With no query the echo rows are hidden (there is nothing to echo) and every
 * other entry shows in its source order.
 */
export function rankPalette(entries: readonly PaletteEntry[], query: string): PaletteSection[] {
  const hasQuery = normalize(query) !== "";
  const sections: PaletteSection[] = [];
  for (const group of PALETTE_GROUPS) {
    const inGroup = entries.filter((entry) => entry.group === group);
    const ranked = inGroup
      .filter((entry) => !entry.echo)
      .map((entry, index) => ({ entry, index, score: paletteScore(entry, query) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map(({ entry }) => entry);
    const echoes = hasQuery ? inGroup.filter((entry) => entry.echo) : [];
    const shown = [...ranked, ...echoes];
    if (shown.length > 0) sections.push({ group, entries: shown });
  }
  return sections;
}

/** The sections flattened in display order: what the arrow keys walk. */
export function flattenSections(sections: readonly PaletteSection[]): PaletteEntry[] {
  return sections.flatMap((section) => section.entries);
}

/**
 * The next active row for an arrow / Home / End key, clamped (the list does
 * not wrap, so Enter on an empty query never lands on a late action). Null
 * for keys the list does not own.
 */
export function moveActive(current: number, key: string, length: number): number | null {
  if (length <= 0) return null;
  switch (key) {
    case "ArrowDown":
      return Math.min(current + 1, length - 1);
    case "ArrowUp":
      return Math.max(current - 1, 0);
    case "Home":
      return 0;
    case "End":
      return length - 1;
    default:
      return null;
  }
}

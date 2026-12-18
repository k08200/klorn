/**
 * The palette's sources, in the order their entries are listed inside a
 * group. A new source is one file under ./sources and one line here (mail W5:
 * `sources/mail-actions.ts`; people, events and mail search follow with their
 * tracks). Pure.
 */

import { type PaletteSection, rankPalette } from "./rank";
import { actionsSource } from "./sources/actions";
import { askSource } from "./sources/ask";
import { goSource } from "./sources/go";
import { mailSearchSource } from "./sources/mail-search";
import { settingsSource } from "./sources/settings";
import type { PaletteContext, PaletteEntry, PaletteSource } from "./types";

export const PALETTE_SOURCES: readonly PaletteSource[] = [
  goSource,
  actionsSource,
  settingsSource,
  mailSearchSource,
  askSource,
];

/** Every source's entries for the context; a source that throws is skipped, never the palette. */
export function paletteEntries(
  ctx: PaletteContext,
  sources: readonly PaletteSource[] = PALETTE_SOURCES,
): PaletteEntry[] {
  return sources.flatMap((source) => {
    try {
      return source.entries(ctx);
    } catch {
      return [];
    }
  });
}

/** Entries → ranked, grouped sections for the query in the context. */
export function paletteSections(
  ctx: PaletteContext,
  sources: readonly PaletteSource[] = PALETTE_SOURCES,
): PaletteSection[] {
  return rankPalette(paletteEntries(ctx, sources), ctx.query);
}

export type { PaletteSection } from "./rank";
export { flattenSections, moveActive, paletteScore, rankPalette } from "./rank";
export * from "./types";

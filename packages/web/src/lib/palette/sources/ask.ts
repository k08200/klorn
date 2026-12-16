/**
 * Palette source: "Ask Klorn: …" — the typed text handed to the Assistant
 * (productization plan §2, "CommandPalette (actions plus 'Ask:')"). Nothing is
 * sent from here: the panel opens with the text in its composer and the user
 * sends it. Shown only while there is a query. Pure.
 */

import type { PaletteContext, PaletteEntry, PaletteSource } from "../types";

/** The longest question carried over; the composer keeps its own limit. */
export const ASK_MAX_CHARS = 500;

export function askEntries(ctx: PaletteContext): PaletteEntry[] {
  const text = ctx.query.trim().slice(0, ASK_MAX_CHARS);
  if (!text) return [];
  return [
    {
      id: "ask.assistant",
      group: "ask",
      label: ctx.t("shellV3.palette.ask", { query: text }),
      echo: true,
      target: { kind: "ask", text },
    },
  ];
}

export const askSource: PaletteSource = { id: "ask", entries: askEntries };

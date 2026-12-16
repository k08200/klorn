/**
 * Palette source: the current screen's actions, straight from the hotkey
 * table (lib/hotkeys.ts `palette: true` entries with a mounted handler), so
 * the palette and the keys never disagree. Pure: the frame reads the registry
 * and passes the live list in the context.
 */

import type { PaletteContext, PaletteEntry, PaletteSource } from "../types";

export function actionEntries(ctx: PaletteContext): PaletteEntry[] {
  return ctx.actions.map((action) => ({
    id: `action.${action.id}`,
    group: "actions",
    label: action.label,
    sublabel: action.sublabel,
    target: { kind: "run", run: action.run },
  }));
}

export const actionsSource: PaletteSource = { id: "actions", entries: actionEntries };

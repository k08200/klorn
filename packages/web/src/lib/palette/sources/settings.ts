/**
 * Palette source: every Settings section by name ("Notifications" lands on
 * /settings/notifications). The list is the settings registry's own, so a
 * section added there shows up here. Pure.
 */

import { SETTINGS_SECTIONS, settingsSectionHref } from "../../../app/settings/sections";
import type { PaletteContext, PaletteEntry, PaletteSource } from "../types";

export function settingsEntries(ctx: PaletteContext): PaletteEntry[] {
  const settings = ctx.t("settings.title");
  return SETTINGS_SECTIONS.map((section) => ({
    id: `settings.${section.id}`,
    group: "settings",
    label: ctx.t(section.labelKey),
    sublabel: settings,
    target: { kind: "route", href: settingsSectionHref(section.id) },
  }));
}

export const settingsSource: PaletteSource = { id: "settings", entries: settingsEntries };

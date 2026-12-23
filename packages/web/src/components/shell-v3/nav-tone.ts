import type { IconName } from "../icons";

/**
 * The colour of each destination's icon (founder, 2026-12-22): the glyph
 * alone is tinted, never its label or a count. Tokens in globals.css; none is
 * a lane's colour, so a tint never reads as a lane.
 */
const NAV_TONE: Partial<Record<IconName, string>> = {
  today: "text-nav-today",
  mail: "text-nav-mail",
  calendar: "text-nav-calendar",
  assistant: "text-nav-assistant",
};

export const navTone = (icon: IconName): string => NAV_TONE[icon] ?? "";

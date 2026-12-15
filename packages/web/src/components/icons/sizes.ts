/** Icon sizes and their strokes (Design System v3, §3.7). Pure, for <Icon> and the tests. */

export type IconSize = 16 | 20 | 24;

/** 16 compact / in-row: 1.5 · 20 toolbar / sidebar and 24 touch nav: 1.75. */
export const ICON_STROKE: Record<IconSize, number> = { 16: 1.5, 20: 1.75, 24: 1.75 };

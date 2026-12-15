/**
 * How tall a chat composer is: its content, up to a cap, then it scrolls.
 *
 * A `rows={1}` textarea never grows, so a multi-line message showed only its
 * last line. The composer now measures its content on every change and takes
 * that height, up to 40% of the viewport (never under MIN_CAP_PX, never over
 * MAX_CAP_PX); past the cap it scrolls inside itself. Pure so the api vitest
 * suite can pin it; the hook is lib/use-autosize-textarea.ts.
 */

/** The cap never drops below about five lines, even on a short landscape phone. */
export const MIN_CAP_PX = 120;
/** Nor grows past what a long letter needs before scrolling is the better read. */
export const MAX_CAP_PX = 360;
const VIEWPORT_SHARE = 0.4;

/** The tallest the composer may grow for this viewport height. */
export function composerMaxHeight(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return MIN_CAP_PX;
  return Math.round(Math.min(MAX_CAP_PX, Math.max(MIN_CAP_PX, viewportHeight * VIEWPORT_SHARE)));
}

export interface AutosizeStyle {
  height: number;
  overflowY: "hidden" | "auto";
}

/**
 * The height for content measuring `scrollHeight` (measured with the height
 * reset to auto), and whether the box scrolls. Overflow stays hidden below the
 * cap so no scrollbar flickers in while typing the first lines.
 */
export function autosizeStyle(scrollHeight: number, maxHeight: number): AutosizeStyle {
  const content = Math.max(0, Math.ceil(scrollHeight));
  if (content > maxHeight) return { height: maxHeight, overflowY: "auto" };
  return { height: content, overflowY: "hidden" };
}

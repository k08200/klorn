/**
 * How big the mail body is drawn (MailFrame), and the two-finger pinch on it.
 *
 * - The body follows the OS text size: the app's root font size (Dynamic Type
 *   on iOS via -apple-system-body, the font scale on Android) over the 16px
 *   design base.
 * - A text mail (fits the frame's width): pinch scales the text, which then
 *   re-wraps to the screen — CSS `zoom` on the frame's root, so there is never
 *   a sideways scroll. The scale (80–200%) is remembered on this device.
 * - A wide mail (a designed newsletter whose fixed-width layout is wider than
 *   the screen): pinch zooms the picture, 100–300%, and it pans sideways. Not
 *   remembered: each wide mail opens fitted.
 *
 * Pure apart from the small kv helpers at the end.
 */
import { kv } from "../../platform/kv";

export const TEXT_SCALE_MIN = 0.8;
export const TEXT_SCALE_MAX = 2;
export const WIDE_SCALE_MIN = 1;
export const WIDE_SCALE_MAX = 3;
const DESIGN_BASE_PX = 16;
const KEY = "klorn-reader-text-scale";

export type BodyKind = "text" | "wide";

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/** The OS text size as a factor of the 16px design base (1 = default). */
export function osTextFactor(rootFontPx: number): number {
  return Number.isFinite(rootFontPx) && rootFontPx > 0 ? rootFontPx / DESIGN_BASE_PX : 1;
}

/** A mail whose layout is wider than the frame (beyond a rounding slack) is a wide one. */
export function bodyKindOf(contentWidth: number, frameWidth: number): BodyKind {
  return contentWidth > frameWidth + 4 ? "wide" : "text";
}

/** The scale a pinch asks for: where it started, times how far the fingers spread. */
export function pinchScale(
  startScale: number,
  startDistance: number,
  distance: number,
  kind: BodyKind,
): number {
  if (!(startDistance > 0) || !(distance > 0)) return startScale;
  const next = startScale * (distance / startDistance);
  return kind === "text"
    ? clamp(next, TEXT_SCALE_MIN, TEXT_SCALE_MAX)
    : clamp(next, WIDE_SCALE_MIN, WIDE_SCALE_MAX);
}

/** The CSS zoom of a text mail: the OS text size times the user's own pinch. */
export function textZoom(osFactor: number, textScale: number): number {
  return Math.round(osFactor * clamp(textScale, TEXT_SCALE_MIN, TEXT_SCALE_MAX) * 100) / 100;
}

export function distanceOf(a: { clientX: number; clientY: number }, b: typeof a): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

export async function loadTextScale(): Promise<number> {
  try {
    const raw = Number(await kv.getItem(KEY));
    return Number.isFinite(raw) && raw > 0 ? clamp(raw, TEXT_SCALE_MIN, TEXT_SCALE_MAX) : 1;
  } catch {
    return 1;
  }
}

export function saveTextScale(scale: number): void {
  void kv.setItem(KEY, String(clamp(scale, TEXT_SCALE_MIN, TEXT_SCALE_MAX))).catch(() => {});
}

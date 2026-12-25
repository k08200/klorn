/**
 * After a tap that closes what was under the finger (a confirm sheet, a card),
 * a second tap of a double tap would land on whatever comes up beneath: the tab
 * bar, whose tap leaves the screen and sends a waiting mail at once, or the next
 * card's button. A clear layer takes taps for a moment. Only taps: the keyboard
 * and a screen reader act on the element itself and are not held up.
 */
export const TAP_GUARD_MS = 500;

let layer: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function guardTaps(): void {
  clearTimeout(timer);
  if (!layer) {
    layer = document.createElement("div");
    layer.dataset.tapGuard = "";
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, { position: "fixed", inset: "0", zIndex: "1000" });
    document.body.append(layer);
  }
  timer = setTimeout(() => {
    layer?.remove();
    layer = null;
  }, TAP_GUARD_MS);
}

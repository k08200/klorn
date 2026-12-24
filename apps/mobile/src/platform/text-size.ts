/**
 * How much bigger the phone draws text than designed, and how far text in
 * fixed columns (tab bar names, week and month days, segmented tabs) follows it. iOS reports it in the root font size; Android's
 * WebView only draws larger, so the drawn width of a sample is compared with
 * the same sample on a canvas, which the setting never touches.
 */

/** Text in fixed columns grows this much at most: past it, neighbours overlap on a phone. */
export const TAB_TEXT_MAX = 1.15;

/** What to multiply the tab text by so it is drawn at most TAB_TEXT_MAX times its size. */
export function tabTextCap(factor: number): number {
  return Number.isFinite(factor) && factor > TAB_TEXT_MAX ? TAB_TEXT_MAX / factor : 1;
}

const SAMPLE = "MMMMMMMMMM";
const FONT = "sans-serif";

/** Sets `--tab-text-cap` on <html> and keeps it current. Returns the uninstaller. */
export function installTextSizeCap(): () => void {
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas || typeof ResizeObserver === "undefined") return () => {};
  canvas.font = `16px ${FONT}`;
  const designed = canvas.measureText(SAMPLE).width;
  const probe = document.createElement("span");
  probe.textContent = SAMPLE;
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = `position:absolute;top:0;left:0;visibility:hidden;pointer-events:none;white-space:nowrap;font:400 1rem/1 ${FONT};letter-spacing:0`;
  document.body.append(probe);
  const root = document.documentElement;
  const apply = () => {
    const cap = tabTextCap(probe.getBoundingClientRect().width / designed);
    root.style.setProperty("--tab-text-cap", cap.toFixed(3));
  };
  apply();
  const watch = new ResizeObserver(apply);
  watch.observe(probe);
  return () => {
    watch.disconnect();
    probe.remove();
    root.style.removeProperty("--tab-text-cap");
  };
}

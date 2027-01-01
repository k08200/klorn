"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/** What floats over a mail or a list: its edge bends what passes behind. The bars
    on the blue frame have nothing moving behind them, and there it cost frames. */
const LENSES = [
  '[data-float="back"]',
  '[data-float="ends"]',
  '[data-float="group"]',
  '[data-float="head"]',
  '[data-float="bar"]',
  '[data-testid="bottom-tabs"]',
].join(",");
/** How far the edge reaches in, and how strongly it bends (px). */
const BEZEL = 14;
const BEND = 46;
const SVG = "http://www.w3.org/2000/svg";

/**
 * Only Chromium (and the Windows app's web view) bends what lies behind an
 * element through an SVG filter in `backdrop-filter`. WebKit draws nothing for
 * it (webkit.org/b/245510); there the glass keeps its rim, blur and colour.
 */
function bends(): boolean {
  const { userAgentData, deviceMemory, hardwareConcurrency } = navigator as Navigator & {
    userAgentData?: { brands?: { brand: string }[] };
    deviceMemory?: number;
  };
  // A weak machine keeps the blur and leaves the bending out.
  if ((deviceMemory ?? 8) <= 4 || (hardwareConcurrency || 8) <= 4) return false;
  return userAgentData?.brands?.some(({ brand }) => brand === "Chromium") === true;
}

/** Red: sideways, green: up and down; grey in the middle, where nothing bends. */
function map(width: number, height: number, radius: number): string {
  const inner = `x="${BEZEL}" y="${BEZEL}" width="${Math.max(1, width - 2 * BEZEL)}" height="${Math.max(1, height - 2 * BEZEL)}" rx="${Math.max(2, radius - BEZEL / 2)}"`;
  const svg = `<svg xmlns="${SVG}" width="${width}" height="${height}"><defs><linearGradient id="x"><stop stop-color="#f00"/><stop offset="1" stop-color="#000"/></linearGradient><linearGradient id="y" x2="0" y2="1"><stop stop-color="#0f0"/><stop offset="1" stop-color="#000"/></linearGradient><filter id="b"><feGaussianBlur stdDeviation="${BEZEL / 2}"/></filter></defs><rect width="100%" height="100%"/><rect width="100%" height="100%" fill="url(#x)"/><rect width="100%" height="100%" fill="url(#y)" style="mix-blend-mode:screen"/><rect ${inner} fill="#808000" filter="url(#b)"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function draw(filter: SVGFilterElement, el: HTMLElement) {
  const width = Math.round(el.offsetWidth);
  const height = Math.round(el.offsetHeight);
  if (width === 0 || height === 0) return;
  const radius = Number.parseFloat(getComputedStyle(el).borderRadius) || 0;
  const size = { x: "0", y: "0", width: `${width}`, height: `${height}` };
  const image = document.createElementNS(SVG, "feImage");
  const bend = document.createElementNS(SVG, "feDisplacementMap");
  const set = (node: Element, values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) node.setAttribute(name, value);
  };
  set(filter, { ...size, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
  set(image, { ...size, href: map(width, height, radius), result: "map" });
  set(bend, {
    in: "SourceGraphic",
    in2: "map",
    scale: `${BEND}`,
    xChannelSelector: "R",
    yChannelSelector: "G",
  });
  filter.replaceChildren(image, bend);
}

/** Dresses the page in glass (app/liquid.css) while `on`; see LIQUID_GLASS. */
export function useLiquidGlass(on: boolean): void {
  const pathname = usePathname();
  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    root.setAttribute("data-liquid", "");
    // WebKit leaves the room for the head (scroll-margin) out when a row is
    // focused, but keeps it when the row is asked into view.
    let asked = 0;
    const clear = ({ target }: FocusEvent) => {
      if (!(target instanceof Element) || !target.closest("[data-triage-row]")) return;
      if (!target.matches(":focus-visible")) return;
      cancelAnimationFrame(asked);
      asked = requestAnimationFrame(() => target.scrollIntoView({ block: "nearest" }));
    };
    document.addEventListener("focusin", clear);
    return () => {
      cancelAnimationFrame(asked);
      document.removeEventListener("focusin", clear);
      root.removeAttribute("data-liquid");
    };
  }, [on]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another page has other bars
  useEffect(() => {
    if (!on || !bends()) return;
    const defs = document.createElementNS(SVG, "svg");
    defs.setAttribute("aria-hidden", "true");
    defs.style.cssText = "position:absolute;width:0;height:0";
    const lenses = new Map<Element, SVGFilterElement>();
    const resized = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const lens = lenses.get(target);
        if (lens) draw(lens, target as HTMLElement);
      }
    });
    document.body.append(defs);
    let made = 0;
    let asked = 0;
    const look = () => {
      asked = 0;
      for (const [el, lens] of lenses) {
        if (el.isConnected) continue;
        resized.unobserve(el);
        lens.remove();
        lenses.delete(el);
      }
      for (const el of document.querySelectorAll<HTMLElement>(LENSES)) {
        if (lenses.has(el)) continue;
        const lens = document.createElementNS(SVG, "filter");
        lens.id = `ph-lens-${made++}`;
        defs.append(lens);
        lenses.set(el, lens);
        el.style.setProperty("--lg-lens", `url(#${lens.id})`);
        resized.observe(el);
      }
    };
    look();
    // An open mail's bars come with the mail, after the page.
    const added = new MutationObserver(() => {
      asked ||= requestAnimationFrame(look);
    });
    added.observe(document.body, { childList: true, subtree: true });
    return () => {
      added.disconnect();
      cancelAnimationFrame(asked);
      resized.disconnect();
      for (const el of lenses.keys()) (el as HTMLElement).style.removeProperty("--lg-lens");
      defs.remove();
    };
  }, [on, pathname]);
}

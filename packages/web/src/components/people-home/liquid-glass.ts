"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/** Bars on the blue frame: light runs behind them, so their edges can bend it. */
const LENSES = ".ph-strip, .ph-nav, .ph-search";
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
  const { userAgentData } = navigator as Navigator & {
    userAgentData?: { brands?: { brand: string }[] };
  };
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
    return () => root.removeAttribute("data-liquid");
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
    document.querySelectorAll<HTMLElement>(LENSES).forEach((el, i) => {
      const lens = document.createElementNS(SVG, "filter");
      lens.id = `ph-lens-${i}`;
      defs.append(lens);
      lenses.set(el, lens);
      el.style.setProperty("--lg-lens", `url(#${lens.id})`);
      resized.observe(el);
    });
    document.body.append(defs);
    return () => {
      resized.disconnect();
      for (const el of lenses.keys()) (el as HTMLElement).style.removeProperty("--lg-lens");
      defs.remove();
    };
  }, [on, pathname]);
}

import type { Locator } from "@playwright/test";

/**
 * The lowest text contrast inside `root`, as painted: every ancestor
 * background is composited (tints are translucent) and any CSS colour,
 * oklch included, is read back as sRGB pixels. Disabled controls are exempt
 * (WCAG 1.4.3).
 */
export async function lowestContrast(root: Locator): Promise<{ ratio: number; text: string }> {
  return root.evaluate((root) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("no canvas");
    const luminance = (layers: string[]) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        ctx.fillStyle = layer;
        ctx.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    let worst = { ratio: Number.POSITIVE_INFINITY, text: "" };
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      const text = [...el.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent?.trim())
        .join("");
      if (!text || el.closest(":disabled") || el.tagName === "OPTION") continue;
      const layers: string[] = [];
      for (let at: HTMLElement | null = el; at; at = at.parentElement) {
        layers.unshift(getComputedStyle(at).backgroundColor);
      }
      const back = luminance(["#fff", ...layers]);
      const ink = luminance(["#fff", ...layers, getComputedStyle(el).color]);
      const ratio = (Math.max(back, ink) + 0.05) / (Math.min(back, ink) + 0.05);
      if (ratio < worst.ratio) worst = { ratio, text };
    }
    return worst;
  });
}

import type { BrowserContext, Page } from "@playwright/test";

/**
 * Lets a test read what was copied. Only Chromium can be given the real
 * clipboard; elsewhere the page gets one of its own, which keeps the text the
 * app handed over. Call it before the page is opened.
 */
export async function readableClipboard(page: Page, context: BrowserContext): Promise<void> {
  if (context.browser()?.browserType().name() === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    return;
  }
  await page.addInitScript(() => {
    let kept = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          kept = text;
        },
        readText: async () => kept,
      },
    });
  });
}

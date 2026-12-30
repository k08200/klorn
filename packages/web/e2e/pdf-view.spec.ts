import type { Page } from "@playwright/test";
import {
  DESKTOP,
  expect,
  FLAGS_ON,
  listMail,
  mailbox,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";
import {
  activePdf,
  CJK_LINES,
  cjkPdf,
  DAMAGED_PDF,
  lockedPdf,
  pagesPdf,
} from "./support/pdf-files";

/**
 * PDF files from a mail on screen (PDF_VIEW_ENABLED), every API call mocked:
 * pdf.js and what it needs come from our own site and only when a PDF is opened,
 * pages are drawn near the screen and dropped after, nothing in a file runs or
 * opens, and a file that cannot be shown says so in one line.
 */

const attachment = {
  id: "a",
  emailId: "e-1",
  filename: "contract.pdf",
  mimeType: "application/pdf",
  size: 1000,
  summary: null,
  textPreview: null,
  keyPoints: [],
  extractedFields: {},
  category: null,
  analysisStatus: "ANALYZED",
  analysisError: null,
  canView: true,
};

/** Open the mail and its PDF; the answer lists every address asked for. */
async function openPdf(page: Page, file: Buffer) {
  const mail = { ...listMail("e-1", "Contract"), threadId: null, cc: null, body: "Text" };
  const box = mailbox([listMail("e-1", "Contract")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: signedInUser(FLAGS_ON) } };
    if (call.path === "/api/email/e-1" && call.method === "GET") {
      return {
        body: { ...mail, renderHtml: null, unsubscribe: null, attachments: [attachment] },
      };
    }
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  await page.route("**/api/email/e-1/attachments/*/view", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fallback()
      : route.fulfill({
          contentType: "application/pdf",
          headers: { "access-control-allow-origin": "*" },
          body: file,
        }),
  );
  const asked: string[] = [];
  page.context().on("request", (request) => asked.push(request.url()));
  await page.goto("/email/e-1?markRead=false");
  const open = page.getByRole("button", { name: "Open contract.pdf" });
  await expect(open).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(asked.filter((url) => url.includes("pdf"))).toEqual([]);
  await open.click();
  return { asked, dialog: page.getByRole("dialog", { name: "contract.pdf" }), open };
}

const inkOf = (page: Page, number: number) =>
  page
    .getByRole("region", { name: new RegExp(`^Page ${number} of`) })
    .locator("canvas")
    .evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      if (canvas.width === 0) return 0;
      const context = canvas.getContext("2d");
      const data = context?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] < 128 && data[i + 3] > 128) dark += 1;
      return dark;
    });

test.use({ viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

test("draws the pages near the screen, drops them after, and zooms", async ({ page }) => {
  const { dialog, open, asked } = await openPdf(page, pagesPdf(30));
  await expect(dialog.getByText("Made-up page 1", { exact: true })).toBeAttached();
  await expect.poll(() => inkOf(page, 1)).toBeGreaterThan(100);
  await expect(dialog.getByRole("region", { name: "Page 30 of 30" })).toBeAttached();
  expect(await inkOf(page, 30)).toBe(0);

  const area = dialog.getByRole("region", { name: "File" });
  await expect(area).toBeFocused();
  await page.keyboard.press("End");
  await expect.poll(() => inkOf(page, 30)).toBeGreaterThan(100);
  await expect.poll(() => inkOf(page, 1)).toBe(0);
  await page.keyboard.press("Home");
  await expect.poll(() => inkOf(page, 1)).toBeGreaterThan(100);

  const first = dialog.getByRole("region", { name: "Page 1 of 30" });
  const before = (await first.boundingBox())?.width ?? 0;
  await dialog.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(async () => (await first.boundingBox())?.width).toBeGreaterThan(before * 1.4);
  await expect.poll(() => inkOf(page, 1)).toBeGreaterThan(100);
  await expect(dialog.getByRole("button", { name: "Zoom out" })).toBeEnabled();

  // Everything came from our own site (the made-up API aside).
  const own = new URL(page.url()).origin;
  const others = asked.filter((url) => !url.startsWith(own) && !url.startsWith("blob:"));
  expect(others.filter((url) => !new URL(url).pathname.startsWith("/api/"))).toEqual([]);

  expect(page.workers()).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect.poll(() => page.workers().length).toBe(0);
});

test("Korean, Japanese and Chinese without fonts in the file are read", async ({ page }) => {
  const { dialog, asked } = await openPdf(page, cjkPdf());
  for (const line of Object.values(CJK_LINES)) {
    await expect(dialog.getByRole("region", { name: "Page 1 of 1" })).toContainText(line);
  }
  await expect.poll(() => inkOf(page, 1)).toBeGreaterThan(1000);
  expect(asked.some((url) => url.includes("/cmaps/"))).toBe(true);
});

test("nothing inside a file runs or opens", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/JpxError|JPX|decode/i);
  const dialogs: string[] = [];
  page.on("dialog", (box) => {
    dialogs.push(box.message());
    void box.dismiss();
  });
  const { dialog, asked } = await openPdf(page, activePdf());
  const text = dialog.getByText("A link is here");
  await expect(text).toBeAttached();
  await expect.poll(() => inkOf(page, 1)).toBeGreaterThan(100);
  const url = page.url();
  await text.click({ force: true });
  await page.waitForTimeout(500);
  await expect(dialog.getByRole("link")).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(1);
  expect(page.url()).toBe(url);
  expect(dialogs).toEqual([]);
  expect(asked.filter((address) => address.includes("evil.example"))).toEqual([]);
  // The picture is broken, but its decoder came, and without WebAssembly.
  expect(asked.some((address) => address.endsWith("openjpeg_nowasm_fallback.js"))).toBe(true);
  expect(asked.filter((address) => address.endsWith(".wasm"))).toEqual([]);
});

for (const [what, file, line] of [
  ["locked", lockedPdf(), "locked with a password"],
  ["damaged", DAMAGED_PDF, "damaged and cannot be shown"],
] as const) {
  test(`a ${what} file says so, and Download stays`, async ({ page }) => {
    const { dialog } = await openPdf(page, file);
    await expect(dialog.getByRole("alert")).toContainText(line);
    await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Download" })).toBeVisible();
  });
}

test("fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const { dialog } = await openPdf(page, pagesPdf(3));
  await expect.poll(() => inkOf(page, 1)).toBeGreaterThan(50);
  const area = dialog.getByRole("region", { name: "File" });
  expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const name of ["Zoom out", "Zoom in", "Download", "Close"]) {
    await expect(dialog.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
});

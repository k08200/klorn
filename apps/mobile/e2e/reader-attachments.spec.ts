/**
 * Stage 2c: a mail's attachments open in the app for their type, or go to the
 * share sheet (save to Files / Drive, send). On native that is
 * platform/device-file.ts; in the browser the file downloads under its name.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, path: string, width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
  await settle(page);
}

const NAME = "계약서_v3_한빛파트너스.pdf";

test("open and share are two 44pt targets; opening downloads the file in a browser", async ({
  page,
}) => {
  await phone(page, "/mail/email-att-push-1");
  const list = page.getByRole("region", { name: "첨부 파일" });
  const open = list.getByRole("button", { name: `${NAME} 열기` });
  const share = list.getByRole("button", { name: `${NAME} 공유 또는 저장` });
  for (const b of [open, share]) {
    const box = await b.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  }
  const [download] = await Promise.all([page.waitForEvent("download"), open.click()]);
  // Headless Chromium names a non-ASCII download "download"; the bytes are the check.
  expect(download.url()).toMatch(/^blob:/);
  const fs = await import("node:fs/promises");
  expect((await fs.readFile(await download.path())).toString("latin1")).toMatch(/^%PDF-/);
  await expect(open).toBeEnabled();
});

test("320pt: a long file name truncates and the share button stays on the row", async ({
  page,
}) => {
  await phone(page, "/mail/email-att-push-1", 320);
  const list = page.getByRole("region", { name: "첨부 파일" });
  const share = list.getByRole("button", { name: `${NAME} 공유 또는 저장` });
  const box = await share.boundingBox();
  expect(box ? box.x + box.width : 999).toBeLessThanOrEqual(320);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

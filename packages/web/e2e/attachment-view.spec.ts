import { deflateSync } from "node:zlib";
import type { Page, Route } from "@playwright/test";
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

/**
 * Pictures from a mail on screen (ATTACHMENT_VIEW_ENABLED), every API call
 * mocked: no button without the server's `canView`, nothing loaded before the
 * press, keyboard and focus, one load at a time, and one clear line with
 * Download when a picture cannot be shown.
 */

/** A plain PNG of the given size, built here so that no binary file is needed. */
function png(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7a)]);
  const rows = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const file = (id: string, filename: string, canView: boolean) => ({
  id,
  emailId: "e-1",
  filename,
  mimeType: canView ? "image/png" : "image/svg+xml",
  size: 1000,
  summary: null,
  textPreview: null,
  keyPoints: [],
  extractedFields: {},
  category: null,
  analysisStatus: "ANALYZED",
  analysisError: null,
  ...(canView ? { canView: true } : {}),
});

async function openMail(page: Page, attachments: unknown[], serve: (route: Route) => unknown) {
  const mail = { ...listMail("e-1", "Photos"), threadId: null, cc: null, body: "Text" };
  const box = mailbox([listMail("e-1", "Photos")], (call) => {
    if (call.path === "/api/auth/me") return { body: { user: signedInUser(FLAGS_ON) } };
    if (call.path === "/api/email/e-1" && call.method === "GET") {
      return { body: { ...mail, renderHtml: null, unsubscribe: null, attachments } };
    }
    if (call.path === "/api/email/e-1/next") return { body: { next: null } };
    return undefined;
  });
  await signIn(page, { flags: FLAGS_ON, handler: box.handler });
  const loads: string[] = [];
  await page.route("**/api/email/e-1/attachments/*/view", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    loads.push(route.request().url().split("/").at(-2) ?? "");
    await serve(route);
  });
  await page.goto("/email/e-1?markRead=false");
  await expect(page.getByRole("heading", { level: 1, name: "Photos" })).toBeVisible();
  return loads;
}

const CORS = { "access-control-allow-origin": "*" };
const picture =
  (width = 40, height = 30) =>
  (route: Route) =>
    route.fulfill({ contentType: "image/png", headers: CORS, body: png(width, height) });
const refuse = (status: number) => (route: Route) =>
  route.fulfill({ status, headers: CORS, contentType: "application/json", body: "{}" });

test.use({ viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

test("no button where the server does not offer it", async ({ page }) => {
  await openMail(page, [file("a", "logo.svg", false)], picture());
  await expect(page.getByRole("button", { name: "Download original" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Open logo/ })).toHaveCount(0);
});

test("opens on a press, by keyboard, and gives the focus back", async ({ page }) => {
  const loads = await openMail(
    page,
    [file("a", "one.png", true), file("s", "logo.svg", false), file("b", "two.png", true)],
    picture(),
  );
  const open = page.getByRole("button", { name: "Open one.png" });
  await expect(open).toBeVisible();
  expect(loads).toEqual([]);

  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "one.png" });
  const image = dialog.getByRole("img", { name: "one.png" });
  await expect(image).toBeVisible();
  expect(await image.getAttribute("src")).toMatch(/^blob:/);
  await expect(dialog.getByText("1 of 2")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Download" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Previous" })).toBeDisabled();

  await page.keyboard.press("ArrowRight");
  const second = page.getByRole("dialog", { name: "two.png" });
  await expect(second.getByRole("img", { name: "two.png" })).toBeVisible();
  await expect(second.getByRole("button", { name: "Next" })).toBeDisabled();
  expect(loads).toEqual(["a", "b"]);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
});

test("a large picture fits, and scrolls at its actual size", async ({ page }) => {
  await openMail(page, [file("a", "big.png", true)], picture(3000, 2000));
  await page.getByRole("button", { name: "Open big.png" }).click();
  const dialog = page.getByRole("dialog", { name: "big.png" });
  const image = dialog.getByRole("img");
  await expect(image).toBeVisible();
  const area = dialog.getByRole("region", { name: "File" });
  const fits = () => area.evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(await fits()).toBe(true);
  expect(await area.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);

  const actual = dialog.getByRole("button", { name: "Actual size" });
  await actual.click();
  await expect(actual).toHaveAttribute("aria-pressed", "true");
  expect(await fits()).toBe(false);
  expect((await image.boundingBox())?.width).toBe(3000);
});

test("says why a picture is not shown, and Download stays", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/413|415|503/);
  for (const [status, line, again] of [
    [413, "too large to show", false],
    [415, "cannot be shown here", false],
    [503, "busy with other files", true],
  ] as const) {
    await openMail(page, [file("a", "one.png", true)], refuse(status));
    await page.getByRole("button", { name: "Open one.png" }).click();
    const dialog = page.getByRole("dialog", { name: "one.png" });
    await expect(dialog.getByRole("alert")).toContainText(line);
    await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(again ? 1 : 0);
    await expect(dialog.getByRole("button", { name: "Download" })).toBeVisible();
    // The next round's mocks go on top of these; see mail-keys.spec.ts.
  }
});

test("Try again loads it, and closing stops a load", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/503/);
  let calls = 0;
  await openMail(page, [file("a", "one.png", true)], async (route) => {
    calls += 1;
    if (calls === 1) return refuse(503)(route);
    if (calls === 2) return picture()(route);
    return undefined; // never answered
  });
  const open = page.getByRole("button", { name: "Open one.png" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "one.png" });
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");

  await open.click();
  await expect(dialog.getByRole("status")).toHaveText("Loading the file…");
  const stopped = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/a/view"));
  await page.keyboard.press("Escape");
  await stopped;
});

test("closes when the mail is read again without the file on screen", async ({ page }) => {
  await openMail(page, [file("a", "one.png", true), file("b", "two.png", true)], picture());
  let answer = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/email/e-1/attachments/analyze", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    await asked;
    const attachments = [file("b", "two.png", true)];
    const body = { analyzed: 1, attachments, candidateProfile: null, candidateIntake: null };
    return route.fulfill({ headers: CORS, json: body });
  });
  await page.getByRole("button", { name: "Reanalyze" }).click();
  await page.getByRole("button", { name: "Open one.png" }).click();
  await expect(page.getByRole("dialog", { name: "one.png" }).getByRole("img")).toBeVisible();
  answer();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open two.png" })).toBeVisible();
});

test("on a phone the picture and every button are inside the screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openMail(
    page,
    [
      file("a", "a-very-long-file-name-without-any-space-in-it-2026-12-29.png", true),
      file("b", "two.png", true),
    ],
    picture(3000, 2000),
  );
  await page.getByRole("button", { name: /^Open a-very/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img")).toBeVisible();
  for (const name of ["Previous", "Next", "Actual size", "Download", "Close"]) {
    await expect(dialog.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

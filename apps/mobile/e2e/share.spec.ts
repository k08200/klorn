/**
 * Stage 3: "Send with Klorn" — text or a link shared from another app opens a
 * new mail with it filled in. A browser has no share sheet; the `klorn:share`
 * event stands in for the native KlornShare plugin and runs the same path.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
  await settle(page);
}

const share = (page: Page, detail: unknown) =>
  page.evaluate((d) => {
    window.dispatchEvent(new CustomEvent("klorn:share", { detail: d }));
  }, detail);

test("a shared link opens a new mail with the page title and link", async ({ page }) => {
  await phone(page, "/today");
  await share(page, {
    subject: "Quarterly plan",
    text: "Worth a read",
    url: "https://example.com/plan",
  });
  await expect(page).toHaveURL(/\/mail(\?|$)/);
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer).toBeVisible();
  await expect(composer.getByLabel("제목")).toHaveValue("Quarterly plan");
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    "Worth a read\n\nhttps://example.com/plan",
  );
  await expect(composer.getByLabel("받는 사람", { exact: true })).toHaveValue("");
});

test("shared text works while Mail is already showing", async ({ page }) => {
  await phone(page, "/mail");
  await share(page, { text: "Call the venue before Friday" });
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    "Call the venue before Friday",
  );
});

test("an empty share does nothing", async ({ page }) => {
  await phone(page, "/calendar");
  await share(page, { text: "   ", url: "javascript:alert(1)" });
  await expect(page).toHaveURL(/\/calendar/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// ── Files (stage 2b-3 follow-up) ─────────────────────────────────────────────
// The shells copy shared files into the app's own storage and hand over their
// paths; in a browser a data: URL stands in for that path.

const dataUrl = (text: string, type: string) =>
  `data:${type};base64,${Buffer.from(text).toString("base64")}`;

test("shared files open a new mail with them attached", async ({ page }) => {
  await phone(page, "/today");
  await share(page, {
    text: "Signed copy attached",
    files: [
      {
        name: "계약서.pdf",
        type: "application/pdf",
        path: dataUrl("%PDF-1.7\n", "application/pdf"),
      },
      { name: "photo.png", type: "image/png", path: dataUrl("png-bytes", "image/png") },
    ],
  });
  await expect(page).toHaveURL(/\/mail(\?|$)/);
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue("Signed copy attached");
  const list = composer.getByRole("list", { name: "첨부 파일" });
  await expect(list).toContainText("계약서.pdf");
  await expect(list).toContainText("photo.png");
  await expect(composer.getByRole("alert")).toHaveCount(0);
});

test("a shared file the server would refuse is named, the rest still come", async ({ page }) => {
  await phone(page, "/mail");
  await share(page, {
    files: [
      { name: "notes.txt", type: "text/plain", path: dataUrl("hi", "text/plain") },
      {
        name: "setup.exe",
        type: "application/x-msdownload",
        path: dataUrl("MZ", "application/x-msdownload"),
      },
    ],
  });
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer.getByRole("list", { name: "첨부 파일" })).toContainText("notes.txt");
  await expect(composer.getByRole("alert")).toHaveText("이 형식의 파일은 보낼 수 없어요.");
});

test("with COMPOSE_V2 dark the text still opens and the files are said to stay behind", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/mail", { scenario: "flagsOff", insets: "47,0,34,0" });
  await settle(page);
  await share(page, {
    text: "Here it is",
    files: [{ name: "a.pdf", type: "application/pdf", path: dataUrl("%PDF", "application/pdf") }],
  });
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue("Here it is");
  await expect(composer.getByRole("list", { name: "첨부 파일" })).toHaveCount(0);
  await expect(page.getByText("공유한 파일은 아직 첨부할 수 없어 글만 옮겼어요.")).toBeVisible();
});

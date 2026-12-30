/**
 * Stage 2b-3 against the mock API: files on a new mail and a reply
 * (COMPOSE_V2). Picked files are checked against the server's caps before a
 * byte is read, shown on the confirm sheet, and covered by the hash the device
 * sends: the server's sendEmailPayloadHash with each file's sha256.
 */
import crypto from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";
import { mockState } from "./mail-helpers";

async function phone(page: Page, path: string, scenario = "default") {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { scenario, insets: "47,0,34,0" });
  await settle(page);
}

async function newMail(page: Page) {
  await page.getByRole("button", { name: "새 메일 쓰기" }).click();
  const composer = page.getByRole("dialog", { name: "새 메일" });
  await expect(composer.getByLabel("받는 사람", { exact: true })).toBeFocused();
  return composer;
}

const PDF = Buffer.from("%PDF-1.7\n계약서 본문\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

function sendHash(input: {
  to: string;
  subject: string;
  body: string;
  files: Array<{ name: string; type: string; bytes: Buffer }>;
}) {
  const attachments = input.files
    .map((f) => ({
      name: f.name.normalize("NFC"),
      type: f.type,
      sha256: sha(f.bytes),
      size: f.bytes.length,
    }))
    .sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  return sha(
    Buffer.from(
      JSON.stringify({
        v: "v1",
        action: "send_email",
        to: input.to,
        subject: input.subject,
        body: input.body,
        attachments,
      }),
    ),
  );
}

test("a new mail with files: pick, remove, review, and the hash covers each file", async ({
  page,
}) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer.getByLabel("받는 사람", { exact: true }).fill("haeun@hanbit.example");
  await composer.getByLabel("제목").fill("계약서 전달");
  await composer.getByLabel("내용", { exact: true }).fill("첨부 확인 부탁드려요.");
  const input = composer.getByTestId("composer-file-input");
  await input.setInputFiles([
    { name: "계약서 v3.pdf", mimeType: "application/pdf", buffer: PDF },
    { name: "서명.png", mimeType: "image/png", buffer: PNG },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") },
  ]);
  const files = composer.getByRole("list", { name: "첨부 파일" });
  await expect(files.getByRole("listitem")).toHaveCount(3);
  await expect(files).toContainText("계약서 v3.pdf");
  await expect(files).toContainText("서명.png");
  await files.getByRole("button", { name: "notes.txt 빼기" }).click();
  await expect(files.getByRole("listitem")).toHaveCount(2);
  await composer.getByRole("button", { name: "검토", exact: true }).click();

  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  const shown = confirm.getByRole("list", { name: "첨부 파일" });
  await expect(shown).toContainText("계약서 v3.pdf");
  await expect(shown).toContainText("서명.png");
  // Review only: no remove buttons here.
  await expect(shown.getByRole("button")).toHaveCount(0);
  expect((await mockState(page)).sent).toEqual([]);
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "보냈어요" })).toContainText(
    /내용 지문 [0-9a-f]{12}/,
  );
  expect((await mockState(page)).sent).toEqual([
    {
      to: "haeun@hanbit.example",
      subject: "계약서 전달",
      body: "첨부 확인 부탁드려요.",
      files: [
        { name: "계약서 v3.pdf", type: "application/pdf", size: PDF.length },
        { name: "서명.png", type: "image/png", size: PNG.length },
      ],
      confirmedHash: sendHash({
        to: "haeun@hanbit.example",
        subject: "계약서 전달",
        body: "첨부 확인 부탁드려요.",
        files: [
          { name: "계약서 v3.pdf", type: "application/pdf", bytes: PDF },
          { name: "서명.png", type: "image/png", bytes: PNG },
        ],
      }),
    },
  ]);
});

test("a reply with a file goes in the thread, from the mail's own account", async ({ page }) => {
  await phone(page, "/mail/email-att-push-1");
  await page.getByRole("button", { name: "고쳐 쓰기" }).click();
  const composer = page.getByRole("dialog", { name: "답장" });
  await composer.getByLabel("답장 내용").fill("서명본 보내드려요.");
  await composer
    .getByTestId("composer-file-input")
    .setInputFiles([{ name: "서명본.pdf", mimeType: "application/pdf", buffer: PDF }]);
  await expect(composer.getByRole("list", { name: "첨부 파일" })).toContainText("서명본.pdf");
  await composer.getByRole("button", { name: "검토", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "보냈어요" })).toBeVisible();
  const [sent] = (await mockState(page)).sent;
  expect(sent).toMatchObject({
    to: "seoyeon@hanbitpartners.example",
    subject: "Re: 계약서 수정본 — 오늘 서명 가능할까요?",
    inReplyTo: "email-att-push-1",
    files: [{ name: "서명본.pdf", type: "application/pdf", size: PDF.length }],
  });
  expect(sent?.from).toBeUndefined();
});

test("files the server would refuse are refused here, before anything is read", async ({
  page,
}) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  const input = composer.getByTestId("composer-file-input");
  await input.setInputFiles([
    { name: "setup.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") },
  ]);
  await expect(composer.getByRole("alert")).toHaveText("이 형식의 파일은 보낼 수 없어요.");
  await expect(composer.getByRole("list", { name: "첨부 파일" })).toHaveCount(0);
  await input.setInputFiles(
    Array.from({ length: 11 }, (_, i) => ({
      name: `scan-${i + 1}.jpg`,
      mimeType: "image/jpeg",
      buffer: Buffer.from([i]),
    })),
  );
  await expect(composer.getByRole("alert")).toHaveText("파일은 10개까지 첨부할 수 있어요.");
  // The ten that fit are kept; the eleventh is the one refused.
  await expect(composer.getByRole("list", { name: "첨부 파일" }).getByRole("listitem")).toHaveCount(
    10,
  );
});

test("closing with only a file picked asks first", async ({ page }) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer
    .getByTestId("composer-file-input")
    .setInputFiles([{ name: "a.pdf", mimeType: "application/pdf", buffer: PDF }]);
  await expect(composer.getByRole("list", { name: "첨부 파일" })).toBeVisible();
  await composer.getByRole("button", { name: "취소" }).click();
  await expect(page.getByRole("dialog", { name: "작성 중인 메일을 어떻게 할까요?" })).toBeVisible();
});

test("with COMPOSE_V2 dark there is no Attach", async ({ page }) => {
  await phone(page, "/mail", "flagsOff");
  const composer = await newMail(page);
  await expect(composer.getByRole("button", { name: "첨부", exact: true })).toHaveCount(0);
});

// ── Klorn drive (stage 2b-3b) ────────────────────────────────────────────────

test("a Klorn-drive file joins a new mail, and the hash covers the bytes that came", async ({
  page,
}) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer.getByLabel("받는 사람", { exact: true }).fill("haeun@hanbit.example");
  await composer.getByLabel("제목").fill("IR 덱");
  await composer.getByLabel("내용", { exact: true }).fill("덱 보내드려요.");
  await composer.getByRole("button", { name: "Klorn 드라이브" }).click();

  const picker = page.getByRole("dialog", { name: "Klorn 드라이브에서 첨부" });
  // Only files the Klorn drive holds: a Google Drive link has no bytes to send.
  await expect(picker).toContainText("투자 IR 덱 10월.key");
  await expect(picker).not.toContainText("2026 Q4 예산.xlsx");
  await picker.getByRole("button", { name: /투자 IR 덱 10월\.key/ }).click();
  await expect(picker).toBeHidden();

  const files = composer.getByRole("list", { name: "첨부 파일" });
  await expect(files).toContainText("투자 IR 덱 10월.key");
  await composer.getByRole("button", { name: "검토", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await expect(confirm.getByRole("list", { name: "첨부 파일" })).toContainText(
    "투자 IR 덱 10월.key",
  );
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "보냈어요" })).toBeVisible();

  // The mock's signed link serves these bytes (api/mock/transport.ts).
  const bytes = Buffer.from("mock drive file k-ir-deck\n");
  const type = "application/x-iwork-keynote-sffkey";
  const [sent] = (await mockState(page)).sent;
  expect(sent).toMatchObject({
    files: [{ name: "투자 IR 덱 10월.key", type, size: bytes.length }],
    confirmedHash: sendHash({
      to: "haeun@hanbit.example",
      subject: "IR 덱",
      body: "덱 보내드려요.",
      files: [{ name: "투자 IR 덱 10월.key", type, bytes }],
    }),
  });
});

test("a drive file that would break the caps says why, and cannot be picked", async ({ page }) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  // 8 MB here + the 18 MB deck would pass the 20 MB total.
  await composer.getByTestId("composer-file-input").setInputFiles([
    {
      name: "영상.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.alloc(8 * 1024 * 1024),
    },
  ]);
  await expect(composer.getByRole("list", { name: "첨부 파일" })).toContainText("영상.mp4");
  await composer.getByRole("button", { name: "Klorn 드라이브" }).click();
  const picker = page.getByRole("dialog", { name: "Klorn 드라이브에서 첨부" });
  const row = picker.getByRole("button", { name: /투자 IR 덱 10월\.key/ });
  await expect(row).toBeDisabled();
  await expect(row).toContainText("합계 20MB 초과");
});

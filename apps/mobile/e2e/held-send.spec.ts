/**
 * Undo send (MAIL_V3): the server holds a mail for the user's delay and answers
 * 202. The app never says "sent" before it has left (screens/mail/held-send.ts).
 */
import { expect, type Page, test } from "@playwright/test";
import { mockState } from "./mail-helpers";

test.use({ viewport: { width: 393, height: 852 } });

const TO = "haeun@hanbit.example";
const sheet = (page: Page, name: string) => page.getByRole("dialog", { name });

async function open(page: Page, path: string, scenario: string) {
  await page.goto(`${path}${path.includes("?") ? "&" : "?"}scenario=${scenario}`);
}

async function sendNew(page: Page, scenario: string) {
  await open(page, "/mail", scenario);
  await page.getByRole("button", { name: "새 메일 쓰기" }).click();
  const composer = sheet(page, "새 메일");
  await composer.getByLabel("받는 사람").fill(TO);
  await composer.getByLabel("제목").fill("회의록");
  await composer.getByLabel("내용", { exact: true }).fill("공유드려요.");
  await composer.getByRole("button", { name: "검토", exact: true }).click();
  await sheet(page, "보내기 전에 확인")
    .getByRole("button", { name: "보내기", exact: true })
    .click();
  await expect(sheet(page, "곧 보내요")).toContainText(/\d초 뒤에 보내요/);
}

test("new mail: waits, then shows the server's receipt", async ({ page }) => {
  await sendNew(page, "heldSend");
  await expect(sheet(page, "보냈어요")).toHaveCount(0);
  expect((await mockState(page)).sent).toEqual([]);
  const receipt = sheet(page, "보냈어요");
  await expect(receipt).toBeVisible({ timeout: 15_000 });
  await expect(receipt).toContainText("영수증 번호 rcpt-mock-1");
  await expect(receipt).toContainText("보내기 전에 Klorn 서버가 기록한 해시");
  expect((await mockState(page)).sent).toHaveLength(1);
});

test("undo on the sheet: back in the composer, kept as a draft, never sent", async ({ page }) => {
  await sendNew(page, "heldSend");
  await sheet(page, "곧 보내요").getByRole("button", { name: "보내기 취소" }).click();
  const composer = sheet(page, "새 메일");
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue("공유드려요.");
  // Closing the composer does not lose it either.
  await composer.getByRole("button", { name: "취소", exact: true }).click();
  await page.getByRole("button", { name: "임시저장", exact: true }).click();
  await page.getByRole("button", { name: "작성 중인 메일 이어 쓰기" }).click();
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue("공유드려요.");
  await page.waitForTimeout(7000);
  expect((await mockState(page)).sent).toEqual([]);
});

test("sheet closed, another tab: undo stays, and brings the mail back", async ({ page }) => {
  await sendNew(page, "heldSend");
  await sheet(page, "곧 보내요").getByRole("button", { name: "닫기" }).last().click();
  await page.getByRole("navigation").getByRole("link", { name: "캘린더" }).click();
  await expect(page).toHaveURL(/calendar/);
  await page.locator(".snackbar").getByRole("button", { name: "보내기 취소" }).click();
  await expect(sheet(page, "새 메일").getByLabel("내용", { exact: true })).toHaveValue(
    "공유드려요.",
  );
  await page.waitForTimeout(7000);
  expect((await mockState(page)).sent).toEqual([]);
});

test("sheet closed: says sent only once it has left", async ({ page }) => {
  await sendNew(page, "heldSend");
  await sheet(page, "곧 보내요").getByRole("button", { name: "닫기" }).last().click();
  await expect(page.locator(".snackbar")).toContainText(/\d초 뒤에 보내요/);
  await expect(page.locator(".snackbar")).toContainText("보냈어요", { timeout: 15_000 });
  expect((await mockState(page)).sent).toHaveLength(1);
});

test("left while the user was in another app: the result is still there on return", async ({
  page,
}) => {
  const show = (state: "visible" | "hidden") =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  await sendNew(page, "heldSend");
  await sheet(page, "곧 보내요").getByRole("button", { name: "닫기" }).last().click();
  await show("hidden");
  const note = page.locator(".snackbar").filter({ hasText: "보냈어요" });
  await expect(note).toBeVisible({ timeout: 15_000 });
  // Longer than a note stays up while someone is looking.
  await page.waitForTimeout(5500);
  await expect(note).toBeVisible();
  await show("visible");
  await expect(note).toBeVisible();
  await expect(note).toHaveCount(0, { timeout: 7000 });
});

test("reply and forward are held the same way", async ({ page }) => {
  await open(page, "/mail/email-att-push-1", "heldSend");
  await page.getByRole("button", { name: "고쳐 쓰기" }).click();
  await sheet(page, "답장").getByRole("button", { name: "검토", exact: true }).click();
  await sheet(page, "보내기 전에 확인")
    .getByRole("button", { name: "보내기", exact: true })
    .click();
  await sheet(page, "곧 보내요").getByRole("button", { name: "보내기 취소" }).click();
  await expect(sheet(page, "답장").getByLabel("답장 내용")).not.toHaveValue("");
  await sheet(page, "답장").getByRole("button", { name: "취소", exact: true }).click();
  await page.getByRole("button", { name: "삭제", exact: true }).click();

  await page
    .getByRole("navigation", { name: "메일 동작" })
    .getByRole("button", { name: "전달" })
    .click();
  await sheet(page, "전달").getByLabel("받는 사람", { exact: true }).fill(TO);
  await sheet(page, "전달").getByRole("button", { name: "검토", exact: true }).click();
  await sheet(page, "보내기 전에 확인")
    .getByRole("button", { name: "보내기", exact: true })
    .click();
  await expect(sheet(page, "곧 보내요")).toBeVisible();
  const receipt = sheet(page, "보냈어요");
  await expect(receipt).toContainText("영수증 번호 rcpt-mock-1", { timeout: 15_000 });
  await expect(receipt.getByRole("alert")).toHaveCount(0);
});

test("too late to undo: says so, then what happened", async ({ page }) => {
  await sendNew(page, "heldSendTooLate");
  await sheet(page, "곧 보내요").getByRole("button", { name: "보내기 취소" }).click();
  await expect(sheet(page, "곧 보내요").getByRole("alert")).toContainText("취소할 수 없어요");
  await expect(sheet(page, "보냈어요")).toBeVisible({ timeout: 10_000 });
});

test("it did not leave: says so, and the text can be opened again", async ({ page }) => {
  await sendNew(page, "heldSendFails");
  await sheet(page, "곧 보내요").getByRole("button", { name: "닫기" }).last().click();
  await expect(page.getByRole("alert")).toContainText("보내지 못했어요: 회의록", {
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "열기", exact: true }).click();
  await expect(sheet(page, "새 메일").getByLabel("내용", { exact: true })).toHaveValue(
    "공유드려요.",
  );
});

test("nobody can say whether it left: never offers a plain resend", async ({ page }) => {
  await sendNew(page, "heldSendUnknown");
  await expect(sheet(page, "보내기 전에 확인").getByRole("alert")).toBeVisible({ timeout: 15_000 });
  await expect(sheet(page, "보냈어요")).toHaveCount(0);
});

test("an edited proposal is off the list while held, and back after undo", async ({ page }) => {
  await open(page, "/assistant/approvals", "heldSend");
  const send = page.getByRole("button", { name: /^보내기: Re: 계약서 수정본/ });
  await page.getByRole("button", { name: /^수정: Re: 계약서 수정본/ }).click();
  await sheet(page, "답장").getByRole("button", { name: "검토", exact: true }).click();
  await sheet(page, "보내기 전에 확인")
    .getByRole("button", { name: "보내기", exact: true })
    .click();
  await sheet(page, "곧 보내요").getByRole("button", { name: "닫기" }).last().click();
  await expect(send).toHaveCount(0);
  await page.locator(".snackbar").getByRole("button", { name: "보내기 취소" }).click();
  await expect(sheet(page, "답장")).toBeVisible();
  await sheet(page, "답장").getByRole("button", { name: "취소", exact: true }).click();
  await expect(send).toBeVisible();
});

test("undo while another mail is being written waits for it, and loses neither", async ({
  page,
}) => {
  await sendNew(page, "heldSend");
  await sheet(page, "곧 보내요").getByRole("button", { name: "닫기" }).last().click();
  await expect(sheet(page, "곧 보내요")).toHaveCount(0);
  await page.getByRole("button", { name: "새 메일 쓰기" }).click();
  const composer = sheet(page, "새 메일");
  await composer.getByLabel("받는 사람").fill("doyun@studio.example");
  await page.locator(".snackbar").getByRole("button", { name: "보내기 취소" }).click();
  await expect(composer.getByLabel("받는 사람")).toHaveValue("doyun@studio.example");
  await composer.getByRole("button", { name: "취소", exact: true }).click();
  await page.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue("공유드려요.");
  await expect(composer.getByLabel("받는 사람")).toHaveValue(TO);
});

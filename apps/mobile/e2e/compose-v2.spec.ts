/**
 * Stage 2b-1 against the mock API: Cc / Bcc with recipient suggestions and
 * reply-all (COMPOSE_V2). Every send still goes through the confirm sheet, and
 * the receipt hash covers Cc and Bcc.
 */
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
  // The sheet focuses To on its first frame; typing before that can land in To.
  await expect(composer.getByLabel("받는 사람", { exact: true })).toBeFocused();
  return composer;
}

test("Cc / Bcc: a suggestion is picked from the list and both go out with the hash", async ({
  page,
}) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer.getByLabel("받는 사람", { exact: true }).fill("haeun@hanbit.example");
  await composer.getByRole("button", { name: "참조 / 숨은 참조 추가" }).click();
  const cc = composer.getByLabel("참조", { exact: true });
  await cc.fill("seo");
  const list = composer.getByRole("listbox", { name: "추천 주소" });
  await expect(list).toBeVisible();
  await expect(cc).toHaveAttribute("aria-expanded", "true");
  await list.getByRole("option", { name: /seoyeon@hanbit\.example/ }).click();
  await expect(cc).toHaveValue("seoyeon@hanbit.example, ");
  await expect(cc).toBeFocused();
  // Keyboard: arrow down then Enter picks the first match.
  await cc.pressSequentially("ma");
  await expect(list.getByRole("option")).toHaveCount(1);
  await cc.press("ArrowDown");
  await expect(list.getByRole("option", { selected: true })).toContainText("mark@partners.example");
  await cc.press("Enter");
  await expect(cc).toHaveValue("seoyeon@hanbit.example, mark@partners.example, ");
  await composer.getByLabel("숨은 참조", { exact: true }).fill("finance@hanbit.example");
  await composer.getByLabel("제목").fill("분기 정리");
  await composer.getByLabel("내용", { exact: true }).fill("공유드려요.");
  await composer.getByRole("button", { name: "검토", exact: true }).click();

  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await expect(confirm).toContainText("seoyeon@hanbit.example, mark@partners.example");
  await expect(confirm).toContainText("finance@hanbit.example");
  await expect(confirm).toContainText("숨은 참조는 다른 사람에게 보이지 않아요.");
  expect((await mockState(page)).sent).toEqual([]);
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "보냈어요" })).toContainText(
    /내용 지문 [0-9a-f]{12}/,
  );
  expect((await mockState(page)).sent).toEqual([
    {
      to: "haeun@hanbit.example",
      subject: "분기 정리",
      body: "공유드려요.",
      cc: ["seoyeon@hanbit.example", "mark@partners.example"],
      bcc: ["finance@hanbit.example"],
    },
  ]);
});

test("a new mail keeps one person in To; more is an inline error, not a send", async ({ page }) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer
    .getByLabel("받는 사람", { exact: true })
    .fill("haeun@hanbit.example, doyun@studio.example");
  await composer.getByLabel("제목").fill("안녕하세요");
  await composer.getByLabel("내용", { exact: true }).fill("본문");
  await expect(composer.getByRole("button", { name: "검토", exact: true })).toBeDisabled();
  await expect(composer).toContainText("받는 사람은 한 명만 넣어 주세요.");
});

test("reply-all adds everyone else on the mail to Cc and stays in the thread", async ({ page }) => {
  await phone(page, "/mail/email-att-push-1");
  await page.getByRole("button", { name: "고쳐 쓰기" }).click();
  const composer = page.getByRole("dialog", { name: "답장" });
  await composer.getByRole("button", { name: "전체 답장 (+1)" }).click();
  await expect(composer.getByLabel("참조", { exact: true })).toHaveValue(
    "kim.legal@hanbit.example",
  );
  await expect(composer.getByRole("button", { name: /전체 답장/ })).toHaveCount(0);
  await composer.getByLabel("답장 내용").fill("두 분 모두 확인 부탁드려요.");
  await composer.getByRole("button", { name: "검토", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await expect(confirm).toContainText("kim.legal@hanbit.example");
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "보냈어요" })).toBeVisible();
  expect((await mockState(page)).sent).toEqual([
    {
      to: "seoyeon@hanbitpartners.example",
      subject: "Re: 계약서 수정본 — 오늘 서명 가능할까요?",
      body: "두 분 모두 확인 부탁드려요.",
      cc: ["kim.legal@hanbit.example"],
      inReplyTo: "email-att-push-1",
    },
  ]);
});

test("with COMPOSE_V2 dark there is no Cc / Bcc and no reply-all", async ({ page }) => {
  await phone(page, "/mail/email-att-push-1", "flagsOff");
  await page.getByRole("button", { name: "고쳐 쓰기" }).click();
  const reply = page.getByRole("dialog", { name: "답장" });
  await expect(reply.getByLabel("답장 내용")).toBeVisible();
  await expect(reply.getByRole("button", { name: /전체 답장/ })).toHaveCount(0);
  await expect(reply.getByRole("button", { name: "참조 / 숨은 참조 추가" })).toHaveCount(0);
});

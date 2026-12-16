/**
 * Stage 2a against the mock API: the reader's draft chip, Mail's collapsing
 * header with the pinned account chip, and unified search.
 */
import { expect, type Page, test } from "@playwright/test";
import { openApp, settle } from "./helpers";

async function phone(page: Page, path: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, path, { insets: "47,0,34,0" });
  await settle(page);
}

test("the reader's draft chip leads to Klorn's draft", async ({ page }) => {
  await phone(page, "/mail/email-att-push-1");
  const chip = page.getByRole("button", { name: "답장 초안 준비됨" });
  await expect(chip).toBeVisible();
  await chip.click();
  const card = page.getByRole("heading", { name: "내 말투로 쓴 답장" });
  await expect(card).toBeFocused();
  await expect(card).toBeInViewport();
});

test("a reply kept on this device turns the chip into 'continue', which opens it", async ({
  page,
}) => {
  await phone(page, "/mail/email-att-push-1");
  await page.getByRole("button", { name: "고쳐 쓰기" }).click();
  const composer = page.getByRole("dialog", { name: "답장" });
  await composer.getByLabel("답장 내용").fill("서연님, 내일 오전에 보낼게요.");
  await composer.getByRole("button", { name: "취소", exact: true }).click();
  await page
    .getByRole("dialog", { name: "작성 중인 메일을 어떻게 할까요?" })
    .getByRole("button", { name: "임시저장" })
    .click();
  await expect(page.getByRole("button", { name: "답장 초안 준비됨" })).toHaveCount(0);
  await page.getByRole("button", { name: "작성 중인 답장 이어 쓰기" }).click();
  await expect(composer.getByLabel("답장 내용")).toHaveValue("서연님, 내일 오전에 보낼게요.");
});

test("scrolling folds the title and search away; the lanes and account chip stay", async ({
  page,
}) => {
  await phone(page, "/mail");
  const title = page.getByRole("heading", { name: "메일", level: 1 });
  const chip = page.getByRole("button", { name: /계정 선택/ });
  const lanes = page.getByRole("tablist", { name: "레인" });
  await expect(title).toBeVisible();
  await page.locator(".mail-scroll").evaluate((el) => el.scrollTo({ top: 400 }));
  await expect(page.locator(".mail-head")).toHaveAttribute("data-collapsed", "true");
  await expect(page.getByRole("searchbox")).toBeHidden();
  await expect(lanes).toBeInViewport();
  await expect(chip).toBeInViewport();
  await page.locator(".mail-scroll").evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(page.locator(".mail-head")).not.toHaveAttribute("data-collapsed", "true");
  await expect(page.getByRole("searchbox")).toBeVisible();
});

test("search finds mail, remembers the query, and hands off to Mail", async ({ page }) => {
  await phone(page, "/today");
  await page.getByRole("button", { name: "검색", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "검색" });
  await expect(sheet.getByText("메일·일정·파일·사람을 한 번에 찾아요.")).toBeVisible();
  await sheet.getByRole("searchbox").fill("계약서");
  const mail = sheet.getByRole("region", { name: "메일" });
  await expect(mail.getByRole("button", { name: /계약서 수정본/ }).first()).toBeVisible();
  await mail
    .getByRole("button", { name: /계약서 수정본/ })
    .first()
    .click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/mail\/email-/);

  // The query is remembered and offered next time.
  await page.getByRole("button", { name: "검색", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "계약서", exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "계약서", exact: true }).click();
  await expect(sheet.getByRole("searchbox")).toHaveValue("계약서");
  await sheet.getByRole("button", { name: "메일에서 모두 보기" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("searchbox")).toHaveValue("계약서");
});

test("search over the calendar finds an event and opens it", async ({ page }) => {
  await phone(page, "/today");
  await page.getByRole("button", { name: "검색", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "검색" });
  await sheet.getByRole("searchbox").fill("투자사");
  const events = sheet.getByRole("region", { name: "일정" });
  await expect(events.getByRole("button").first()).toBeVisible();
  await events.getByRole("button").first().click();
  await expect(page).toHaveURL(/\/calendar\/evt-investor/);
});

/**
 * Stage 2b-1 against the mock API: Cc / Bcc with recipient suggestions and
 * reply-all (COMPOSE_V2). Every send still goes through the confirm sheet, and
 * the receipt hash covers Cc and Bcc.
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

test("forward: To and a note, the mail it carries, then a receipt of what was confirmed", async ({
  page,
}) => {
  await phone(page, "/mail/email-att-push-1");
  await page
    .getByRole("navigation", { name: "메일 동작" })
    .getByRole("button", { name: "전달" })
    .click();
  const composer = page.getByRole("dialog", { name: "전달" });
  const to = composer.getByLabel("받는 사람", { exact: true });
  await expect(to).toBeFocused();
  await expect(composer.getByLabel("제목")).toHaveValue(
    "Fwd: 계약서 수정본 — 오늘 서명 가능할까요?",
  );
  await expect(composer.getByLabel("제목")).toHaveAttribute("readonly", "");
  // The original's attachment goes along by default; it can be left out.
  await expect(
    composer.getByRole("checkbox", { name: /계약서_v3_한빛파트너스\.pdf/ }),
  ).toBeChecked();
  await expect(composer).not.toContainText("함께 가지 않아요");
  // Exactly the text that leaves, before anything is confirmed.
  await expect(composer).toContainText("3조와 7조 수정 반영했습니다");
  // One person in To, as for a new mail.
  await to.fill("haeun@hanbit.example, doyun@studio.example");
  await expect(composer.getByRole("button", { name: "검토", exact: true })).toBeDisabled();
  await to.fill("haeun@hanbit.example");
  // The note is optional.
  await expect(composer.getByRole("button", { name: "검토", exact: true })).toBeEnabled();
  await composer.getByLabel("메모").fill("확인 부탁드려요.");
  await composer.getByRole("button", { name: "검토", exact: true }).click();

  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await expect(confirm).toContainText("haeun@hanbit.example");
  await expect(confirm).toContainText("확인 부탁드려요.");
  await expect(confirm).toContainText("전달할 메일");
  await expect(confirm).toContainText("3조와 7조 수정 반영했습니다");
  await expect(confirm).toContainText("seoyeon@hanbitpartners.example");
  await expect(confirm).toContainText("계약서_v3_한빛파트너스.pdf");
  await expect(confirm).not.toContainText("함께 가지 않아요");
  expect((await mockState(page)).sent).toEqual([]);
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  const receipt = page.getByRole("dialog", { name: "보냈어요" });
  // The server's own receipt: it covers the text and the files too, so this device
  // has no hash of its own to hold against it.
  await expect(receipt).toContainText("보내기 전에 Klorn 서버가 기록한 해시");
  await expect(receipt).toContainText("영수증 번호 rcpt-mock-1");
  await expect(receipt.getByRole("alert")).toHaveCount(0);
  // The hash the device sent is the server's forwardExternalPayloadHash of
  // exactly this: the mail, To, the note and the attachment carried.
  const expected = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        v: "v1",
        action: "forward_external",
        gmailId: "g-email-att-push-1",
        to: "haeun@hanbit.example",
        note: "확인 부탁드려요.",
        attachmentIds: ["att-contract-v3"],
      }),
    )
    .digest("hex");
  expect((await mockState(page)).sent).toEqual([
    {
      to: "haeun@hanbit.example",
      subject: "Fwd: 계약서 수정본 — 오늘 서명 가능할까요?",
      body: "확인 부탁드려요.",
      requestId: expect.stringMatching(/^[0-9a-f]{32}$/),
      forwardOf: "email-att-push-1",
      forwardIds: ["att-contract-v3"],
      confirmedHash: expected,
      confirmedTextHash: "text-email-att-push-1",
    },
  ]);
});

test("Edit from the forward's confirm sheet comes back to the forward, nothing lost", async ({
  page,
}) => {
  await phone(page, "/mail/email-att-push-1");
  await page
    .getByRole("navigation", { name: "메일 동작" })
    .getByRole("button", { name: "전달" })
    .click();
  const composer = page.getByRole("dialog", { name: "전달" });
  await expect(composer.getByLabel("받는 사람", { exact: true })).toBeFocused();
  await composer.getByLabel("받는 사람", { exact: true }).fill("haeun@hanbit.example");
  await composer.getByLabel("메모").fill("참고하세요.");
  // Leaving the attachment out says so, here and on the confirm sheet.
  await composer.getByRole("checkbox", { name: /계약서_v3_한빛파트너스\.pdf/ }).uncheck();
  await expect(composer).toContainText("첨부 1개는 함께 가지 않아요");
  await composer.getByRole("button", { name: "검토", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await expect(confirm).toContainText("첨부 1개는 함께 가지 않아요");
  await expect(confirm).not.toContainText("계약서_v3_한빛파트너스.pdf");
  await confirm.getByRole("button", { name: "고치기" }).click();
  await expect(composer.getByLabel("받는 사람", { exact: true })).toHaveValue(
    "haeun@hanbit.example",
  );
  await expect(composer.getByLabel("메모")).toHaveValue("참고하세요.");
  await expect(
    composer.getByRole("checkbox", { name: /계약서_v3_한빛파트너스\.pdf/ }),
  ).not.toBeChecked();
  await expect(composer).toContainText("첨부 1개는 함께 가지 않아요");
});

test("forward: sending again after a lost answer is one mail, and a later forward is a new one", async ({
  page,
}) => {
  await phone(page, "/mail/email-att-push-1", "forwardLost");
  const composer = page.getByRole("dialog", { name: "전달" });
  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  const forward = async () => {
    await page
      .getByRole("navigation", { name: "메일 동작" })
      .getByRole("button", { name: "전달" })
      .click();
    await composer.getByLabel("받는 사람", { exact: true }).fill("haeun@hanbit.example");
    await composer.getByRole("button", { name: "검토", exact: true }).click();
    await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  };
  await forward();
  await expect(confirm.getByRole("alert")).toContainText("보낸편지함");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  if (await composer.isVisible()) await page.keyboard.press("Escape");
  await forward();
  const receipt = page.getByRole("dialog", { name: "보냈어요" });
  await expect(receipt).toBeVisible();
  expect((await mockState(page)).sent).toHaveLength(1);
  // Answered now: the same words once more are the user's own second mail.
  await receipt.getByRole("button", { name: "확인", exact: true }).click();
  await forward();
  await expect(confirm.getByRole("alert")).toContainText("보낸편지함");
  expect((await mockState(page)).sent).toHaveLength(2);
});

test("with COMPOSE_V2 dark there is no Forward", async ({ page }) => {
  await phone(page, "/mail/email-att-push-1", "flagsOff");
  const bar = page.getByRole("navigation", { name: "메일 동작" });
  await expect(bar.getByRole("button", { name: "답장" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "전달" })).toHaveCount(0);
});

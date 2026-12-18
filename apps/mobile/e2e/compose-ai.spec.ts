/**
 * Stage 2b-4 against the mock API: an AI draft for a new mail (COMPOSE_V2,
 * POST /api/email/compose-draft). The draft only fills the composer: nothing
 * is sent until the user reviews and confirms, and Undo puts back what the
 * draft replaced.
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
  await expect(composer.getByLabel("받는 사람", { exact: true })).toBeFocused();
  return composer;
}

test("write with AI fills subject and body, sends nothing, and Undo restores", async ({ page }) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer.getByLabel("받는 사람", { exact: true }).fill("haeun@hanbit.example");
  await composer.getByRole("button", { name: "AI로 쓰기" }).click();
  const ask = composer.getByLabel("무엇을 쓸까요?");
  await expect(ask).toBeFocused();
  await expect(composer.getByRole("button", { name: "초안 쓰기" })).toBeDisabled();
  await ask.fill("다음 주 화요일 미팅 가능한지 묻기");
  await composer.getByRole("button", { name: "초안 쓰기" }).click();

  await expect(composer.getByLabel("제목")).toHaveValue("Meeting next week");
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    "Hi,\n\n다음 주 화요일 미팅 가능한지 묻기\n\nThanks,",
  );
  await expect(composer).toContainText("AI가 쓴 초안이에요. 보내기 전에 내용을 꼭 확인하세요.");
  const state = await mockState(page);
  expect(state.aiDrafts).toEqual([
    { intent: "다음 주 화요일 미팅 가능한지 묻기", to: "haeun@hanbit.example" },
  ]);
  expect(state.sent).toEqual([]);

  // A rewrite sends what is in the body now.
  await composer.getByRole("button", { name: "더 짧게" }).click();
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    /rewritten: Rewrite the email shorter/,
  );
  expect((await mockState(page)).aiDrafts[1]).toMatchObject({
    intent: "Rewrite the email shorter: two sentences at most.",
    subject: "Meeting next week",
    body: "Hi,\n\n다음 주 화요일 미팅 가능한지 묻기\n\nThanks,",
  });

  // Undo goes back one step: the first draft.
  await composer.getByRole("button", { name: "되돌리기" }).click();
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(
    "Hi,\n\n다음 주 화요일 미팅 가능한지 묻기\n\nThanks,",
  );
  await expect(composer.getByRole("button", { name: "되돌리기" })).toHaveCount(0);

  // The draft goes through the usual review: nothing leaves before Send.
  await composer.getByRole("button", { name: "검토", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "보내기 전에 확인" });
  await expect(confirm).toContainText("Meeting next week");
  expect((await mockState(page)).sent).toEqual([]);
  await confirm.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "보냈어요" })).toBeVisible();
  expect((await mockState(page)).sent).toMatchObject([
    { to: "haeun@hanbit.example", subject: "Meeting next week" },
  ]);
});

test("a subject the user typed is kept", async ({ page }) => {
  await phone(page, "/mail");
  const composer = await newMail(page);
  await composer.getByLabel("제목").fill("분기 보고");
  await composer.getByRole("button", { name: "AI로 쓰기" }).click();
  await composer.getByLabel("무엇을 쓸까요?").fill("보고서 공유");
  await composer.getByRole("button", { name: "초안 쓰기" }).click();
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue(/보고서 공유/);
  await expect(composer.getByLabel("제목")).toHaveValue("분기 보고");
});

test("a drafting failure keeps what was written and says so", async ({ page }) => {
  await phone(page, "/mail", "draftUnavailable");
  const composer = await newMail(page);
  await composer.getByLabel("내용", { exact: true }).fill("직접 쓴 문장");
  await composer.getByRole("button", { name: "AI로 쓰기" }).click();
  await composer.getByLabel("무엇을 쓸까요?").fill("정중하게");
  await composer.getByRole("button", { name: "초안 쓰기" }).click();
  await expect(composer.getByRole("alert")).toContainText("지금은 초안을 만들 수 없어요");
  await expect(composer.getByLabel("내용", { exact: true })).toHaveValue("직접 쓴 문장");
  // The request stays open so it can be retried.
  await expect(composer.getByLabel("무엇을 쓸까요?")).toHaveValue("정중하게");
});

test("hidden on a reply", async ({ page }) => {
  await phone(page, "/mail/email-att-push-1");
  await page.getByRole("button", { name: "고쳐 쓰기" }).click();
  const reply = page.getByRole("dialog", { name: "답장" });
  await expect(reply.getByRole("button", { name: "더 짧게" })).toBeVisible();
  await expect(reply.getByRole("button", { name: "AI로 쓰기" })).toHaveCount(0);
});

// Its own test, so its own browser context: reopening in the same tab would
// restore the persisted query cache — the default scenario's /me, with
// COMPOSE_V2 on — whenever the persister had written it before the reload.
test("hidden when compose v2 is off", async ({ page }) => {
  await phone(page, "/mail", "flagsOff");
  const composer = await newMail(page);
  await expect(composer.getByLabel("내용", { exact: true })).toBeVisible();
  await expect(composer.getByRole("button", { name: "AI로 쓰기" })).toHaveCount(0);
});

test("320pt: the request panel fits without horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openApp(page, "/mail", { insets: "20,0,0,0" });
  await settle(page);
  const composer = await newMail(page);
  await composer.getByRole("button", { name: "AI로 쓰기" }).click();
  const write = composer.getByRole("button", { name: "초안 쓰기" });
  const box = await write.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(box ? box.x + box.width : 999).toBeLessThanOrEqual(320);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

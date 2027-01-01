import { expect, type Page, test } from "@playwright/test";
import en from "../src/lib/locales/en";
import { lowestContrast } from "./support/contrast";

/**
 * A reply to a support desk on Assistant › Approvals (SUPPORT_REPLY): what to look at stands above
 * the text, the owner edits it, and what goes out is the version on the card. The API is mocked
 * and keeps the text, so an edit shows only because it was saved.
 *
 * Run: pnpm exec playwright test e2e/support-reply.spec.ts
 */

const POINT = "The same amount has come in. Please see whether it is this refund.";
const BODY = "Hello,\n\nCould you tell me on which date I should expect the refund?\n\nAda Quill";

async function open(page: Page, supportReply?: { points: string[] }) {
  const state = {
    body: BODY,
    version: 1,
    patches: [] as unknown[],
    approvals: [] as unknown[],
    refusal: null as string | null,
  };
  await page.addInitScript(() => localStorage.setItem("klorn-token", "e2e-test-token"));
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: {} }));
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "u1",
          email: "operator@example.com",
          name: "Ada Quill",
          plan: "PRO",
          role: "USER",
          timezone: "Asia/Seoul",
          googleConnected: true,
          googleNeedsReconnect: false,
          hasAnyMailSource: true,
          unifiedHome: true,
        },
      },
    }),
  );
  await page.route("**/api/chat/pending-actions**", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const patch = request.postDataJSON() as { body?: string };
      state.patches.push(patch);
      state.body = patch.body ?? state.body;
      state.version += 1;
      return route.fulfill({ json: { id: "a1" } });
    }
    if (request.url().endsWith("/approve")) {
      state.approvals.push(request.postDataJSON());
      return state.refusal
        ? route.fulfill({ status: 409, json: { error: "x", code: state.refusal } })
        : route.fulfill({ json: { success: true } });
    }
    return route.fulfill({
      json: {
        actions: [
          {
            id: "a1",
            conversationId: "c1",
            conversationTitle: null,
            status: "PENDING",
            toolName: "send_email",
            toolArgs: {
              to: "help@tarn.example",
              subject: "Re: Refund",
              body: state.body,
              in_reply_to_email_id: "e-9",
            },
            targetLabel: null,
            reasoning: `A reply to Tarn Audio Support is written. ${POINT}`,
            result: null,
            createdAt: new Date().toISOString(),
            draftVersion: `v${state.version}`,
            ...(supportReply ? { supportReply } : {}),
          },
        ],
      },
    });
  });
  await page.goto("/assistant/approvals");
  return state;
}

// A phone: the buttons are 44 px tall for a finger.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("the points stand above the text, and an edit is exactly what is sent", async ({ page }) => {
  const state = await open(page, { points: [POINT] });
  const note = page.getByRole("region", { name: en["supportReply.lookFirst"] });
  await expect(note).toContainText(POINT);
  await expect(page.getByText(POINT)).toHaveCount(1);
  const text = page.getByText("Could you tell me on which date");
  const [noteBox, textBox] = [await note.boundingBox(), await text.boundingBox()];
  expect((noteBox?.y ?? 0) + (noteBox?.height ?? 0)).toBeLessThanOrEqual(textBox?.y ?? 0);
  expect((await lowestContrast(note)).ratio).toBeGreaterThanOrEqual(4.5);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-card.png` });

  const send = page.getByRole("button", {
    name: en["assistantHub.approvals.approveSend"],
    exact: true,
  });
  const edit = page.getByRole("button", { name: en["supportReply.edit"], exact: true });
  const dismiss = page.getByRole("button", { name: en["supportReply.dismiss"] });
  for (const button of [send, edit, dismiss]) {
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }

  await edit.click();
  const field = page.getByLabel(en["chat.action.send.body"]);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(BODY);
  // The address is no field, and nothing is sent beside an open edit.
  await expect(page.getByRole("textbox")).toHaveCount(2);
  await expect(send).toBeHidden();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-edit.png` });
  await field.fill("They called. It is settled, thank you.");
  await page.getByRole("button", { name: en["supportReply.save"], exact: true }).click();

  await expect(page.getByText("They called. It is settled")).toBeVisible();
  await expect(edit).toBeFocused();
  expect(state.patches).toEqual([{ body: "They called. It is settled, thank you." }]);
  await send.click();
  await expect.poll(() => state.approvals).toEqual([{ draftVersion: "v2" }]);
});

test("a reply that is out of date says so and is not sent", async ({ page }) => {
  const state = await open(page, { points: [] });
  state.refusal = "REPLY_OUTDATED";
  await page
    .getByRole("button", { name: en["assistantHub.approvals.approveSend"], exact: true })
    .click();
  await expect(page.getByText(en["supportReply.outdated"])).toBeVisible();
  await expect(page.getByRole("link", { name: en["supportReply.lookAgain"] })).toHaveAttribute(
    "href",
    /^\/email\/e-9/,
  );
});

test("a reply whose feature was switched off says so and is not sent", async ({ page }) => {
  const state = await open(page, { points: [] });
  state.refusal = "SUPPORT_REPLIES_OFF";
  await page
    .getByRole("button", { name: en["assistantHub.approvals.approveSend"], exact: true })
    .click();
  await expect(page.getByText(en["supportReply.switchedOff"])).toBeVisible();
});

test("any other prepared mail keeps its card", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Could you tell me on which date")).toBeVisible();
  await expect(
    page.getByRole("button", { name: en["supportReply.edit"], exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: en["supportReply.dismiss"] })).toBeVisible();
});

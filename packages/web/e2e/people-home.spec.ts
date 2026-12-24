import { expect, type Page, test } from "@playwright/test";

/**
 * The People home (PEOPLE_HOME; founder design v10): who waits on the strip,
 * their mail and its answers on the sheet. The rule under test is the send:
 * picking an answer sends nothing, Send sends exactly what is on screen, and the
 * next person opens. Signed in with every API call mocked.
 */

const USER = {
  id: "user-1",
  email: "first-user@example.com",
  name: "First User",
  plan: "PRO",
  role: "USER",
  entitled: true,
  googleConnected: true,
  hasAnyMailSource: true,
  unifiedHome: true,
  mailV2: true,
  shellV3: true,
};

const mail = (id: string, from: string, title: string) => ({
  id: `pushMail:${id}`,
  kind: "pushMail",
  sourceId: id,
  title,
  why: "Asked you a question",
  from,
  tier: "PUSH",
  inboxAccountId: null,
  inboxLabel: null,
  primaryAction: "reply",
  href: `/email/${id}`,
  at: new Date(Date.now() - 60_000).toISOString(),
  overdue: false,
});

async function open(page: Page, user: Record<string, unknown> = { ...USER, peopleHome: true }) {
  const sent: unknown[] = [];
  await page.addInitScript(() => {
    localStorage.setItem("klorn-token", "test-token");
    localStorage.setItem("klorn-profile", JSON.stringify({ language: "en" }));
  });
  await page.route(/\/api\//, async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const id = /^\/api\/email\/(e\d)(?:\/|$)/.exec(url.pathname)?.[1];
    if (url.pathname === "/api/auth/me") return json({ user });
    if (url.pathname === "/api/today/needs-you") {
      const items = [
        mail("e1", "Dana Park <dana@example.com>", "Contract"),
        mail("e2", "Sam Ellis <sam@example.com>", "Lunch"),
      ];
      return json({ items, needsYouCount: 2, incomplete: [], generatedAt: "" });
    }
    if (url.pathname === "/api/email/send") {
      sent.push(route.request().postDataJSON());
      return json({ success: true, messageId: "m-1" });
    }
    if (id && url.pathname.endsWith("/caution")) return json({ emailId: id, caution: null });
    if (id && url.pathname.endsWith("/answer-choices")) {
      return json({
        emailId: id,
        to: id === "e1" ? "dana@example.com" : "sam@example.com",
        subject: "Re: Contract",
        question: id === "e1" ? "Move payment to 45 days?" : "Lunch on Friday?",
        change: null,
        highlights: ["45 days"],
        choices: [
          { label: "Yes", reply: "Yes, that works." },
          { label: "No", reply: "I would rather keep 30 days." },
        ],
        cached: false,
      });
    }
    if (id) {
      return json({
        id,
        gmailId: `g-${id}`,
        threadId: null,
        linkedInboxAccountId: null,
        from: "Dana Park <dana@example.com>",
        senderEmail: "dana@example.com",
        to: USER.email,
        subject: "Contract",
        body: "Can we move payment to 45 days?",
        snippet: null,
        date: new Date().toISOString(),
        attachments: [],
      });
    }
    return json({ error: "not mocked" }, 404);
  });
  await page.goto("/today");
  return sent;
}

test("picking an answer sends nothing; Send sends what is on screen and opens the next person", async ({
  page,
}) => {
  const sent = await open(page);
  await expect(page.getByTestId("people-face")).toHaveCount(2);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Move payment to 45 days?");
  await expect(page.locator("mark")).toHaveText("45 days");

  await page.getByRole("button", { name: "No I would rather" }).click();
  await expect(page.getByTestId("people-send-card")).toContainText("I would rather keep 30 days.");
  expect(sent).toHaveLength(0);

  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Your message").fill("30 days, please.");
  // Looking at someone else and coming back keeps the words.
  await page.getByTestId("people-face").nth(1).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lunch on Friday?");
  await page.getByTestId("people-face").first().click();
  await expect(page.getByLabel("Your message")).toHaveValue("30 days, please.");
  expect(sent).toHaveLength(0);
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lunch on Friday?");
  await expect(page.getByTestId("people-face")).toHaveCount(1);
  expect(sent).toEqual([
    {
      to: "dana@example.com",
      subject: "Re: Contract",
      body: "30 days, please.",
      linkedInboxAccountId: "primary",
      inReplyToEmailId: "e1",
    },
  ]);
});

test("fits a phone without sideways scrolling, tab bar included", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await open(page);
  await expect(page.getByTestId("people-face").first()).toBeVisible();
  await expect(page.getByTestId("bottom-tabs")).toBeVisible();
  const overflow = await page
    .locator("#main")
    .evaluate((main) => main.scrollWidth - main.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("without the flag the current Home stays", async ({ page }) => {
  await open(page, USER);
  await expect(page.getByTestId("search-or-ask").first()).toBeVisible();
  await expect(page.locator("[data-people-home]")).toHaveCount(0);
});

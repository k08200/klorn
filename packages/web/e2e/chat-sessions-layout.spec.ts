import type { Page } from "@playwright/test";
import {
  type ApiCall,
  expect,
  FLAGS_OFF,
  type Handler,
  MINUTE,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The hub chat page (/assistant/chat), every API call mocked — calendar & chat
 * accuracy plan, S5:
 *
 * - R15: the page itself never scrolls and the composer stays on screen, in
 *   the browser and under the Windows app's 48px custom title bar (whose
 *   bridge shortens `.h-dvh` — the chat used to be `md:h-dvh`, 48px taller
 *   than <main>), at 2000×990, 1280×800, 800×700 (hub tabs over the chat)
 *   and 390×844.
 * - R14: earlier chats are listed beside the thread when there is room and in
 *   a "Chats" sheet when there is not; picking one opens it, Rename / Pin /
 *   Delete show only while CHAT_PANEL_V2 answers them, and deleting the chat
 *   on screen leaves it for an empty new chat.
 *
 * CI runs it in the Web E2E workflow.
 */

const NOW = Date.now();
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * MINUTE).toISOString();

const CONVERSATIONS = Array.from({ length: 12 }, (_, i) => ({
  id: `c-${i + 1}`,
  title: `Chat number ${i + 1}`,
  updatedAt: iso(i * 90),
  pinned: false,
}));

function messagesOf(id: string) {
  const n = id.slice(2);
  return Array.from({ length: 6 }, (_, i) => [
    {
      id: `${id}-u${i}`,
      role: "USER",
      content: `Question ${i + 1} in chat ${n}`,
      metadata: null,
      createdAt: iso(60 - i),
    },
    {
      id: `${id}-a${i}`,
      role: "ASSISTANT",
      content: `Answer ${i + 1} for chat ${n}. `.repeat(10),
      metadata: null,
      createdAt: iso(59 - i),
    },
  ]).flat();
}

function chatApi(options: { panelV2: boolean }) {
  const deleted = new Set<string>();
  const handler: Handler = (call: ApiCall) => {
    if (call.path === "/api/chat/features") {
      return { body: { panelV2: options.panelV2, draftEdit: false } };
    }
    if (call.path === "/api/chat/conversations" && call.method === "GET") {
      const conversations = CONVERSATIONS.filter((c) => !deleted.has(c.id));
      return { body: { conversations, nextCursor: null } };
    }
    const one = /^\/api\/chat\/conversations\/(c-\d+)$/.exec(call.path);
    if (one && call.method === "DELETE") {
      if (!options.panelV2) return { status: 404, body: { error: "Not found" } };
      deleted.add(one[1] as string);
      return { body: { ok: true } };
    }
    const messages = /^\/api\/chat\/conversations\/(c-\d+)\/messages$/.exec(call.path);
    if (messages && call.method === "GET") {
      return { body: { messages: messagesOf(messages[1] as string) } };
    }
    return undefined;
  };
  return handler;
}

/** The Windows app's custom title bar CSS (apps/desktop-win bridge.js), as injected there. */
async function windowsTitleBar(page: Page) {
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-win-chrome", "custom");
    const root = ":root[data-win-chrome=custom]";
    const style = document.createElement("style");
    style.textContent = [
      `${root}{--klorn-titlebar-h:48px}`,
      `${root} body{margin-top:var(--klorn-titlebar-h)!important}`,
      `${root} .h-dvh,${root} .h-screen{height:calc(100dvh - var(--klorn-titlebar-h))!important}`,
      `${root} .min-h-dvh,${root} .min-h-screen{min-height:calc(100dvh - var(--klorn-titlebar-h))!important}`,
    ].join("\n");
    document.head.appendChild(style);
  });
}

async function openChat(page: Page, panelV2 = false) {
  const api = await signIn(page, { flags: FLAGS_OFF, handler: chatApi({ panelV2 }) });
  await page.goto("/assistant/chat");
  await expect(page.getByRole("textbox", { name: "Ask the assistant" })).toBeVisible();
  await expect(page.getByText("Question 6 in chat 1")).toBeVisible();
  return api;
}

/** How far <main> (the one page scroller) and the document can scroll. */
function pageOverflow(page: Page) {
  return page.evaluate(() => {
    const main = document.getElementById("main");
    return {
      main: main ? main.scrollHeight - main.clientHeight : -1,
      document: document.scrollingElement
        ? document.scrollingElement.scrollHeight - window.innerHeight
        : 0,
    };
  });
}

async function expectFilled(page: Page) {
  // The fill is measured after layout: poll until it settles.
  await expect.poll(() => pageOverflow(page)).toEqual({ main: 0, document: 0 });
  const box = await page.getByRole("button", { name: "Send", exact: true }).boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && box.y + box.height <= viewport.height).toBe(true);
}

test.use({ timezoneId: "America/Los_Angeles" });
test.describe.configure({ timeout: 90_000 });

for (const [width, height] of [
  [2000, 990],
  [1280, 800],
  [800, 700],
  [390, 844],
] as const) {
  const phone = width < 600;
  test.describe(`hub chat ${width}×${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: phone, isMobile: phone });

    test("the page does not scroll and the composer stays on screen", async ({ page }) => {
      await openChat(page);
      await expectFilled(page);
    });

    test("under the Windows custom title bar too", async ({ page }) => {
      await openChat(page);
      await windowsTitleBar(page);
      await expectFilled(page);
    });
  });
}

// TIME_ZONE_TRAVEL_PROMPT: the card renders in <main> above the chat after the
// first frame (it reads storage once mounted) and goes away on Keep, so the
// chat's height must follow it both ways (useFillMain observes <main>'s children).
for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test.describe(`hub chat with the time-zone card ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test("the page does not scroll with the card shown, nor leaves a gap once it is kept", async ({
      page,
    }) => {
      const chat = chatApi({ panelV2: false });
      await signIn(page, {
        flags: FLAGS_OFF,
        handler: (call) => {
          if (call.path === "/api/auth/me") {
            return {
              body: {
                user: {
                  ...signedInUser(FLAGS_OFF),
                  timeZoneTravelPrompt: true,
                  timezoneMode: "MANUAL",
                  timezone: "Asia/Seoul",
                },
              },
            };
          }
          return chat(call);
        },
      });
      await page.goto("/assistant/chat");
      await expect(page.getByText("Question 6 in chat 1")).toBeVisible();
      const card = page.getByTestId("time-zone-prompt");
      await expect(card).toBeVisible();
      await expectFilled(page);
      const sectionBottom = () =>
        page.evaluate(() => {
          const main = document.getElementById("main");
          const send = Array.from(document.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Send",
          );
          if (!main || !send) return -1;
          return Math.round(
            main.getBoundingClientRect().bottom - send.getBoundingClientRect().bottom,
          );
        });
      const withCard = await sectionBottom();

      await card.getByRole("button", { name: /^Keep/ }).click();
      await expect(card).toHaveCount(0);
      await expectFilled(page);
      // The composer stays at the same distance from <main>'s bottom: no gap opened.
      await expect.poll(sectionBottom).toBe(withCard);
    });
  });
}

test.describe("Chats beside the thread (1280×800)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("picking an earlier chat opens it", async ({ page }) => {
    await openChat(page);
    const list = page.getByRole("complementary", { name: "Chats" });
    await expect(list).toBeVisible();
    // Beside the list, its own New chat is the only one, and no Chats button.
    await expect(page.getByRole("button", { name: "New chat" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Chats", exact: true })).toBeHidden();
    await expect(list.getByRole("button", { name: /Chat number 1\b/ })).toHaveAttribute(
      "aria-current",
      "true",
    );

    await list.getByRole("button", { name: /Chat number 3\b/ }).click();
    await expect(page.getByText("Question 6 in chat 3")).toBeVisible();
    await expect(page.getByText("Question 6 in chat 1")).toHaveCount(0);
    await expect(list.getByRole("button", { name: /Chat number 3\b/ })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expectFilled(page);
  });

  test("without CHAT_PANEL_V2 the rows have no Rename / Pin / Delete", async ({ page }) => {
    await openChat(page, false);
    const list = page.getByRole("complementary", { name: "Chats" });
    await expect(list.getByRole("button", { name: /Chat number 1\b/ })).toBeVisible();
    await expect(list.getByRole("button", { name: /^Actions for/ })).toHaveCount(0);
  });

  test("deleting the chat on screen leaves it for a new chat", async ({ page }) => {
    const api = await openChat(page, true);
    const list = page.getByRole("complementary", { name: "Chats" });
    await list.getByRole("button", { name: "Actions for Chat number 1", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => api.writes("/api/chat/conversations/c-1").length).toBe(1);
    await expect(page.getByText("Question 6 in chat 1")).toHaveCount(0);
    await expect(list.getByRole("button", { name: /Chat number 1\b/ })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Ask the assistant" })).toBeVisible();
  });
});

test.describe("Chats sheet (390×844)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the Chats button opens the list; a pick opens that chat and closes it", async ({
    page,
  }) => {
    await openChat(page);
    await expect(page.getByRole("complementary", { name: "Chats" })).toBeHidden();
    const open = page.getByRole("button", { name: "Chats", exact: true });
    const target = await open.boundingBox();
    expect(target && target.height >= 44 && target.width >= 44).toBe(true);

    await open.click();
    const sheet = page.getByRole("dialog", { name: "Chats" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: /Chat number 2\b/ }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText("Question 6 in chat 2")).toBeVisible();
    await expect(open).toBeFocused();
    await expectFilled(page);
  });
});

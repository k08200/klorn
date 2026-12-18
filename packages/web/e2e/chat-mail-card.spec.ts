import type { Page } from "@playwright/test";
import {
  type ApiCall,
  DESKTOP,
  expect,
  expectTargets,
  FLAGS_OFF,
  FLAGS_ON,
  type Flags,
  HASH,
  type Handler,
  horizontalOverflow,
  MINUTE,
  PHONE,
  shot,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The chat clean-up card (docs/design/mail-cleanup-actions.md PR6, decision 6),
 * every API call mocked: the chat page and the assistant dock render the
 * `mailActionDraft` the turn stored, Confirm / Cancel post to
 * /api/chat/mail-plans/:id/confirm|cancel once (a double click sends one), a
 * refusal a retry can't fix hides the buttons, and a sample subject is text,
 * never a link. Every turn declares the card it renders (`cards`), flags on or
 * off; an answer without a card renders none.
 *
 * Runs locally with Chromium; CI runs it only once the web e2e workflow exists.
 */

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const BATCH_ID = "22222222-2222-4222-8222-222222222222";
const NOW = Date.now();
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * MINUTE).toISOString();

const TRASH_CARD = {
  type: "plan",
  planId: PLAN_ID,
  idsHash: HASH,
  expiresAt: iso(15),
  kind: "trash",
  count: 42,
  accounts: ["first-user@example.com"],
  topSenders: [{ address: "news@shop.example", count: 40 }],
  sample: [
    {
      id: "e-9",
      from: "Weekly Digest <news@shop.example>",
      subject: "Verify at https://evil.example/login now",
      receivedAt: iso(-40 * 24 * 60),
    },
  ],
  undoable: true,
};

const BLOCK_CARD = {
  ...TRASH_CARD,
  kind: "block",
  count: 3,
  block: {
    scope: "SENDER",
    value: "news@shop.example",
    mode: "SPAM",
    applyToExisting: true,
    truncated: false,
  },
};

const UNDO_CARD = {
  type: "undo",
  batchId: BATCH_ID,
  action: "trash",
  count: 42,
  createdAt: iso(-2),
  undoExpiresAt: iso(30 * 24 * 60),
};

interface ChatMock {
  handler: Handler;
  turns: ApiCall[];
}

/**
 * One conversation. Before the first turn it holds `stored` (a card from an
 * earlier turn, if any); a turn answers `reply` and stores it.
 */
function chat(options: {
  stored?: unknown;
  reply?: unknown;
  confirm?: (call: ApiCall) => unknown;
}) {
  const turns: ApiCall[] = [];
  const message = (id: string, role: string, content: string, card?: unknown) => ({
    id,
    role,
    content,
    metadata: card ? { mailActionDraft: card } : null,
    createdAt: iso(-1),
  });
  const handler: Handler = (call) => {
    if (call.path === "/api/chat/conversations" && call.method === "GET") {
      return { body: { conversations: [{ id: "c-1", title: "Clean up", updatedAt: iso(-1) }] } };
    }
    if (call.path === "/api/chat/conversations/c-1/messages" && call.method === "GET") {
      const earlier = options.stored
        ? [message("m-0", "ASSISTANT", "Here is what I found.", options.stored)]
        : [];
      const latest = turns.length
        ? [
            message("m-1", "USER", "clean up the newsletters"),
            message("m-2", "ASSISTANT", "Review this clean-up.", options.reply),
          ]
        : [];
      return { body: { messages: [...earlier, ...latest] } };
    }
    if (call.path === "/api/chat/conversations/c-1/messages" && call.method === "POST") {
      turns.push(call);
      const card = options.reply ? { mailActionDraft: options.reply } : {};
      return { body: { reply: "Review this clean-up.", eventDraft: null, ...card } };
    }
    if (call.path === `/api/chat/mail-plans/${PLAN_ID}/confirm`) {
      const answer = options.confirm?.(call);
      if (answer) return answer as ReturnType<Handler>;
      const data = { kind: "trash", result: { status: "DONE", succeeded: 42, failed: [] } };
      return { body: { success: true, data } };
    }
    if (call.path === `/api/chat/mail-plans/${PLAN_ID}/cancel`) {
      return { body: { success: true, data: { planId: PLAN_ID } } };
    }
    if (call.path === `/api/email/actions/${BATCH_ID}/undo`) {
      const data = { batchId: BATCH_ID, restored: 42, failed: [], late: 0 };
      return { body: { success: true, data } };
    }
    return undefined;
  };
  return { handler, turns } satisfies ChatMock;
}

async function openChat(page: Page, flags: Flags, mock: ChatMock) {
  const api = await signIn(page, { flags, handler: mock.handler });
  await page.goto("/assistant/chat");
  await expect(page.getByRole("textbox", { name: "Ask the assistant" })).toBeVisible();
  return api;
}

async function sendTurn(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Ask the assistant" });
  await box.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** On how many lines `needle` (inside one text node under `root`) is painted. */
function linesOf(root: ReturnType<Page["locator"]>, needle: string): Promise<number> {
  return root.evaluate((element, needle) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(needle) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    }
    return 0;
  }, needle);
}

/** The card frame (badge "Clean-up"). */
function card(page: Page) {
  return page
    .locator("div")
    .filter({ has: page.getByText("Clean-up", { exact: true }) })
    .last();
}

test.use({ timezoneId: "Asia/Seoul" });
test.describe.configure({ timeout: 90_000 });

for (const [name, viewport] of [
  ["phone 390×844", PHONE],
  ["desktop 1440×900", DESKTOP],
] as const) {
  test.describe(`chat page, ${name}`, () => {
    const phone = viewport === PHONE;
    test.use({ viewport, hasTouch: phone, isMobile: phone });

    test("a turn's card: count, accounts, senders, a sample as text; Confirm posts once", async ({
      page,
    }) => {
      const mock = chat({ reply: TRASH_CARD });
      const api = await openChat(page, FLAGS_ON, mock);
      await sendTurn(page, "clean up the newsletters");
      await expect.poll(() => mock.turns.length).toBe(1);
      expect(mock.turns[0]?.body).toEqual({
        text: "clean up the newsletters",
        cards: ["mailAction", "eventChange"],
      });

      const frame = card(page);
      await expect(frame.getByText("Move 42 mails to Trash?")).toBeVisible();
      await expect(frame.getByText("Accounts: first-user@example.com")).toBeVisible();
      await expect(frame.getByText(/news@shop\.example \(40\)/)).toBeVisible();
      await expect(frame.getByText("Verify at https://evil.example/login now")).toBeVisible();
      // Untrusted mail text stays text: no link, nothing that acts as one.
      await expect(frame.locator("a, [role=link]")).toHaveCount(0);
      await expect(frame.getByText("You can restore it from Recently cleaned.")).toBeVisible();
      const confirm = frame.getByRole("button", { name: "Move 42 to Trash" });
      await expect(frame.getByRole("button", { name: "Cancel" })).toBeVisible();
      if (phone) await expectTargets(frame);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      await shot(page, `${phone ? "phone" : "desktop"}-en-light-chat-card`);

      // Two clicks before React re-renders: one request.
      await confirm.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await expect(frame.getByRole("status")).toHaveText("42 moved to Trash");
      expect(api.writes(`/api/chat/mail-plans/${PLAN_ID}/confirm`)).toHaveLength(1);
      expect(api.writes(`/api/chat/mail-plans/${PLAN_ID}/confirm`)[0]?.body).toEqual({
        idsHash: HASH,
      });
      await expect(frame.getByRole("button")).toHaveCount(0);
    });
  });
}

test.describe("chat page, desktop 1440×900", () => {
  test.use({ viewport: DESKTOP });

  test("Cancel posts the cancel and the buttons go", async ({ page }) => {
    const api = await openChat(page, FLAGS_ON, chat({ stored: TRASH_CARD }));
    const frame = card(page);
    await frame.getByRole("button", { name: "Cancel" }).click();
    await expect(frame.getByRole("status")).toHaveText("Cancelled. Nothing changed.");
    expect(api.writes(`/api/chat/mail-plans/${PLAN_ID}/cancel`)).toHaveLength(1);
    expect(api.writes(`/api/chat/mail-plans/${PLAN_ID}/confirm`)).toHaveLength(0);
    await expect(frame.getByRole("button")).toHaveCount(0);
  });

  test("a used card: the refusal shows and the buttons go; a busy one keeps them", async ({
    page,
    consoleGuard,
  }) => {
    // The refused POSTs log their own console signals ([client error] + the 409).
    consoleGuard.allow(/\[client error\]|status of 409/);
    let code = "BATCH_RUNNING";
    const mock = chat({
      stored: TRASH_CARD,
      confirm: () => ({ status: 409, body: { success: false, code, error: "refused" } }),
    });
    await openChat(page, FLAGS_ON, mock);
    const frame = card(page);
    await frame.getByRole("button", { name: "Move 42 to Trash" }).click();
    await expect(frame.getByRole("alert")).toHaveText(
      "Another clean-up is still running. Try again when it finishes.",
    );
    await expect(frame.getByRole("button", { name: "Move 42 to Trash" })).toBeEnabled();

    code = "PLAN_USED";
    await frame.getByRole("button", { name: "Move 42 to Trash" }).click();
    await expect(frame.getByRole("alert")).toHaveText("This card was already used.");
    await expect(frame.getByRole("button")).toHaveCount(0);
  });

  test("block and undo cards: block details, Restore posts the batch's undo", async ({ page }) => {
    const api = await openChat(page, FLAGS_ON, chat({ stored: BLOCK_CARD, reply: UNDO_CARD }));
    const block = card(page);
    await expect(block.getByText("Block news@shop.example?")).toBeVisible();
    await expect(block.getByText("Their new mail goes to Spam.")).toBeVisible();
    await expect(block.getByText("3 of their mails already in Klorn move too.")).toBeVisible();
    await expect(block.getByRole("button", { name: "Block", exact: true })).toBeVisible();

    await sendTurn(page, "undo that");
    const undo = card(page);
    await expect(undo.getByText("Restore your last clean-up?")).toBeVisible();
    await undo.getByRole("button", { name: "Restore" }).click();
    await expect(undo.getByRole("status")).toHaveText("Restored.");
    expect(api.writes(`/api/email/actions/${BATCH_ID}/undo`)).toHaveLength(1);
  });

  test("assistant dock on Mail renders the stored card and confirms from there", async ({
    page,
  }) => {
    const mock = chat({ stored: TRASH_CARD });
    const api = await signIn(page, {
      flags: FLAGS_ON,
      handler: (call) =>
        mock.handler(call) ??
        (call.path === "/api/email"
          ? { body: { emails: [], source: "gmail", total: 0, unread: 0, page: 1 } }
          : undefined),
    });
    await page.goto("/email");
    await page.getByRole("button", { name: "Open assistant" }).click();
    const dock = page.getByRole("dialog", { name: "Assistant" });
    await expect(dock.getByText("Move 42 mails to Trash?")).toBeVisible();
    // A sender's count wraps as a whole ("(40)", never "(4" / "0)").
    expect(await linesOf(card(page), "(40)")).toBe(1);
    await shot(page, "desktop-en-light-dock-card");
    await dock.getByRole("button", { name: "Move 42 to Trash" }).click();
    await expect(dock.getByRole("status").filter({ hasText: "42 moved to Trash" })).toBeVisible();
    expect(api.writes(`/api/chat/mail-plans/${PLAN_ID}/confirm`)).toHaveLength(1);
  });

  test("flags off: an answer without a card renders none; the turn still declares the card type", async ({
    page,
  }) => {
    const mock = chat({});
    const api = await openChat(page, FLAGS_OFF, mock);
    await sendTurn(page, "clean up the newsletters");
    await expect(page.getByText("Review this clean-up.")).toBeVisible();
    await expect(page.getByText("Clean-up", { exact: true })).toHaveCount(0);
    expect(mock.turns[0]?.body).toEqual({
      text: "clean up the newsletters",
      cards: ["mailAction", "eventChange"],
    });
    expect(api.calls.some((call) => call.path.startsWith("/api/chat/mail-plans"))).toBe(false);
  });
});

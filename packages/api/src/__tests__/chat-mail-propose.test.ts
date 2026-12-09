/**
 * docs/design/mail-cleanup-actions.md, PR6 — a chat proposal is a plan, never an
 * action:
 *   - each kind needs its flags (chat + clean-up, and spam / block / unsubscribe
 *     their own); closed → NOT_OPEN and no plan;
 *   - "current_email" is the mail the client has open, never an id the model
 *     names; ids resolve over the caller's mail only; starred mail is never in a
 *     chat plan; a selector keeps the clean-up rules (narrowing, cap) and the model
 *     cannot ask for starred mail;
 *   - block: the sender-block refusals and cap, before any plan;
 *   - unsubscribe: ≤20 senders per card, one-click only (mailto / link senders are
 *     confirmed one by one in Klorn);
 *   - undo: only the user's own last clean-up, and never an unsubscribe.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  emailFindMany: vi.fn(),
  emailFindFirst: vi.fn(),
  batchFindFirst: vi.fn(),
  userFindUnique: vi.fn(async () => ({ email: "me@example.com" })),
  linkedFindMany: vi.fn(async () => [] as Array<{ id: string; email: string }>),
  resolveSelector: vi.fn(),
  createPlan: vi.fn(),
  blockValueFor: vi.fn(),
  blockCapReached: vi.fn(async () => false),
  blockExistingMail: vi.fn(),
}));

vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: { findMany: m.emailFindMany, findFirst: m.emailFindFirst },
    mailActionBatch: { findFirst: m.batchFindFirst },
    user: { findUnique: m.userFindUnique },
    linkedInboxAccount: { findMany: m.linkedFindMany },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/mail-action-plan.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-action-plan.js")>();
  return { ...original, resolveSelector: m.resolveSelector, createPlan: m.createPlan };
});
vi.mock("../mail/sender-blocks.js", () => ({
  blockValueFor: m.blockValueFor,
  blockCapReached: m.blockCapReached,
  blockExistingMail: m.blockExistingMail,
}));

const { proposeChatMailAction, lastUndoDraft } = await import("../mail/chat-mail-propose.js");

const ctx = {
  userId: "u1",
  source: "CHAT" as const,
  currentEmailId: "open-1",
  conversationId: "conv-1",
};

function summary(over: Record<string, unknown> = {}) {
  return {
    planId: "11111111-1111-4111-8111-111111111111",
    action: "archive",
    count: 2,
    idsHash: "h".repeat(64),
    expiresAt: "2026-12-08T00:15:00.000Z",
    topSenders: [{ address: "news@shop.example", count: 2 }],
    sample: [
      { id: "e1", from: "Shop <news@shop.example>", subject: "Sale", receivedAt: "2026-12-07" },
    ],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
  vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "true");
  vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
  vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
  vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
  m.emailFindMany.mockResolvedValue([{ id: "e1", linkedInboxAccountId: null }]);
  m.createPlan.mockImplementation(async (input: { action: string; ids: string[] }) =>
    summary({ action: input.action, count: input.ids.length }),
  );
});
afterEach(() => vi.unstubAllEnvs());

/** The where of the first emailMessage.findMany (the target lookup). */
const targetWhere = () =>
  (m.emailFindMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;

describe("flags", () => {
  it("chat mail actions off: NOT_OPEN, no plan", async () => {
    vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "");
    const out = await proposeChatMailAction(ctx, { kind: "archive", target: { kind: "current" } });
    expect(out).toEqual({ ok: false, refused: "NOT_OPEN" });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("the clean-up flag off closes chat too", async () => {
    vi.stubEnv("MAIL_CLEANUP_ENABLED", "");
    const out = await proposeChatMailAction(ctx, { kind: "trash", target: { kind: "current" } });
    expect(out).toEqual({ ok: false, refused: "NOT_OPEN" });
  });

  it.each([
    ["spam", "MAIL_SPAM_ACTIONS_ENABLED"],
    ["not_spam", "MAIL_SPAM_ACTIONS_ENABLED"],
    ["block", "SENDER_BLOCK_ENABLED"],
    ["unsubscribe", "LIST_UNSUBSCRIBE_ALL_PROVIDERS"],
  ] as const)("%s needs %s", async (kind, flag) => {
    vi.stubEnv(flag, "");
    const out = await proposeChatMailAction(ctx, { kind, target: { kind: "current" } });
    expect(out).toEqual({ ok: false, refused: "NOT_OPEN" });
    expect(m.createPlan).not.toHaveBeenCalled();
  });
});

describe("mail actions", () => {
  it("current_email is the mail the client has open, starred and spam-folder mail left out", async () => {
    const out = await proposeChatMailAction(ctx, { kind: "archive", target: { kind: "current" } });
    expect(out.ok).toBe(true);
    const where = targetWhere();
    expect(where).toMatchObject({
      userId: "u1",
      OR: [{ id: { in: ["open-1"] } }, { gmailId: { in: ["open-1"] } }],
      isStarred: false,
      NOT: { labels: { has: "SPAM" } },
    });
    expect(m.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        action: "archive",
        source: "CHAT",
        ids: ["e1"],
        conversationId: "conv-1",
      }),
    );
    if (!out.ok) return;
    expect(out.draft).toMatchObject({
      type: "plan",
      kind: "archive",
      count: 1,
      undoable: true,
      accounts: ["me@example.com"],
      planId: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("not spam acts on spam-folder mail only", async () => {
    await proposeChatMailAction(ctx, { kind: "not_spam", target: { kind: "current" } });
    expect(targetWhere()).toMatchObject({ labels: { has: "SPAM" } });
  });

  it("no open mail: NO_CURRENT_EMAIL", async () => {
    const out = await proposeChatMailAction(
      { ...ctx, currentEmailId: null },
      { kind: "trash", target: { kind: "current" } },
    );
    expect(out).toEqual({ ok: false, refused: "NO_CURRENT_EMAIL" });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("ids resolve over the caller's own mail (by id or provider id); none left → NOTHING_MATCHES", async () => {
    m.emailFindMany.mockResolvedValueOnce([]);
    const out = await proposeChatMailAction(ctx, {
      kind: "trash",
      target: { kind: "ids", ids: ["someone-elses", "starred-one"] },
    });
    expect(out).toEqual({ ok: false, refused: "NOTHING_MATCHES" });
    expect(targetWhere()).toMatchObject({ userId: "u1", isStarred: false });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("a selector keeps the clean-up rules; the refusal comes back, no plan", async () => {
    m.resolveSelector.mockResolvedValueOnce({ ok: false, refused: "NOT_NARROWED" });
    const out = await proposeChatMailAction(ctx, {
      kind: "trash",
      target: { kind: "selector", selector: {} },
    });
    expect(out).toEqual({ ok: false, refused: "NOT_NARROWED" });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("more than the cap: TOO_MANY, no plan", async () => {
    m.resolveSelector.mockResolvedValueOnce({ ok: false, refused: "TOO_MANY", matched: 1001 });
    const out = await proposeChatMailAction(ctx, {
      kind: "archive",
      target: { kind: "selector", selector: { lanes: ["INFO"] } },
    });
    expect(out).toMatchObject({ ok: false, refused: "TOO_MANY" });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("the model cannot ask for starred mail (or a server-only field) through a selector", async () => {
    m.resolveSelector.mockResolvedValueOnce({ ok: true, ids: ["e1", "e2"] });
    await proposeChatMailAction(ctx, {
      kind: "archive",
      target: {
        kind: "selector",
        selector: {
          promotional: true,
          includeStarred: true,
          senders: [{ from: "x@y.example", account: "all" }],
        },
      },
    });
    const passed = m.resolveSelector.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(passed).toEqual({ promotional: true });
    const stored = (m.createPlan.mock.calls[0]?.[0] as { selector: Record<string, unknown> })
      .selector;
    expect(stored).not.toHaveProperty("includeStarred");
  });

  it("a Telegram proposal is a TELEGRAM plan", async () => {
    await proposeChatMailAction(
      { ...ctx, source: "TELEGRAM", currentEmailId: null },
      { kind: "archive", target: { kind: "ids", ids: ["e1"] } },
    );
    expect(m.createPlan).toHaveBeenCalledWith(expect.objectContaining({ source: "TELEGRAM" }));
  });
});

describe("block", () => {
  beforeEach(() => {
    m.blockValueFor.mockResolvedValue({ ok: true, value: "news@shop.example" });
    m.blockExistingMail.mockResolvedValue({ ids: ["e1", "e2"], truncated: false });
  });

  it.each([
    "PUBLIC_DOMAIN",
    "OWN_ADDRESS",
    "INVALID_VALUE",
    "NOT_FOUND",
  ] as const)("the block's own refusal %s comes back, no plan", async (refused) => {
    m.blockValueFor.mockResolvedValueOnce({ ok: false, refused });
    const out = await proposeChatMailAction(ctx, { kind: "block", target: { kind: "current" } });
    expect(out).toEqual({ ok: false, refused });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("the 500-block cap refuses before a plan", async () => {
    m.blockCapReached.mockResolvedValueOnce(true);
    const out = await proposeChatMailAction(ctx, { kind: "block", target: { kind: "current" } });
    expect(out).toEqual({ ok: false, refused: "TOO_MANY_BLOCKS" });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("the open mail's sender, Spam and apply-to-existing by default, its existing mail pinned", async () => {
    const out = await proposeChatMailAction(ctx, { kind: "block", target: { kind: "current" } });
    expect(m.blockValueFor).toHaveBeenCalledWith("u1", "SENDER", { emailId: "open-1" });
    expect(m.blockExistingMail).toHaveBeenCalledWith("u1", "SENDER", "news@shop.example", "spam");
    const input = m.createPlan.mock.calls[0]?.[0] as {
      action: string;
      ids: string[];
      selector: Record<string, unknown>;
      hashKey: string;
    };
    expect(input.action).toBe("block");
    expect(input.ids).toEqual(["e1", "e2"]);
    expect(input.selector.block).toEqual({
      scope: "SENDER",
      value: "news@shop.example",
      mode: "SPAM",
      applyToExisting: true,
    });
    expect(input.hashKey).toContain("news@shop.example");
    expect(out).toMatchObject({
      ok: true,
      draft: {
        kind: "block",
        count: 2,
        block: { scope: "SENDER", value: "news@shop.example", mode: "SPAM", applyToExisting: true },
      },
    });
  });

  it("a domain from the selector is a DOMAIN block; apply-to-existing off pins no mail", async () => {
    m.blockValueFor.mockResolvedValueOnce({ ok: true, value: "shop.example" });
    await proposeChatMailAction(ctx, {
      kind: "block",
      target: { kind: "selector", selector: { fromDomain: "shop.example" } },
      applyToExisting: false,
    });
    expect(m.blockValueFor).toHaveBeenCalledWith("u1", "DOMAIN", { value: "shop.example" });
    expect(m.blockExistingMail).not.toHaveBeenCalled();
    expect((m.createPlan.mock.calls[0]?.[0] as { ids: string[] }).ids).toEqual([]);
  });

  it("a selector that names no sender cannot be a block", async () => {
    const out = await proposeChatMailAction(ctx, {
      kind: "block",
      target: { kind: "selector", selector: { lanes: ["INFO"] } },
    });
    expect(out).toEqual({ ok: false, refused: "INVALID_SELECTOR" });
  });
});

describe("unsubscribe", () => {
  const sender = (n: number) => ({
    id: `e${n}`,
    fromAddress: `list${n}@news.example`,
    linkedInboxAccountId: null,
  });

  it("more than 20 senders: TOO_MANY_SENDERS (decision 11), no plan", async () => {
    m.resolveSelector.mockResolvedValueOnce({
      ok: true,
      ids: Array.from({ length: 21 }, (_, n) => `e${n}`),
    });
    m.emailFindMany.mockResolvedValueOnce(Array.from({ length: 21 }, (_, n) => sender(n)));
    const out = await proposeChatMailAction(ctx, {
      kind: "unsubscribe",
      target: { kind: "selector", selector: { promotional: true } },
    });
    expect(out).toEqual({ ok: false, refused: "TOO_MANY_SENDERS" });
    expect(m.resolveSelector.mock.calls[0]?.[1]).toMatchObject({ listMail: true });
    expect(m.createPlan).not.toHaveBeenCalled();
  });

  it("one-click senders go on the card; mailto and link senders are confirmed one by one", async () => {
    m.emailFindMany.mockResolvedValueOnce([sender(1), sender(2), sender(3)]);
    m.emailFindFirst
      .mockResolvedValueOnce({
        id: "t1",
        listUnsubscribeUrl: "https://x",
        listUnsubscribeOneClick: true,
      })
      .mockResolvedValueOnce({ id: "t2", listUnsubscribeUrl: null, listUnsubscribeOneClick: false })
      .mockResolvedValueOnce(null);
    const out = await proposeChatMailAction(ctx, {
      kind: "unsubscribe",
      target: { kind: "ids", ids: ["e1", "e2", "e3"] },
    });
    const input = m.createPlan.mock.calls[0]?.[0] as {
      action: string;
      ids: string[];
      selector: { unsubscribe: unknown };
    };
    expect(input.action).toBe("unsubscribe");
    expect(input.ids).toEqual(["t1"]);
    expect(input.selector.unsubscribe).toEqual({
      alsoArchive: true,
      senders: [{ sender: "list1@news.example", linkedInboxAccountId: null }],
    });
    expect(out).toMatchObject({
      ok: true,
      draft: {
        kind: "unsubscribe",
        count: 1,
        undoable: false,
        unsubscribe: {
          senders: [{ sender: "list1@news.example", account: "me@example.com" }],
          needsConfirmation: [
            { sender: "list2@news.example", code: "NEEDS_CONFIRMATION" },
            { sender: "list3@news.example", code: "NO_UNSUBSCRIBE_INFO" },
          ],
          alsoArchive: true,
        },
      },
    });
  });

  it("no one-click sender at all: NO_ONE_CLICK, no plan", async () => {
    m.emailFindMany.mockResolvedValueOnce([sender(1)]);
    m.emailFindFirst.mockResolvedValueOnce({
      id: "t1",
      listUnsubscribeUrl: null,
      listUnsubscribeOneClick: false,
    });
    const out = await proposeChatMailAction(ctx, {
      kind: "unsubscribe",
      target: { kind: "current" },
    });
    expect(out).toEqual({ ok: false, refused: "NO_ONE_CLICK", needsConfirmation: 1 });
    expect(m.createPlan).not.toHaveBeenCalled();
  });
});

describe("lastUndoDraft", () => {
  const batch = (over: Record<string, unknown> = {}) => ({
    id: "b1",
    action: "trash",
    status: "DONE",
    succeeded: 3,
    undoExpiresAt: new Date("2027-01-01"),
    undoneAt: null,
    createdAt: new Date("2026-12-08T00:00:00Z"),
    ...over,
  });
  const now = new Date("2026-12-08T01:00:00Z");

  it("only the user's own clean-ups, not a block's arrival moves", async () => {
    m.batchFindFirst.mockResolvedValueOnce(batch());
    const out = await lastUndoDraft("u1", now);
    expect(m.batchFindFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { userId: "u1", source: { in: ["UI", "CHAT", "TELEGRAM", "MAC"] } },
      orderBy: { createdAt: "desc" },
    });
    expect(out).toEqual({
      ok: true,
      draft: {
        type: "undo",
        batchId: "b1",
        action: "trash",
        count: 3,
        createdAt: "2026-12-08T00:00:00.000Z",
        undoExpiresAt: "2027-01-01T00:00:00.000Z",
      },
    });
  });

  it.each([
    [null, "NOTHING_TO_UNDO"],
    [{ action: "unsubscribe" }, "NOT_UNDOABLE"],
    [{ undoneAt: new Date(), status: "UNDONE" }, "ALREADY_UNDONE"],
    [{ status: "RUNNING" }, "BATCH_RUNNING"],
    [{ undoExpiresAt: new Date("2026-12-01") }, "UNDO_EXPIRED"],
  ] as const)("%j → %s", async (over, refused) => {
    m.batchFindFirst.mockResolvedValueOnce(over === null ? null : batch(over));
    expect(await lastUndoDraft("u1", now)).toEqual({ ok: false, refused });
  });

  it("a spam clean-up's undo needs the spam flag", async () => {
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "");
    m.batchFindFirst.mockResolvedValueOnce(batch({ action: "spam" }));
    expect(await lastUndoDraft("u1", now)).toEqual({ ok: false, refused: "NOT_OPEN" });
  });
});

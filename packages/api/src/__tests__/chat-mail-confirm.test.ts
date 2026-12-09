/**
 * docs/design/mail-cleanup-actions.md, PR6 — confirming a chat plan is the only
 * way it runs:
 *   - a plan of another user, or one proposed on the other surface (a web card
 *     never confirms a Telegram plan, a Telegram button never a web one), is
 *     NOT_FOUND exactly like a missing one, and nothing runs;
 *   - a kind whose flag is off now is NOT_FOUND and the plan is not used up;
 *   - single use / expiry / pinned hash come back as 409s;
 *   - a block re-checks its refusals before the plan is used, writes the block
 *     with the user's confirm as its source, and moves only the pinned mails;
 *   - an unsubscribe runs the ≤20 one-click senders the card showed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  planFindFirst: vi.fn(),
  confirmPlan: vi.fn(),
  takePlan: vi.fn(),
  releasePlan: vi.fn(async () => {}),
  cancelPlan: vi.fn(async () => ({ ok: true })),
  blockValueFor: vi.fn(),
  blockCapReached: vi.fn(async () => false),
  createSenderBlock: vi.fn(),
  bulkUnsubscribe: vi.fn(),
}));

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => {
  const prisma = { mailActionPlan: { findFirst: m.planFindFirst } };
  return { prisma, db: prisma };
});
vi.mock("../mail/mail-action-plan-run.js", () => ({ confirmPlan: m.confirmPlan }));
vi.mock("../mail/mail-action-plan.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/mail-action-plan.js")>();
  return {
    ...original,
    takePlan: m.takePlan,
    releasePlan: m.releasePlan,
    cancelPlan: m.cancelPlan,
  };
});
vi.mock("../mail/sender-blocks.js", () => ({
  blockValueFor: m.blockValueFor,
  blockCapReached: m.blockCapReached,
  createSenderBlock: m.createSenderBlock,
}));
vi.mock("../mail/sender-unsubscribe-bulk.js", () => ({
  MAX_BULK_SENDERS: 20,
  bulkUnsubscribeSenders: m.bulkUnsubscribe,
}));

const { confirmChatPlan, cancelChatPlan } = await import("../mail/chat-mail-confirm.js");

const PLAN = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);
const DONE = { batchId: "b1", status: "DONE", requested: 2, succeeded: 2, failed: [] };

function storedPlan(over: Record<string, unknown> = {}) {
  return { action: "archive", idsHash: HASH, selector: {}, ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
  vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "true");
  vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
  vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
  vi.stubEnv("LIST_UNSUBSCRIBE_ALL_PROVIDERS", "true");
  m.planFindFirst.mockResolvedValue(storedPlan());
  m.confirmPlan.mockResolvedValue({ ok: true, result: DONE });
});
afterEach(() => vi.unstubAllEnvs());

describe("which plan", () => {
  it("looks the plan up by the caller and the surface: another user's or surface's is a 404", async () => {
    m.planFindFirst.mockResolvedValueOnce(null);
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(m.planFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PLAN, userId: "u1", source: "CHAT" } }),
    );
    expect(out).toMatchObject({ ok: false, status: 404, code: "NOT_FOUND" });
    expect(m.confirmPlan).not.toHaveBeenCalled();
    expect(m.takePlan).not.toHaveBeenCalled();
  });

  it("a kind whose flag is off now is a 404 and the plan is not used up", async () => {
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "");
    m.planFindFirst.mockResolvedValueOnce(storedPlan({ action: "spam" }));
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: false, status: 404, code: "NOT_FOUND" });
    expect(m.confirmPlan).not.toHaveBeenCalled();
  });

  it("chat mail actions off: a 404 for every kind", async () => {
    vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "");
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: false, status: 404 });
    expect(m.confirmPlan).not.toHaveBeenCalled();
  });
});

describe("mail actions", () => {
  it("runs through the plan service with the card's hash, only for this surface's plans", async () => {
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toEqual({ ok: true, status: 200, data: { kind: "archive", result: DONE } });
    const [userId, planId, hash, canRun] = m.confirmPlan.mock.calls[0] as [
      string,
      string,
      string,
      (action: string, source: string) => boolean,
    ];
    expect([userId, planId, hash]).toEqual(["u1", PLAN, HASH]);
    expect(canRun("archive", "CHAT")).toBe(true);
    expect(canRun("archive", "UI")).toBe(false);
    expect(canRun("archive", "TELEGRAM")).toBe(false);
  });

  it("a Telegram button carries no hash: the plan's own pinned hash is used", async () => {
    m.planFindFirst.mockResolvedValueOnce(storedPlan({ idsHash: "b".repeat(64) }));
    await confirmChatPlan("u1", PLAN, { source: "TELEGRAM", idsHash: null });
    expect(m.confirmPlan.mock.calls[0]?.[2]).toBe("b".repeat(64));
  });

  it("a background run is a 202", async () => {
    m.confirmPlan.mockResolvedValueOnce({ ok: true, result: { ...DONE, status: "RUNNING" } });
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: true, status: 202 });
  });

  it.each([
    ["PLAN_USED", 409],
    ["PLAN_CANCELLED", 409],
    ["PLAN_EXPIRED", 409],
    ["PLAN_MISMATCH", 409],
    ["BATCH_RUNNING", 409],
    ["NOT_FOUND", 404],
  ] as const)("%s → %i", async (code, status) => {
    m.confirmPlan.mockResolvedValueOnce({ ok: false, code });
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: false, status, code });
  });
});

describe("block", () => {
  const block = {
    scope: "SENDER",
    value: "news@shop.example",
    mode: "SPAM",
    applyToExisting: true,
  };
  beforeEach(() => {
    m.planFindFirst.mockResolvedValue(storedPlan({ action: "block", selector: { block } }));
    m.blockValueFor.mockResolvedValue({ ok: true, value: "news@shop.example" });
    m.takePlan.mockResolvedValue({
      ok: true,
      kind: "block",
      ids: ["e1", "e2"],
      source: "CHAT",
      selector: { block },
      consumedAt: new Date(),
    });
    m.createSenderBlock.mockResolvedValue({
      ok: true,
      block: { id: "blk-1", ...block },
      existing: DONE,
    });
  });

  it("refused now (e.g. it became the user's own address): the plan is not used up", async () => {
    m.blockValueFor.mockResolvedValueOnce({ ok: false, refused: "OWN_ADDRESS" });
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: false, status: 400, code: "OWN_ADDRESS" });
    expect(m.takePlan).not.toHaveBeenCalled();
    expect(m.createSenderBlock).not.toHaveBeenCalled();
  });

  it("the cap reached since the card: 409, the plan is not used up", async () => {
    m.blockCapReached.mockResolvedValueOnce(true);
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: false, status: 409, code: "TOO_MANY_BLOCKS" });
    expect(m.takePlan).not.toHaveBeenCalled();
  });

  it("writes the block from the confirm and moves only the pinned mails", async () => {
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    const accept = m.takePlan.mock.calls[0]?.[3] as (p: {
      kind: string;
      source: string;
    }) => boolean;
    expect(accept({ kind: "block", source: "CHAT" })).toBe(true);
    expect(accept({ kind: "block", source: "TELEGRAM" })).toBe(false);
    expect(accept({ kind: "archive", source: "CHAT" })).toBe(false);
    expect(m.createSenderBlock).toHaveBeenCalledWith({
      userId: "u1",
      scope: "SENDER",
      value: "news@shop.example",
      mode: "SPAM",
      source: "CHAT",
      applyToExisting: true,
      onlyIds: ["e1", "e2"],
    });
    expect(out).toMatchObject({ ok: true, status: 200, data: { kind: "block" } });
  });

  it("used, expired or changed: the take's refusal comes back", async () => {
    m.takePlan.mockResolvedValueOnce({ ok: false, code: "PLAN_USED" });
    const out = await confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH });
    expect(out).toMatchObject({ ok: false, status: 409, code: "PLAN_USED" });
    expect(m.createSenderBlock).not.toHaveBeenCalled();
  });

  it("the block write failed: the plan is given back", async () => {
    m.createSenderBlock.mockRejectedValueOnce(new Error("db down"));
    await expect(confirmChatPlan("u1", PLAN, { source: "CHAT", idsHash: HASH })).rejects.toThrow();
    expect(m.releasePlan).toHaveBeenCalledWith("u1", PLAN, expect.any(Date));
  });
});

describe("unsubscribe", () => {
  const senders = [{ sender: "list@news.example", linkedInboxAccountId: null }];
  beforeEach(() => {
    m.planFindFirst.mockResolvedValue(
      storedPlan({
        action: "unsubscribe",
        selector: { unsubscribe: { alsoArchive: true, senders } },
      }),
    );
    m.takePlan.mockResolvedValue({
      ok: true,
      kind: "unsubscribe",
      ids: ["t1"],
      source: "TELEGRAM",
      selector: { unsubscribe: { alsoArchive: true, senders } },
      consumedAt: new Date(),
    });
    m.bulkUnsubscribe.mockResolvedValue({ items: [], ledgerBatchId: "lb1", archive: null });
  });

  it("runs the card's one-click senders with the surface as the source", async () => {
    const out = await confirmChatPlan("u1", PLAN, { source: "TELEGRAM", idsHash: null });
    expect(m.bulkUnsubscribe).toHaveBeenCalledWith("u1", senders, {
      alsoArchive: true,
      source: "TELEGRAM",
    });
    expect(out).toMatchObject({ ok: true, status: 200, data: { kind: "unsubscribe" } });
  });

  it("never more than 20 senders, whatever the stored plan says", async () => {
    const many = Array.from({ length: 25 }, (_, n) => ({
      sender: `l${n}@news.example`,
      linkedInboxAccountId: null,
    }));
    m.takePlan.mockResolvedValueOnce({
      ok: true,
      kind: "unsubscribe",
      ids: [],
      source: "TELEGRAM",
      selector: { unsubscribe: { alsoArchive: false, senders: many } },
      consumedAt: new Date(),
    });
    await confirmChatPlan("u1", PLAN, { source: "TELEGRAM", idsHash: null });
    expect((m.bulkUnsubscribe.mock.calls[0]?.[1] as unknown[]).length).toBe(20);
  });

  it("keeps the plan used and says so when the unsubscribe fails part-way", async () => {
    m.bulkUnsubscribe.mockRejectedValueOnce(new Error("db down"));
    const out = await confirmChatPlan("u1", PLAN, { source: "TELEGRAM", idsHash: null });
    // Some one-click requests may have gone out: never offered as a clean retry.
    expect(out).toMatchObject({ ok: false, status: 500, code: "UNSUBSCRIBE_FAILED" });
    expect(m.releasePlan).not.toHaveBeenCalled();
  });
});

describe("cancel", () => {
  it("another user's or surface's plan: 404, nothing cancelled", async () => {
    m.planFindFirst.mockResolvedValueOnce(null);
    expect(await cancelChatPlan("u1", PLAN, "CHAT")).toMatchObject({ ok: false, status: 404 });
    expect(m.cancelPlan).not.toHaveBeenCalled();
  });

  it("a used plan: 409", async () => {
    m.cancelPlan.mockResolvedValueOnce({ ok: false, code: "PLAN_USED" });
    expect(await cancelChatPlan("u1", PLAN, "CHAT")).toMatchObject({
      ok: false,
      status: 409,
      code: "PLAN_USED",
    });
  });

  it("cancels the caller's own chat plan", async () => {
    expect(await cancelChatPlan("u1", PLAN, "CHAT")).toEqual({ ok: true });
    expect(m.cancelPlan).toHaveBeenCalledWith("u1", PLAN);
  });
});

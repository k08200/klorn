/**
 * Real-Postgres proof of sender block (docs/design/mail-cleanup-actions.md, PR4):
 *   - a block writes its PIN_TIER -> SILENT rule in the same transaction, and the
 *     judge then answers SILENT at rank 0 (no LLM, nothing to ring);
 *   - public mailbox domains and the user's own address are refused;
 *   - arriving mail of a blocked sender is moved on Gmail, Outlook and IMAP fakes,
 *     once (the per-block, per-day batch and the ledger make it idempotent), and
 *     the spam-lane sweep then suppresses it;
 *   - apply to existing mail runs as a plan whose batch carries the block;
 *   - undo restores; an undo detaches the day batch so later arrivals get a new one;
 *   - a failed move is retried on a later tick, once;
 *   - unblock removes the pin, and with restoreMoved undoes the block's batches;
 *   - RLS and the data-wipe fence on SenderBlock.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

const p = vi.hoisted(() => ({
  gmail: vi.fn(async () => ({ success: true })),
  outlookSpam: vi.fn(async () => ({ success: true })),
  outlookUnspam: vi.fn(async () => ({ success: true })),
  imapArchive: vi.fn(async () => ({ success: true })),
  imapUnarchive: vi.fn(async () => ({ success: true, restoredMessageId: "imap:9:restored" })),
  resync: vi.fn(async () => ({})),
}));

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/gmail-label-actions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/gmail-label-actions.js")>();
  return { ...original, batchModifyGmail: p.gmail };
});
vi.mock("../mail/providers/dispatch.js", () => ({
  mailActionsForProvider: (provider: string) =>
    provider === "OUTLOOK"
      ? { provider, markSpam: p.outlookSpam, unmarkSpam: p.outlookUnspam }
      : provider === "IMAP"
        ? { provider, archive: p.imapArchive, unarchive: p.imapUnarchive }
        : { provider },
}));
vi.mock("../mail/email-sync.js", () => ({ syncEmailByGmailId: p.resync }));

import { prisma } from "../db.js";
import { buildJudgeContext } from "../judge/judge-context.js";
import { judgeEmail } from "../judge/poc-judge.js";
import { suppressedProviderIds } from "../mail/mail-action-ledger.js";
import { undoMailBatch } from "../mail/mail-action-undo.js";
import { enforceSenderBlockOnArrival } from "../mail/sender-block-enforce.js";
import { retryBlockedMoves } from "../mail/sender-block-retry.js";
import {
  blockValueFor,
  createSenderBlock,
  listSenderBlocks,
  removeSenderBlock,
} from "../mail/sender-blocks.js";

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const SENDER = "news@shop.example";

async function newUser(): Promise<string> {
  const user = await prisma.user.create({ data: { email: `block-${randomUUID()}@test.local` } });
  createdUsers.push(user.id);
  return user.id;
}

async function mail(
  userId: string,
  over: {
    gmailId?: string;
    from?: string;
    linkedInboxAccountId?: string | null;
    isStarred?: boolean;
  } = {},
) {
  return prisma.emailMessage.create({
    data: {
      userId,
      gmailId: over.gmailId ?? `gm-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      from: over.from ?? `Shop <${SENDER}>`,
      fromAddress: (over.from ?? SENDER).replace(/.*</, "").replace(/>.*/, "").toLowerCase(),
      to: "me@test.local",
      subject: "Deals",
      labels: ["INBOX"],
      isStarred: over.isStarred ?? false,
      linkedInboxAccountId: over.linkedInboxAccountId ?? null,
      receivedAt: new Date(),
    },
  });
}

function arrival(row: Awaited<ReturnType<typeof mail>>) {
  return {
    emailId: row.id,
    providerMessageId: row.gmailId,
    from: row.from,
    labels: row.labels,
    isStarred: row.isStarred,
    linkedInboxAccountId: row.linkedInboxAccountId,
  };
}

async function block(userId: string, over: Partial<Parameters<typeof createSenderBlock>[0]> = {}) {
  const created = await createSenderBlock({
    userId,
    scope: "SENDER",
    value: SENDER,
    mode: "SPAM",
    source: "UI",
    applyToExisting: false,
    ...over,
  });
  if (!created.ok) throw new Error("block refused");
  return created;
}

describePg("sender block on Postgres", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
    vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
    vi.stubEnv("IMAP_MOVE_ACTIONS_ENABLED", "true");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
    await prisma.$disconnect();
  });

  it("writes the block and its Silent pin together, replacing the sender's other pin", async () => {
    const userId = await newUser();
    await prisma.emailRule.create({
      data: {
        userId,
        name: `Pin: ${SENDER}`,
        conditions: { from: [SENDER] },
        actionType: "PIN_TIER",
        actionValue: "PUSH",
      },
    });
    const { block: created } = await block(userId);
    const rules = await prisma.emailRule.findMany({ where: { userId, actionType: "PIN_TIER" } });
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ name: `Block: ${SENDER}`, actionValue: "SILENT" });
    const row = await prisma.senderBlock.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({
      scope: "SENDER",
      value: SENDER,
      mode: "SPAM",
      pinRuleId: rules[0].id,
    });

    const context = await buildJudgeContext(userId, {
      from: `Shop <${SENDER}>`,
      subject: "URGENT",
    });
    expect(context.pinnedTier).toBe("SILENT");
    const judged = await judgeEmail(
      { from: `Shop <${SENDER}>`, subject: "URGENT: act now", snippet: "", body: "", labels: [] },
      userId,
      context,
    );
    expect(judged).toMatchObject({ tier: "SILENT", source: "pinned-rule" });
  });

  it("refuses a public mailbox domain and the user's own address", async () => {
    const userId = await newUser();
    expect(await blockValueFor(userId, "DOMAIN", { value: "gmail.com" })).toEqual({
      ok: false,
      refused: "PUBLIC_DOMAIN",
    });
    const own = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email;
    expect(await blockValueFor(userId, "SENDER", { value: own })).toEqual({
      ok: false,
      refused: "OWN_ADDRESS",
    });
    expect(await blockValueFor(userId, "DOMAIN", { value: "test.local" })).toEqual({
      ok: false,
      refused: "OWN_ADDRESS",
    });
    const theirs = await mail(await newUser());
    expect(await blockValueFor(userId, "SENDER", { emailId: theirs.id })).toEqual({
      ok: false,
      refused: "NOT_FOUND",
    });
  });

  it("moves arriving mail on Gmail, Outlook and IMAP once each, and the spam lane suppresses it", async () => {
    const userId = await newUser();
    const outlook = await prisma.linkedInboxAccount.create({
      data: { userId, provider: "OUTLOOK", email: "me@contoso.example" },
    });
    const imap = await prisma.linkedInboxAccount.create({
      data: { userId, provider: "IMAP", email: "me@imap.example" },
    });
    await block(userId);

    const gmailRow = await mail(userId);
    const outlookRow = await mail(userId, {
      linkedInboxAccountId: outlook.id,
      gmailId: "outlook:1",
    });
    expect(await enforceSenderBlockOnArrival(userId, arrival(gmailRow), "SILENT")).toBe("moved");
    expect(await enforceSenderBlockOnArrival(userId, arrival(outlookRow), "SILENT")).toBe("moved");
    expect(p.gmail).toHaveBeenCalledTimes(1);
    expect(p.outlookSpam).toHaveBeenCalledWith(userId, "outlook:1", outlook.id);

    // The same messages again (a re-sync that re-created the rows): never moved twice.
    const gmailAgain = await mail(userId, { gmailId: gmailRow.gmailId });
    expect(await enforceSenderBlockOnArrival(userId, arrival(gmailAgain), "SILENT")).toBe("seen");
    expect(p.gmail).toHaveBeenCalledTimes(1);

    // An Archive block on IMAP, same day: its own batch (another action).
    await block(userId, { scope: "DOMAIN", value: "imap-shop.example", mode: "ARCHIVE" });
    const imapRow = await mail(userId, {
      linkedInboxAccountId: imap.id,
      gmailId: "imap:9:1",
      from: "deals@imap-shop.example",
    });
    expect(await enforceSenderBlockOnArrival(userId, arrival(imapRow), "SILENT")).toBe("moved");
    expect(p.imapArchive).toHaveBeenCalledTimes(1);

    const batches = await prisma.mailActionBatch.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });
    expect(batches.map((b) => [b.source, b.action, b.status, b.requested, b.succeeded])).toEqual([
      ["BLOCK", "spam", "DONE", 2, 2],
      ["BLOCK", "archive", "DONE", 1, 1],
    ]);
    expect(
      await prisma.emailMessage.count({
        where: { userId, id: { in: [gmailRow.id, outlookRow.id, imapRow.id] } },
      }),
    ).toBe(0);
    const suppressed = await suppressedProviderIds(userId, [gmailRow.gmailId, "outlook:1", "x"]);
    expect([...suppressed].sort()).toEqual([gmailRow.gmailId, "outlook:1"].sort());
    expect((await listSenderBlocks(userId)).map((b) => [b.value, b.appliedCount])).toEqual([
      ["imap-shop.example", 1],
      [SENDER, 2],
    ]);
  });

  it("applies to existing mail as a plan whose batch carries the block, starred mail left", async () => {
    const userId = await newUser();
    await mail(userId);
    await mail(userId);
    const starred = await mail(userId, { isStarred: true });
    const created = await block(userId, { applyToExisting: true, mode: "SPAM" });
    expect(created.existing).toMatchObject({ status: "DONE", requested: 2, succeeded: 2 });
    const batch = await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } });
    expect(batch).toMatchObject({ senderBlockId: created.block.id, source: "UI", dayKey: null });
    expect(batch.planId).not.toBeNull();
    const left = await prisma.emailMessage.findMany({ where: { userId }, select: { id: true } });
    expect(left.map((r) => r.id)).toEqual([starred.id]);
  });

  it("undo restores the day's moves and detaches the batch, so a later arrival gets a new one", async () => {
    const userId = await newUser();
    await block(userId);
    const first = await mail(userId);
    await enforceSenderBlockOnArrival(userId, arrival(first), "SILENT");
    const day = await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } });

    const undone = await undoMailBatch(userId, day.id);
    expect(undone).toMatchObject({ kind: "done", restored: 1 });
    expect(p.gmail).toHaveBeenLastCalledWith(
      userId,
      [first.gmailId],
      { addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] },
      null,
    );
    expect(p.resync).toHaveBeenCalledWith(userId, first.gmailId, null, {
      restoreEmailId: first.id,
    });
    const after = await prisma.mailActionBatch.findUniqueOrThrow({ where: { id: day.id } });
    expect(after).toMatchObject({ status: "UNDONE", dayKey: null });
    expect(await suppressedProviderIds(userId, [first.gmailId])).toEqual(new Set());

    const second = await mail(userId);
    expect(await enforceSenderBlockOnArrival(userId, arrival(second), "SILENT")).toBe("moved");
    const batches = await prisma.mailActionBatch.findMany({ where: { userId } });
    expect(batches).toHaveLength(2);
  });

  it("retries a failed move on a later tick, once", async () => {
    const userId = await newUser();
    await block(userId);
    const row = await mail(userId);
    p.gmail.mockResolvedValueOnce({ error: "Gmail not connected" } as never);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await enforceSenderBlockOnArrival(userId, arrival(row), "SILENT")).toBe("failed");
    const item = await prisma.mailActionItem.findFirstOrThrow({ where: { userId } });
    expect(item).toMatchObject({ status: "FAILED", failureCode: "NOT_CONNECTED" });

    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", userId);
    vi.stubEnv("SENDER_BLOCK_ENABLED", "cohort");
    expect(await retryBlockedMoves(new Date(Date.now() + 60_000))).toBe(0);
    const later = new Date(Date.now() + 16 * 60_000);
    expect(await retryBlockedMoves(later)).toBe(1);
    expect(await retryBlockedMoves(new Date(later.getTime() + 16 * 60_000))).toBe(0);
    expect(p.gmail).toHaveBeenCalledTimes(2);
    const settled = await prisma.mailActionItem.findFirstOrThrow({ where: { userId } });
    expect(settled.status).toBe("DONE");
    const batch = await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } });
    expect(batch).toMatchObject({ status: "DONE", succeeded: 1, failed: 0 });
  });

  it("unblock removes the block and its pin, and restoreMoved undoes its batches", async () => {
    const userId = await newUser();
    await mail(userId);
    const created = await block(userId, { applyToExisting: true });
    const arrived = await mail(userId);
    await enforceSenderBlockOnArrival(userId, arrival(arrived), "SILENT");
    expect(
      await prisma.mailActionBatch.count({ where: { userId, senderBlockId: created.block.id } }),
    ).toBe(2);

    const removed = await removeSenderBlock(userId, created.block.id, { restoreMoved: true });
    expect(removed).toEqual({ ok: true, restoring: 2 });
    expect(await prisma.senderBlock.count({ where: { userId } })).toBe(0);
    expect(await prisma.emailRule.count({ where: { userId, actionType: "PIN_TIER" } })).toBe(0);
    await vi.waitFor(async () => {
      const open = await prisma.mailActionBatch.count({ where: { userId, undoneAt: null } });
      expect(open).toBe(0);
    });
    expect(await removeSenderBlock(userId, created.block.id, { restoreMoved: false })).toEqual({
      ok: false,
    });
  });

  it("another user's block or mail is invisible", async () => {
    const owner = await newUser();
    const other = await newUser();
    const { block: theirs } = await block(owner);
    expect(await removeSenderBlock(other, theirs.id, { restoreMoved: false })).toEqual({
      ok: false,
    });
    expect(await listSenderBlocks(other)).toEqual([]);
    const row = await mail(other);
    expect(await enforceSenderBlockOnArrival(other, arrival(row), "QUEUE")).toBe("not_blocked");
  });

  it("has row-level security and the data-wipe fence on SenderBlock", async () => {
    const rls = await prisma.$queryRaw<Array<{ relrowsecurity: boolean }>>`
      SELECT relrowsecurity FROM pg_class WHERE relname = 'SenderBlock'`;
    expect(rls).toEqual([{ relrowsecurity: true }]);
    const triggers = await prisma.$queryRaw<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger WHERE tgname = 'SenderBlock_data_wipe_fence'`;
    expect(triggers).toEqual([{ tgname: "SenderBlock_data_wipe_fence" }]);
  });
});

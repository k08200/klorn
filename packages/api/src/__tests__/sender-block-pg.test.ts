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
 *   - a failed move is retried on a later tick, once; one user's backlog never
 *     takes a whole tick;
 *   - arrival moves claim their own item, never the batch: concurrent arrivals
 *     of one block and day run side by side; a move whose commit died is read
 *     back from the provider on a later tick, never sent again, and counted once;
 *     the batch drain never touches a block's batch;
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
  readLabels: vi.fn(async (): Promise<readonly string[] | null> => ["INBOX"]),
  oneClick: vi.fn(async () => ({ ok: true })),
  /** The next commit transaction dies after its writes (a worker lost mid-commit). */
  interruptCommit: false,
}));

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/gmail-label-actions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/gmail-label-actions.js")>();
  return { ...original, batchModifyGmail: p.gmail, readGmailLabels: p.readLabels };
});
vi.mock("../judge/attention-resolve.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../judge/attention-resolve.js")>();
  return {
    ...actual,
    async resolveAttentionForEmails(...args: Parameters<typeof actual.resolveAttentionForEmails>) {
      await actual.resolveAttentionForEmails(...args);
      if (p.interruptCommit) {
        p.interruptCommit = false;
        throw new Error("worker disconnected before the transaction committed");
      }
    },
  };
});
vi.mock("../mail/list-unsubscribe.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/list-unsubscribe.js")>();
  return { ...original, executeOneClickUnsubscribe: p.oneClick };
});
vi.mock("../mail/providers/dispatch.js", () => ({
  canSendFrom: vi.fn(async () => false),
  mailActionsFor: vi.fn(async () => ({})),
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
import { drainBatch, resumeStaleBatches } from "../mail/mail-action-drain.js";
import { suppressedProviderIds } from "../mail/mail-action-ledger.js";
import { undoMailBatch } from "../mail/mail-action-undo.js";
import { enforceSenderBlockOnArrival } from "../mail/sender-block-enforce.js";
import { retryBlockedMoves } from "../mail/sender-block-retry.js";
import {
  blockValueFor,
  createSenderBlock,
  listSenderBlocks,
  previewSenderBlock,
  removeSenderBlock,
} from "../mail/sender-blocks.js";
import { unsubscribeSender } from "../mail/sender-unsubscribe.js";

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const SENDER = "news@shop.example";
const MINUTE = 60_000;

/** Resolves once `parties` callers wait on it; rejects after `ms` (they were serialized). */
function barrier(parties: number, ms = 5_000): () => Promise<void> {
  let waiting = 0;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return async () => {
    waiting += 1;
    if (waiting === parties) open();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the arrivals did not run side by side")), ms);
    });
    try {
      await Promise.race([opened, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Retries scoped to this user (other tests' items share the database). */
function retryOnlyFor(userId: string) {
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", userId);
  vi.stubEnv("SENDER_BLOCK_ENABLED", "cohort");
}

/** An arrival whose provider move landed but whose commit died: its item is left IN_FLIGHT. */
async function interruptedArrival(userId: string) {
  const row = await mail(userId);
  p.interruptCommit = true;
  expect(await enforceSenderBlockOnArrival(userId, arrival(row), "SILENT")).toBe("failed");
  expect(p.interruptCommit).toBe(false);
  return row;
}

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
    p.gmail.mockImplementation(async () => ({ success: true }));
    p.readLabels.mockImplementation(async () => ["INBOX"]);
    p.interruptCommit = false;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
    vi.stubEnv("MAIL_SPAM_ACTIONS_ENABLED", "true");
    vi.stubEnv("SENDER_BLOCK_ENABLED", "true");
    vi.stubEnv("IMAP_MOVE_ACTIONS_ENABLED", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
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

  it("unsubscribe + archive + block: existing mail moves once (the archive), later mail is the block's", async () => {
    const userId = await newUser();
    const listMail = await mail(userId);
    await prisma.emailMessage.update({
      where: { id: listMail.id },
      data: { listUnsubscribeUrl: "https://shop.example/u", listUnsubscribeOneClick: true },
    });
    const older = await mail(userId);

    const outcome = await unsubscribeSender(
      userId,
      { emailId: listMail.id },
      { alsoArchive: true, alsoBlock: { scope: "SENDER" }, source: "UI" },
    );

    if (!outcome.ok) throw new Error(`unsubscribe refused: ${outcome.code}`);
    expect(outcome.result.unsubscribe).toEqual({ method: "one-click", done: true });
    expect(outcome.result.archive).toMatchObject({ status: "DONE", requested: 2, succeeded: 2 });
    expect(outcome.result.block).toMatchObject({
      status: "BLOCKED",
      scope: "SENDER",
      mode: "SPAM",
    });
    // Every existing mail is in exactly one move, the archive; none is in a spam move.
    const moves = await prisma.mailActionItem.findMany({
      where: { userId, batch: { action: { not: "unsubscribe" } } },
      select: { providerMessageId: true, batch: { select: { action: true, senderBlockId: true } } },
    });
    expect(moves.map((item) => item.providerMessageId).sort()).toEqual(
      [listMail.gmailId, older.gmailId].sort(),
    );
    expect(moves.every((item) => item.batch.action === "archive")).toBe(true);
    expect(moves.every((item) => item.batch.senderBlockId === null)).toBe(true);
    expect(p.gmail).toHaveBeenCalledTimes(1);
    const blockRow = await prisma.senderBlock.findFirstOrThrow({ where: { userId } });
    expect(
      await prisma.mailActionBatch.count({ where: { userId, senderBlockId: blockRow.id } }),
    ).toBe(0);

    // A mail that arrives afterwards is the block's to move, once.
    const later = await mail(userId);
    expect(await enforceSenderBlockOnArrival(userId, arrival(later), "SILENT")).toBe("moved");
    const blockMoves = await prisma.mailActionItem.findMany({
      where: { userId, batch: { senderBlockId: blockRow.id } },
      select: { providerMessageId: true },
    });
    expect(blockMoves.map((item) => item.providerMessageId)).toEqual([later.gmailId]);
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
      keepAgain: true,
    });
    const after = await prisma.mailActionBatch.findUniqueOrThrow({ where: { id: day.id } });
    expect(after).toMatchObject({ status: "UNDONE", dayKey: null });
    expect(await prisma.mailActionItem.findMany({ where: { batchId: day.id } })).toEqual([
      expect.objectContaining({ status: "UNDONE", failureCode: null }),
    ]);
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
    expect(await enforceSenderBlockOnArrival(userId, arrival(row), "SILENT")).toBe("failed");
    const item = await prisma.mailActionItem.findFirstOrThrow({ where: { userId } });
    expect(item).toMatchObject({ status: "FAILED", failureCode: "NOT_CONNECTED" });

    retryOnlyFor(userId);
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

  it("moves concurrent arrivals of one block and day side by side, into one batch", async () => {
    const userId = await newUser();
    await block(userId);
    const rows = [await mail(userId), await mail(userId)];
    // Both moves are at the provider at once: neither waits on a claim the other holds.
    const bothAtProvider = barrier(2);
    p.gmail.mockImplementation(async () => {
      await bothAtProvider();
      return { success: true };
    });

    const outcomes = await Promise.all(
      rows.map((row) => enforceSenderBlockOnArrival(userId, arrival(row), "SILENT")),
    );

    expect(outcomes).toEqual(["moved", "moved"]);
    const batches = await prisma.mailActionBatch.findMany({ where: { userId } });
    expect(
      batches.map((b) => [b.source, b.status, b.requested, b.succeeded, b.failed, b.claimToken]),
    ).toEqual([["BLOCK", "DONE", 2, 2, 0, null]]);
    const items = await prisma.mailActionItem.findMany({ where: { userId } });
    expect(items.map((i) => [i.batchId, i.status])).toEqual([
      [batches[0].id, "DONE"],
      [batches[0].id, "DONE"],
    ]);
    expect(await prisma.emailMessage.count({ where: { userId } })).toBe(0);
  });

  it("a burst of arrivals of one block all move, each counted once", async () => {
    const userId = await newUser();
    await block(userId);
    const burst = 20;
    const rows = await Promise.all(Array.from({ length: burst }, () => mail(userId)));

    const outcomes = await Promise.all(
      rows.map((row) => enforceSenderBlockOnArrival(userId, arrival(row), "SILENT")),
    );

    expect(outcomes).toEqual(Array.from({ length: burst }, () => "moved"));
    expect(await prisma.mailActionBatch.findMany({ where: { userId } })).toEqual([
      expect.objectContaining({ status: "DONE", requested: burst, succeeded: burst, failed: 0 }),
    ]);
    expect(await prisma.mailActionItem.count({ where: { userId, status: "DONE" } })).toBe(burst);
    expect((await listSenderBlocks(userId))[0]).toMatchObject({ appliedCount: burst });
    expect(await prisma.emailMessage.count({ where: { userId } })).toBe(0);
  });

  it("one user's backlog takes at most five retries a tick; another user's due move still runs", async () => {
    const busy = await newUser();
    const other = await newUser();
    await block(busy);
    await block(other);
    p.gmail.mockImplementation(async () => ({ error: "Gmail not connected" }) as never);
    for (let i = 0; i < 7; i += 1) {
      await enforceSenderBlockOnArrival(busy, arrival(await mail(busy)), "SILENT");
    }
    // The other user's failure is the newest of all.
    await enforceSenderBlockOnArrival(other, arrival(await mail(other)), "SILENT");
    p.gmail.mockImplementation(async () => ({ success: true }));

    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", `${busy},${other}`);
    vi.stubEnv("SENDER_BLOCK_ENABLED", "cohort");
    expect(await retryBlockedMoves(new Date(Date.now() + 16 * MINUTE))).toBe(6);
    expect(await prisma.mailActionItem.count({ where: { userId: busy, status: "DONE" } })).toBe(5);
    expect(await prisma.mailActionItem.count({ where: { userId: other, status: "DONE" } })).toBe(1);
  });

  it("reads an interrupted arrival move back from the provider, never sends it again, and counts it once", async () => {
    const userId = await newUser();
    await block(userId);
    const row = await interruptedArrival(userId);
    expect(p.gmail).toHaveBeenCalledTimes(1);
    // The commit rolled back as one: item in flight, row still here, nothing counted.
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "IN_FLIGHT",
      failureCode: null,
    });
    expect(await prisma.emailMessage.count({ where: { id: row.id } })).toBe(1);
    expect(await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "DONE",
      requested: 0,
      succeeded: 0,
      failed: 0,
    });

    retryOnlyFor(userId);
    // Inside the stale window its run may still be alive: left alone.
    expect(await retryBlockedMoves(new Date(Date.now() + MINUTE))).toBe(0);
    expect(p.readLabels).not.toHaveBeenCalled();

    p.readLabels.mockImplementation(async () => ["SPAM"]);
    expect(await retryBlockedMoves(new Date(Date.now() + 16 * MINUTE))).toBe(1);
    expect(p.readLabels).toHaveBeenCalledWith(userId, row.gmailId, null);
    expect(p.gmail).toHaveBeenCalledTimes(1);
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "DONE",
      failureCode: null,
    });
    expect(await prisma.emailMessage.count({ where: { id: row.id } })).toBe(0);
    expect(await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "DONE",
      requested: 1,
      succeeded: 1,
      failed: 0,
    });
    expect((await listSenderBlocks(userId))[0]).toMatchObject({ appliedCount: 1 });
    expect(await suppressedProviderIds(userId, [row.gmailId])).toEqual(new Set([row.gmailId]));
    expect(await retryBlockedMoves(new Date(Date.now() + 40 * MINUTE))).toBe(0);
    expect(p.gmail).toHaveBeenCalledTimes(1);
  });

  it("closes an interrupted move the provider cannot confirm as uncertain, and never re-sends it", async () => {
    const userId = await newUser();
    await block(userId);
    const row = await interruptedArrival(userId);

    retryOnlyFor(userId);
    expect(await retryBlockedMoves(new Date(Date.now() + 16 * MINUTE))).toBe(0);
    expect(p.readLabels).toHaveBeenCalledTimes(1);
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "FAILED",
      failureCode: "RECOVERY_UNCERTAIN",
    });
    expect(await prisma.emailMessage.count({ where: { id: row.id } })).toBe(1);
    expect(await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "FAILED",
      requested: 1,
      succeeded: 0,
      failed: 1,
    });

    expect(await retryBlockedMoves(new Date(Date.now() + 40 * MINUTE))).toBe(0);
    expect(p.gmail).toHaveBeenCalledTimes(1);
    expect(p.readLabels).toHaveBeenCalledTimes(1);
  });

  it("a retry claim keeps the item's status: a retry that dies is resumed from the provider", async () => {
    const userId = await newUser();
    await block(userId);
    const row = await mail(userId);
    p.gmail.mockResolvedValueOnce({ error: "Gmail not connected" } as never);
    expect(await enforceSenderBlockOnArrival(userId, arrival(row), "SILENT")).toBe("failed");

    retryOnlyFor(userId);
    // The retry's move reaches the provider, then its commit dies.
    p.interruptCommit = true;
    expect(await retryBlockedMoves(new Date(Date.now() + 16 * MINUTE))).toBe(0);
    expect(p.gmail).toHaveBeenCalledTimes(2);
    // Still counted as the failure it was retried from.
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "IN_FLIGHT",
      failureCode: "NOT_CONNECTED",
    });
    expect(await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "FAILED",
      requested: 1,
      succeeded: 0,
      failed: 1,
    });

    // The recovery's own commit dies too: the item stays in flight, never re-sent.
    p.readLabels.mockImplementation(async () => ["SPAM"]);
    p.interruptCommit = true;
    expect(await retryBlockedMoves(new Date(Date.now() + 32 * MINUTE))).toBe(0);
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "IN_FLIGHT",
    });

    expect(await retryBlockedMoves(new Date(Date.now() + 48 * MINUTE))).toBe(1);
    expect(p.gmail).toHaveBeenCalledTimes(2);
    expect(p.readLabels).toHaveBeenCalledTimes(2);
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "DONE",
      failureCode: null,
    });
    expect(await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "DONE",
      requested: 1,
      succeeded: 1,
      failed: 0,
    });
  });

  it("reads back an interrupted move whose batch an undo detached, into the day's fresh batch", async () => {
    const userId = await newUser();
    await block(userId);
    const row = await interruptedArrival(userId);
    const day = await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } });
    // The undo has nothing it may restore (the item is in flight), and detaches the batch.
    expect(await undoMailBatch(userId, day.id)).toMatchObject({ kind: "done", restored: 0 });
    expect(await prisma.mailActionBatch.findUniqueOrThrow({ where: { id: day.id } })).toMatchObject(
      { status: "UNDONE", dayKey: null },
    );

    retryOnlyFor(userId);
    p.readLabels.mockImplementation(async () => ["SPAM"]);
    expect(await retryBlockedMoves(new Date(Date.now() + 16 * MINUTE))).toBe(1);
    expect(p.gmail).toHaveBeenCalledTimes(1);
    const fresh = await prisma.mailActionBatch.findFirstOrThrow({
      where: { userId, id: { not: day.id } },
    });
    expect(fresh).toMatchObject({ source: "BLOCK", status: "DONE", requested: 1, succeeded: 1 });
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      batchId: fresh.id,
      status: "DONE",
    });

    expect(await undoMailBatch(userId, fresh.id)).toMatchObject({ kind: "done", restored: 1 });
    expect(p.resync).toHaveBeenCalledWith(userId, row.gmailId, null, {
      restoreEmailId: row.id,
      keepAgain: true,
    });
  });

  it("the batch drain never claims or recovers a block's arrival batch", async () => {
    const userId = await newUser();
    await block(userId);
    await interruptedArrival(userId);
    await prisma.mailActionItem.updateMany({
      where: { userId },
      data: { updatedAt: new Date(Date.now() - 60 * MINUTE) },
    });
    const day = await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } });

    await resumeStaleBatches(userId);
    await drainBatch(userId, day.id);

    expect(p.readLabels).not.toHaveBeenCalled();
    expect(p.gmail).toHaveBeenCalledTimes(1);
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "IN_FLIGHT",
    });
    expect(await prisma.mailActionBatch.findUniqueOrThrow({ where: { id: day.id } })).toMatchObject(
      { status: "DONE", claimedAt: null, claimToken: null, requested: 0 },
    );
  });

  it("an undo that partly fails leaves the item UNDO_FAILED, and a second undo finishes it", async () => {
    const userId = await newUser();
    await block(userId);
    const row = await mail(userId);
    await enforceSenderBlockOnArrival(userId, arrival(row), "SILENT");
    const day = await prisma.mailActionBatch.findFirstOrThrow({ where: { userId } });

    p.gmail.mockResolvedValueOnce({ error: "Gmail not connected" } as never);
    expect(await undoMailBatch(userId, day.id)).toMatchObject({ kind: "done", restored: 0 });
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "UNDO_FAILED",
      failureCode: "NOT_CONNECTED",
    });
    expect(await prisma.mailActionBatch.findUniqueOrThrow({ where: { id: day.id } })).toMatchObject(
      { status: "PARTIAL", dayKey: null, undoneAt: null },
    );

    expect(await undoMailBatch(userId, day.id)).toMatchObject({ kind: "done", restored: 1 });
    expect(await prisma.mailActionItem.findFirstOrThrow({ where: { userId } })).toMatchObject({
      status: "UNDONE",
      failureCode: null,
    });
    expect(await prisma.mailActionBatch.findUniqueOrThrow({ where: { id: day.id } })).toMatchObject(
      { status: "UNDONE" },
    );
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

    // What the sheet promises: the mail that was here and the one that arrived.
    expect((await listSenderBlocks(userId))[0]).toMatchObject({ appliedCount: 1, restorable: 2 });
    await prisma.mailActionBatch.updateMany({
      where: { userId, dayKey: null },
      data: { undoExpiresAt: new Date(Date.now() - 1000) },
    });
    expect((await listSenderBlocks(userId))[0]).toMatchObject({ restorable: 1 });
    await prisma.mailActionBatch.updateMany({
      where: { userId },
      data: { undoExpiresAt: new Date(Date.now() + 60_000) },
    });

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

  it("mail restored by an unblock leaves the lane the block's pin gave it; other lanes stay", async () => {
    const userId = await newUser();
    const created = await block(userId);
    const lane = (sourceId: string, over: Record<string, unknown> = {}) =>
      prisma.attentionItem.create({
        data: {
          userId,
          source: "EMAIL",
          sourceId,
          type: "REPLY_NEEDED",
          title: "Deals",
          tier: "SILENT",
          tierReason: "Pinned — you set this sender to always SILENT",
          ...over,
        },
      });
    const [byPin, byJudge, byHand] = [await mail(userId), await mail(userId), await mail(userId)];
    await lane(byPin.id);
    await lane(byJudge.id, { tierReason: "Promotional / marketing" });
    await lane(byHand.id, { isManualOverride: true });
    for (const row of [byPin, byJudge, byHand]) {
      await enforceSenderBlockOnArrival(userId, arrival(row), "SILENT");
    }
    // A Gmail restore brings the row back under its old id (the resync is a fake here).
    const rows = [byPin, byJudge, byHand];
    p.resync.mockImplementationOnce(async () => {
      for (const { id, gmailId, from, fromAddress } of rows) {
        await prisma.emailMessage.upsert({
          where: { id },
          create: {
            id,
            userId,
            gmailId,
            from,
            fromAddress,
            to: "me@test.local",
            subject: "Deals",
            receivedAt: new Date(),
          },
          update: {},
        });
      }
      return {};
    });
    await removeSenderBlock(userId, created.block.id, { restoreMoved: true });
    const tierOf = async (sourceId: string) =>
      (await prisma.attentionItem.findFirstOrThrow({ where: { userId, sourceId } })).tier;
    await vi.waitFor(async () => expect(await tierOf(byPin.id)).toBe("QUEUE"));
    expect(await tierOf(byJudge.id)).toBe("SILENT");
    expect(await tierOf(byHand.id)).toBe("SILENT");
  });

  it("the preview warns about a customer and about an address many kinds of mail share", async () => {
    const userId = await newUser();
    const shop = await mail(userId);
    const bank = await mail(userId, { from: "Bank <noreply@bank.example>" });
    const buyer = await mail(userId, { from: "Minsu <minsu@customer.example>" });
    await prisma.emailMessage.update({
      where: { id: buyer.id },
      data: { subject: "배너 견적 부탁드립니다", body: "배너 500장 견적 부탁드립니다." },
    });
    const colleague = await mail(userId, { from: "Jina <jina@customer.example>" });
    const seen = async (emailId: string) => {
      const reply = await previewSenderBlock(userId, { emailId });
      if (!reply.ok) throw new Error(reply.refused);
      const { sender, domain, sharedAddress } = reply.preview;
      return [sender.customer, domain?.customer, sharedAddress];
    };
    expect(await seen(shop.id)).toEqual([false, false, false]);
    expect(await seen(bank.id)).toEqual([false, false, true]);
    expect(await seen(buyer.id)).toEqual([true, true, false]);
    expect(await seen(colleague.id)).toEqual([false, true, false]);
    await prisma.senderLabel.create({
      data: { userId, scope: "sender", value: SENDER, category: "customer" },
    });
    expect(await seen(shop.id)).toEqual([true, true, false]);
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

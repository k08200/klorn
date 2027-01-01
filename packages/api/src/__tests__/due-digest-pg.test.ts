import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of DUE_DIGEST (migration 20261217000000_commitment_action_receipt):
//   - a dated ask in received mail becomes an OPEN USER commitment, once;
//   - Done in Klorn on that mail resolves it, with a receipt;
//   - GET /api/commitments/due-soon lists only the user's own rows due within
//     24 h; "Already handled" needs the session, the owner and the right
//     account, writes the receipt first, and is undoable once, by the owner;
//   - the morning bundle: one per local day (the receipt's unique key), none
//     in quiet hours, none (and no receipt) when nothing is due;
//   - off: every route 404s, even with a session.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const push = vi.hoisted(() => ({
  sendPushNotification: vi.fn(async () => ({
    status: "sent" as string,
    reason: undefined as string | undefined,
    dispatchedAt: new Date(),
  })),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../notify/push.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendPushNotification: push.sendPushNotification,
}));
vi.mock("../websocket.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pushNotification: vi.fn(),
}));

import { registerDevice, signToken } from "../auth.js";
import { prisma } from "../db.js";
import { handleError } from "../error-handler.js";
import {
  changedFactRefs,
  resetAskSyncThrottleForTests,
  syncAskCommitments,
} from "../pim/ask-commitments.js";
import { maybeSendDueDigest, resetDueDigestMemoryForTests } from "../pim/due-digest.js";
import { resetDueStateThrottleForTests, resolveHandledInKlorn } from "../pim/due-soon.js";
import { registerApiRoutes } from "../register-api-routes.js";

const describePg = url ? describe : describe.skip;
const HOUR = 3_600_000;
const createdUsers: string[] = [];
let app: FastifyInstance;

interface Session {
  userId: string;
  token: string;
}

async function newUser(): Promise<Session> {
  const email = `due-${randomUUID()}@test.local`;
  const user = await prisma.user.create({ data: { email, name: "t", emailVerified: true } });
  createdUsers.push(user.id);
  const token = signToken({ userId: user.id, email });
  await registerDevice(user.id, token, { deviceType: "web" });
  return { userId: user.id, token };
}

function newMail(userId: string, over: Partial<Prisma.EmailMessageUncheckedCreateInput> = {}) {
  return prisma.emailMessage.create({
    data: {
      userId,
      gmailId: `g-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      from: "Sarah Kim <sarah@acme.example>",
      to: "me@test.local",
      subject: "Q4 deck",
      labels: ["INBOX"],
      receivedAt: new Date(Date.now() - 2 * HOUR),
      ...over,
    },
  });
}

function newCommitment(userId: string, over: Partial<Prisma.CommitmentUncheckedCreateInput> = {}) {
  return prisma.commitment.create({
    data: {
      userId,
      title: "Send the deck",
      owner: "USER",
      madeBy: "COUNTERPARTY",
      confidence: 0.6,
      sourceType: "EMAIL",
      dueAt: new Date(Date.now() + 5 * HOUR),
      dedupKey: `ask:${randomUUID()}`,
      ...over,
    },
  });
}

function call(
  session: Session | null,
  method: "GET" | "POST",
  path: string,
  payload?: Record<string, unknown>,
) {
  return app.inject({
    method,
    url: `/api/commitments/due-soon${path}`,
    headers: session ? { authorization: `Bearer ${session.token}` } : {},
    ...(payload ? { payload } : {}),
  });
}

beforeAll(async () => {
  if (!url) return;
  app = Fastify();
  app.setErrorHandler(handleError);
  await registerApiRoutes(app);
  await app.ready();
});

beforeEach(() => {
  process.env.DUE_DIGEST = "true";
  delete process.env.ROLLOUT_COHORT_USER_IDS;
  resetAskSyncThrottleForTests();
  resetDueStateThrottleForTests();
  resetDueDigestMemoryForTests();
  push.sendPushNotification.mockClear();
});

afterAll(async () => {
  if (!url) return;
  delete process.env.DUE_DIGEST;
  await app.close();
  await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
  await prisma.$disconnect();
});

describePg("DUE_DIGEST against real Postgres", () => {
  it("a dated ask becomes one OPEN USER commitment; a rerun adds nothing", async () => {
    const { userId } = await newUser();
    const mail = await newMail(userId);
    await prisma.attentionItem.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: mail.id,
        type: "REPLY_NEEDED",
        title: "Q4 deck",
        tier: "QUEUE",
      },
    });
    const due = new Date(Date.now() + 20 * HOUR);
    await prisma.attentionFacts.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: mail.id,
        factsVersion: 1,
        factsSource: "llm",
        extractedAt: new Date(),
        facts: {
          addressedTo: "me_direct",
          asks: [
            {
              kind: "provide",
              object: "send the Q4 deck",
              due: due.toISOString(),
              evidence: "Could you send the Q4 deck by tomorrow?",
            },
          ],
        },
        evidenceCheck: {},
      },
    });
    await syncAskCommitments(userId, new Date());
    await syncAskCommitments(userId, new Date());
    const rows = await prisma.commitment.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      owner: "USER",
      madeBy: "COUNTERPARTY",
      status: "OPEN",
      sourceId: mail.id,
      threadId: mail.threadId,
      title: "send the Q4 deck",
    });
    expect(rows[0].dueAt?.getTime()).toBe(due.getTime());
    expect(rows[0].confidence).toBeLessThan(0.5);
    // Its mirror stays out of the lanes: the mail already has its own card.
    const mirror = await prisma.attentionItem.findFirst({
      where: { userId, source: "COMMITMENT", sourceId: rows[0].id },
    });
    expect(mirror?.tier ?? "SILENT").toBe("SILENT");
  });

  it.each([
    "UTC",
    "Asia/Seoul",
    "America/New_York",
  ])("what changed is found by the same clock in a session at %s", async (zone) => {
    const { userId } = await newUser();
    const mail = await newMail(userId);
    const { updatedAt } = await prisma.attentionFacts.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: mail.id,
        factsVersion: 1,
        factsSource: "llm",
        extractedAt: new Date(),
        facts: {},
        evidenceCheck: {},
      },
    });
    const extractedSince = new Date(Date.now() - HOUR);
    const found = (since: Date) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('TimeZone', ${zone}, true)`;
        return tx.$queryRaw<unknown[]>(changedFactRefs(userId, extractedSince, since));
      });
    expect(await found(new Date(updatedAt.getTime() - 60_000))).toEqual([
      { sourceId: mail.id, updatedAt },
    ]);
    expect(await found(new Date(Date.now() + 60_000))).toEqual([]);
  });

  it("after the first pass only changed mail is read: a new lane, a new ask; once a day all of it", async () => {
    const { userId } = await newUser();
    const longAgo = new Date(Date.now() - 24 * HOUR);
    const ask = (object: string) => ({
      addressedTo: "me_direct",
      asks: [
        {
          kind: "provide",
          object,
          due: new Date(Date.now() + 20 * HOUR).toISOString(),
          evidence: `Could you ${object} by tomorrow?`,
        },
      ],
    });
    /** A mail read long ago: nothing of it was written since. */
    const readMail = async (object: string, tier: string) => {
      const mail = await newMail(userId);
      const item = await prisma.attentionItem.create({
        data: {
          userId,
          source: "EMAIL",
          sourceId: mail.id,
          type: "REPLY_NEEDED",
          title: object,
          tier,
        },
      });
      const facts = await prisma.attentionFacts.create({
        data: {
          userId,
          source: "EMAIL",
          sourceId: mail.id,
          factsVersion: 1,
          factsSource: "llm",
          extractedAt: new Date(),
          facts: ask(object),
          evidenceCheck: {},
        },
      });
      await prisma.$executeRaw`UPDATE "EmailMessage" SET "updatedAt" = ${longAgo} WHERE "id" = ${mail.id}`;
      await prisma.$executeRaw`UPDATE "AttentionItem" SET "updatedAt" = ${longAgo} WHERE "id" = ${item.id}`;
      await prisma.$executeRaw`UPDATE "AttentionFacts" SET "updatedAt" = ${longAgo} WHERE "id" = ${facts.id}`;
      return { item, facts };
    };
    const titles = async () =>
      (await prisma.commitment.findMany({ where: { userId } })).map((row) => row.title).sort();

    await readMail("send the plan", "QUEUE");
    const silent = await readMail("send the price list", "SILENT");
    expect(await syncAskCommitments(userId)).toBe(1);
    expect(await titles()).toEqual(["send the plan"]);

    // Nothing changed: no mail is read, so a row that is gone is not missed.
    await prisma.commitment.deleteMany({ where: { userId } });
    expect(await syncAskCommitments(userId)).toBe(0);
    // Nor after the server has started again: when it last looked is stored.
    resetAskSyncThrottleForTests();
    expect(await syncAskCommitments(userId)).toBe(0);

    // The user moves the silent mail up: only its item was written.
    await prisma.attentionItem.update({ where: { id: silent.item.id }, data: { tier: "QUEUE" } });
    expect(await syncAskCommitments(userId)).toBe(1);
    expect(await titles()).toEqual(["send the price list"]);

    // The mail is read again and asks for something else, while the server is down.
    resetAskSyncThrottleForTests();
    await prisma.attentionFacts.update({
      where: { id: silent.facts.id },
      data: { facts: ask("send the contract") },
    });
    expect(await syncAskCommitments(userId)).toBe(1);
    expect(await titles()).toEqual(["send the contract", "send the price list"]);

    // A day later everything is looked at once more.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * HOUR);
    try {
      expect(
        await syncAskCommitments(userId, new Date(clock.getMockImplementation()?.() ?? 0)),
      ).toBe(1);
    } finally {
      clock.mockRestore();
    }
    expect(await titles()).toContain("send the plan");
  });

  it("Done or archive on the mail resolves its asked row, with a receipt; age-out, repair, Later and the user's own promise do not", async () => {
    const { userId } = await newUser();
    const cases = [
      { key: "done", status: "DISMISSED", reason: null, closes: true },
      { key: "archived", status: "RESOLVED", reason: null, closes: true },
      { key: "acted", status: "RESOLVED", reason: "aging:acted", closes: true },
      { key: "aged", status: "RESOLVED", reason: "aging:queue", closes: false },
      { key: "later", status: "SNOOZED", reason: null, closes: false },
      { key: "repaired", status: "RESOLVED", reason: null, closes: false },
      { key: "promise", status: "RESOLVED", reason: null, closes: false },
    ] as const;
    const ids = new Map<string, string>();
    for (const c of cases) {
      const mail = await newMail(
        userId,
        c.key === "repaired" ? { gmailId: `imap:me@x.example:INBOX:7#uv123.${Date.now()}` } : {},
      );
      const row = await newCommitment(userId, {
        sourceId: mail.id,
        ...(c.key === "promise"
          ? { madeBy: "USER", dedupKey: `reply:primary:s-${randomUUID()}:h` }
          : {}),
      });
      ids.set(c.key, row.id);
      await prisma.attentionItem.create({
        data: {
          userId,
          source: "EMAIL",
          sourceId: mail.id,
          type: "REPLY_NEEDED",
          title: c.key,
          tier: "QUEUE",
          status: c.status,
          resolvedReason: c.reason,
        },
      });
    }
    expect(await resolveHandledInKlorn(userId, new Date())).toBe(3);
    for (const c of cases) {
      const row = await prisma.commitment.findUniqueOrThrow({ where: { id: ids.get(c.key) } });
      expect([c.key, row.status]).toEqual([c.key, c.closes ? "DONE" : "OPEN"]);
    }
    const receipts = await prisma.commitmentActionReceipt.findMany({ where: { userId } });
    expect(receipts).toHaveLength(3);
    for (const r of receipts) {
      expect(r).toMatchObject({ action: "commitment_resolved_in_klorn", approvedBy: userId });
    }
    expect(new Set(receipts.flatMap((r) => r.commitmentIds))).toEqual(
      new Set(["done", "archived", "acted"].map((k) => ids.get(k))),
    );
  });

  it("GET lists the user's own due-soon rows only", async () => {
    const me = await newUser();
    const other = await newUser();
    const mine = await newCommitment(me.userId);
    await newCommitment(me.userId, { dueAt: new Date(Date.now() + 40 * HOUR) });
    await newCommitment(me.userId, { owner: "COUNTERPARTY" });
    await newCommitment(other.userId);
    const res = await call(me, "GET", "/");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: { id: string; dueBucket: string }[]; timeZone: string };
    expect(body.items.map((i) => i.id)).toEqual([mine.id]);
    expect(body.timeZone).toBe("Asia/Seoul");
  });

  it("no session: 401; flag off: 404 even with one; cohort: only the cohort", async () => {
    const me = await newUser();
    const row = await newCommitment(me.userId);
    expect((await call(null, "GET", "/")).statusCode).toBe(401);
    process.env.DUE_DIGEST = "false";
    expect((await call(me, "GET", "/")).statusCode).toBe(404);
    expect((await call(me, "POST", `/${row.id}/handled`, {})).statusCode).toBe(404);
    process.env.DUE_DIGEST = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    expect((await call(me, "GET", "/")).statusCode).toBe(404);
    process.env.ROLLOUT_COHORT_USER_IDS = me.userId;
    expect((await call(me, "GET", "/")).statusCode).toBe(200);
    expect(await prisma.commitment.findUnique({ where: { id: row.id } })).toMatchObject({
      status: "OPEN",
    });
  });

  it("Already handled: owner and account checked, receipt first, undo once", async () => {
    const me = await newUser();
    const other = await newUser();
    const account = await prisma.linkedInboxAccount.create({
      data: { userId: me.userId, provider: "GOOGLE", email: `acct-${randomUUID()}@test.local` },
    });
    const mail = await newMail(me.userId, { linkedInboxAccountId: account.id });
    const row = await newCommitment(me.userId, { sourceId: mail.id, threadId: mail.threadId });

    // Another user, and the wrong account, see nothing and change nothing.
    expect((await call(other, "POST", `/${row.id}/handled`, {})).statusCode).toBe(404);
    expect(
      (await call(me, "POST", `/${row.id}/handled`, { linkedInboxAccountId: "acct-other" }))
        .statusCode,
    ).toBe(404);
    expect(await prisma.commitmentActionReceipt.count({ where: { userId: me.userId } })).toBe(0);

    const res = await call(me, "POST", `/${row.id}/handled`, { linkedInboxAccountId: account.id });
    expect(res.statusCode).toBe(200);
    const handled = res.json() as { status: string; receiptId: string; undoUntil: string };
    expect(handled.status).toBe("DONE");
    const receipt = await prisma.commitmentActionReceipt.findUniqueOrThrow({
      where: { id: handled.receiptId },
    });
    expect(receipt).toMatchObject({
      action: "commitment_mark_handled",
      target: row.id,
      linkedInboxAccountId: account.id,
      approvedBy: me.userId,
      v: "v1",
    });
    expect(receipt.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    // Gone from the list and the bundle.
    const list = (await call(me, "GET", "/")).json() as { items: unknown[] };
    expect(list.items).toEqual([]);
    expect((await call(me, "POST", `/${row.id}/handled`, {})).statusCode).toBe(409);

    // Undo: never by another user; once by the owner.
    expect((await call(other, "POST", `/receipts/${receipt.id}/undo`)).statusCode).toBe(404);
    const undo = await call(me, "POST", `/receipts/${receipt.id}/undo`);
    expect(undo.statusCode).toBe(200);
    expect(undo.json()).toMatchObject({ id: row.id, status: "OPEN" });
    expect(await prisma.commitment.findUnique({ where: { id: row.id } })).toMatchObject({
      status: "OPEN",
      completedAt: null,
    });
    const again = await call(me, "POST", `/receipts/${receipt.id}/undo`);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "ALREADY_UNDONE" });
    const actions = await prisma.commitmentActionReceipt.findMany({
      where: { userId: me.userId },
      orderBy: { createdAt: "asc" },
      select: { action: true, undoneAt: true },
    });
    expect(actions.map((a) => a.action)).toEqual([
      "commitment_mark_handled",
      "commitment_undo_handled",
    ]);
    expect(actions[0].undoneAt).not.toBeNull();
  });

  it("undo after the window is refused, and the row stays DONE", async () => {
    const me = await newUser();
    const row = await newCommitment(me.userId);
    const res = await call(me, "POST", `/${row.id}/handled`, {});
    const { receiptId } = res.json() as { receiptId: string };
    await prisma.commitmentActionReceipt.update({
      where: { id: receiptId },
      data: { approvedAt: new Date(Date.now() - 2 * HOUR) },
    });
    const undo = await call(me, "POST", `/receipts/${receiptId}/undo`);
    expect(undo.statusCode).toBe(409);
    expect(undo.json()).toMatchObject({ code: "UNDO_EXPIRED" });
    expect((await prisma.commitment.findUnique({ where: { id: row.id } }))?.status).toBe("DONE");
  });

  describe("the morning bundle", () => {
    // 2026-12-16 01:30 UTC = 10:30 in Seoul (inside 9–12).
    const MORNING = new Date("2026-12-16T01:30:00.000Z");
    const due = (h: number) => new Date(MORNING.getTime() + h * HOUR);
    // Made two days before MORNING, not at the real clock: an ask made more than
    // 24 hours after its deadline is one the user never owed, and stays unlisted.
    const newOwed = (userId: string, over: Parameters<typeof newCommitment>[1]) =>
      newCommitment(userId, { createdAt: due(-48), ...over });

    it("sends one bundle naming what is due, with a receipt; once per local day", async () => {
      const { userId } = await newUser();
      await newOwed(userId, { title: "Send the deck", dueAt: due(5) });
      await newOwed(userId, { title: "Pay the invoice", dueAt: due(-30) });
      await newOwed(userId, { title: "Far away", dueAt: due(72) });
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", MORNING)).toBe("sent");
      expect(push.sendPushNotification).toHaveBeenCalledTimes(1);
      const [, payload, category, opts] = push.sendPushNotification.mock.calls[0] as unknown as [
        string,
        { title: string; body: string; url: string },
        string,
        { bucket: string },
      ];
      expect(category).toBe("task_due");
      expect(opts).toEqual({ bucket: "ambient" });
      expect(payload.title).toBe("2 items due soon");
      expect(payload.body).toBe("Today · Send the deck, Overdue · Pay the invoice");
      const receipts = await prisma.commitmentActionReceipt.findMany({ where: { userId } });
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        action: "due_digest_send",
        dedupeKey: "due-digest:2026-12-16",
        outcome: "sent",
        approvedBy: "klorn",
      });
      expect(receipts[0].commitmentIds).toHaveLength(2);
      const bell = await prisma.notification.findMany({ where: { userId } });
      expect(bell).toHaveLength(1);
      expect(bell[0]).toMatchObject({ type: "due_digest", link: "/today#due-soon" });

      // Later the same morning: nothing new.
      resetDueStateThrottleForTests();
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", due(1))).toBe("already_sent");
      expect(push.sendPushNotification).toHaveBeenCalledTimes(1);
    });

    it("a concurrent second claim for the same day loses on the unique key", async () => {
      const { userId } = await newUser();
      await newOwed(userId, { dueAt: due(5) });
      const [a, b] = await Promise.all([
        maybeSendDueDigest(userId, "Asia/Seoul", MORNING),
        maybeSendDueDigest(userId, "Asia/Seoul", MORNING),
      ]);
      expect([a, b].sort()).toEqual(["already_sent", "sent"]);
      expect(push.sendPushNotification).toHaveBeenCalledTimes(1);
    });

    it("nothing due: no push, no receipt, no bell", async () => {
      const { userId } = await newUser();
      await newOwed(userId, { dueAt: due(72) });
      await newOwed(userId, { dueAt: due(2), completionSuggestedAt: due(-1) });
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", MORNING)).toBe("empty");
      expect(push.sendPushNotification).not.toHaveBeenCalled();
      expect(await prisma.commitmentActionReceipt.count({ where: { userId } })).toBe(0);
      expect(await prisma.notification.count({ where: { userId } })).toBe(0);
    });

    it("quiet hours and the early morning hold it; the user's own zone decides", async () => {
      const { userId } = await newUser();
      await newOwed(userId, { dueAt: due(5) });
      await prisma.automationConfig.create({
        data: { userId, timezone: "Asia/Seoul", quietHoursStart: "09:00", quietHoursEnd: "11:00" },
      });
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", MORNING)).toBe("not_due");
      // 01:30 UTC is 17:30 the day before in Los Angeles: not the morning there.
      expect(await maybeSendDueDigest(userId, "America/Los_Angeles", MORNING)).toBe("not_due");
      expect(push.sendPushNotification).not.toHaveBeenCalled();
      expect(await prisma.commitmentActionReceipt.count({ where: { userId } })).toBe(0);
    });

    it("refused by the rate limit: held, and the day's key is given back", async () => {
      const { userId } = await newUser();
      await newOwed(userId, { dueAt: due(5) });
      push.sendPushNotification.mockResolvedValueOnce({
        status: "skipped",
        reason: "rate_limited",
        dispatchedAt: new Date(),
      });
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", MORNING)).toBe("held");
      const [receipt] = await prisma.commitmentActionReceipt.findMany({ where: { userId } });
      expect(receipt).toMatchObject({ outcome: "skipped:rate_limited", dedupeKey: null });
      resetDueStateThrottleForTests();
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", due(0.5))).toBe("sent");
    });

    it("flag off: nothing is read or sent", async () => {
      process.env.DUE_DIGEST = "false";
      const { userId } = await newUser();
      await newOwed(userId, { dueAt: due(5) });
      expect(await maybeSendDueDigest(userId, "Asia/Seoul", MORNING)).toBe("off");
      expect(push.sendPushNotification).not.toHaveBeenCalled();
    });
  });
});

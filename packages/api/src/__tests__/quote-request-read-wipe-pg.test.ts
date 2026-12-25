import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real-Postgres proof that a data wipe or an account deletion ends the model
// read of quote requests (mail/quote-request-model-queue.ts), and that old
// answers go for users who never come back. Skipped unless KLORN_TEST_PG_URL
// points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));

import { prisma } from "../db.js";
import { CLOSED_EVENT, logCustomerReplyClosed } from "../mail/customer-reply-closed-log.js";
import {
  loadModelReads,
  MODEL_READ_EVENT,
  MODEL_READ_KEEP_DAYS,
  modelReadRequestIds,
  queueModelReads,
  resetQuoteRequestModelReads,
} from "../mail/quote-request-model-queue.js";
import { QUOTE_REQUEST_MODEL_READ_FLAG } from "../mail/quote-request-model-read.js";
import { deleteExpiredModelReads } from "../mail/quote-request-read-retention.js";
import { writeUnlessWiped } from "../privacy/account-write-check.js";
import { deleteUserAndAllData, purgeAllUserData } from "../user-deletion.js";
import { runAsNewWork } from "../work-context.js";

const describePg = url ? describe : describe.skip;
const created: string[] = [];
const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function newUser(): Promise<string> {
  const user = await prisma.user.create({ data: { email: `read-${randomUUID()}@example.com` } });
  created.push(user.id);
  return user.id;
}
const rows = (userId: string) =>
  prisma.analyticsEvent.count({ where: { userId, event: MODEL_READ_EVENT } });
const mails = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `mail-${i}`,
    from: "Pat <pat@example.com>",
    subject: "Fence",
    body: "What would sensible look like?",
    snippet: null,
  }));

/** A model whose calls wait to be answered one by one. */
function heldModel() {
  const waiting: Array<() => void> = [];
  const complete = vi.fn(
    () =>
      new Promise((resolve) => {
        waiting.push(() =>
          resolve({
            choices: [
              {
                message: {
                  content:
                    '{"sender": "customer", "request": true, "sentence": "What would sensible look like?"}',
                },
              },
            ],
          }),
        );
      }),
  );
  return { complete, answerNext: () => waiting.shift()?.() };
}
async function startReading(userId: string, n = 5) {
  const model = heldModel();
  resetQuoteRequestModelReads(model.complete as never);
  await loadModelReads(userId);
  runAsNewWork(() => queueModelReads(userId, mails(n)));
  await vi.waitFor(() => expect(model.complete).toHaveBeenCalledTimes(1));
  return model;
}

beforeEach(() => vi.stubEnv(QUOTE_REQUEST_MODEL_READ_FLAG, "true"));
afterEach(() => {
  resetQuoteRequestModelReads();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describePg("the model read and a data wipe", () => {
  it("keeps answers while nothing is wiped", async () => {
    const userId = await newUser();
    const model = await startReading(userId, 1);
    model.answerNext();
    await vi.waitFor(async () => expect(await rows(userId)).toBe(1));
  });

  it.each([
    ["a data wipe", purgeAllUserData],
    ["an account deletion", deleteUserAndAllData],
  ])("reads and writes nothing more after %s", async (_name, remove) => {
    const userId = await newUser();
    const model = await startReading(userId);
    await remove(userId);
    model.answerNext();
    await pause();
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(modelReadRequestIds(userId)).toEqual([]);
    expect(await rows(userId)).toBe(0);
  });

  it("notices a wipe served by another instance, before the next write and read", async () => {
    const userId = await newUser();
    const model = await startReading(userId);
    // The record alone: this process is told nothing.
    await prisma.dataWipe.create({ data: { userId, requestedAt: new Date() } });
    model.answerNext();
    await pause();
    expect(await rows(userId)).toBe(0);
    expect(model.complete).toHaveBeenCalledTimes(1);

    // Nor does mail queued from then on reach the model while the wipe is pending.
    await loadModelReads(userId);
    runAsNewWork(() => queueModelReads(userId, mails(2)));
    await pause();
    expect(model.complete).toHaveBeenCalledTimes(1);
  });

  it("waits for a wipe that holds the account row, and then writes nothing", async () => {
    const userId = await newUser();
    let wrote: Promise<boolean> | undefined;
    const write = vi.fn(async () => undefined);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      wrote = writeUnlessWiped(userId, new Date(), write);
      await pause(150);
      expect(write).not.toHaveBeenCalled();
      await tx.dataWipe.create({ data: { userId, requestedAt: new Date() } });
    });
    expect(await wrote).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});

describePg("the reasons requests left Today", () => {
  const reasons = (userId: string) =>
    prisma.analyticsEvent.findMany({
      where: { userId, event: CLOSED_EVENT },
      select: { meta: true },
    });
  it.each([
    ["a data wipe", purgeAllUserData],
    ["an account deletion", deleteUserAndAllData],
  ])("go with %s, and none is written by work begun before it", async (_name, remove) => {
    const userId = await newUser();
    await runAsNewWork(async () => {
      await logCustomerReplyClosed(userId, [{ id: "mail-1" }], () => "by-hand");
      expect(await reasons(userId)).toEqual([{ meta: { emailId: "mail-1", by: "by-hand" } }]);
      await remove(userId);
      await logCustomerReplyClosed(userId, [{ id: "mail-2" }], () => "by-hand");
    });
    expect(await reasons(userId)).toEqual([]);
  });
});

describePg("old answers", () => {
  it("go for a user who never loads Today again, and only those", async () => {
    const userId = await newUser();
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    await prisma.analyticsEvent.createMany({
      data: [
        ...Array.from({ length: 5 }, () => ({
          userId,
          event: MODEL_READ_EVENT,
          createdAt: daysAgo(MODEL_READ_KEEP_DAYS + 1),
        })),
        { userId, event: MODEL_READ_EVENT, createdAt: daysAgo(MODEL_READ_KEEP_DAYS - 1) },
        { userId, event: "app_open", createdAt: daysAgo(MODEL_READ_KEEP_DAYS + 1) },
      ],
    });
    const closed = await prisma.analyticsEvent.create({
      data: { userId, event: CLOSED_EVENT, createdAt: daysAgo(MODEL_READ_KEEP_DAYS + 1) },
    });
    expect(await deleteExpiredModelReads(new Date(), 2)).toBeGreaterThanOrEqual(6);
    expect(await prisma.analyticsEvent.findUnique({ where: { id: closed.id } })).toBeNull();
    expect(await rows(userId)).toBe(1);
    expect(await prisma.analyticsEvent.count({ where: { userId } })).toBe(2);
  });
});

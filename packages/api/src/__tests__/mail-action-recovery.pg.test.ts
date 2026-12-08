import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { RunOutcome, RunTarget } from "../mail/mail-action-runners.js";

// Use the migrated CI database. A fault at the end of the first real
// transaction rolls back the outcome, local email deletion, and attention
// update, while the simulated provider move stays committed.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

const m = vi.hoisted(() => ({
  interruptCommit: true,
  moved: new Set<string>(),
  mutate: vi.fn(),
  capture: vi.fn(),
}));

vi.mock("../mail/mail-action-runners.js", () => ({ runProviderStep: m.mutate }));
vi.mock("../mail/gmail-label-actions.js", () => ({
  readGmailLabels: async (_userId: string, id: string) => (m.moved.has(id) ? [] : ["INBOX"]),
}));
vi.mock("../mail/providers/imap-moved.js", () => ({ findMove: vi.fn() }));
vi.mock("../mail/providers/outlook.js", () => ({ outlookActionAtDestination: vi.fn() }));
vi.mock("../judge/user-outcome.js", () => ({ noteEmailOutcomes: vi.fn() }));
vi.mock("../report-db-failure.js", () => ({
  logDbFailure: vi.fn(),
  captureDbFailure: m.capture,
}));
vi.mock("../judge/attention-resolve.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../judge/attention-resolve.js")>();
  return {
    async resolveAttentionForEmails(...args: Parameters<typeof actual.resolveAttentionForEmails>) {
      await actual.resolveAttentionForEmails(...args);
      if (m.interruptCommit) {
        m.interruptCommit = false;
        throw new Error("worker disconnected before the transaction committed");
      }
    },
  };
});

const describePg = url ? describe : describe.skip;

describePg("mail action restart recovery (PostgreSQL)", () => {
  const clients: PrismaClient[] = [];
  let fixtureUser: string | undefined;

  afterAll(async () => {
    try {
      if (fixtureUser) await clients[0].user.delete({ where: { id: fixtureUser } });
    } finally {
      await Promise.all(clients.map((client) => client.$disconnect()));
    }
  });

  it("rolls back the local transaction and recovers the completed provider move without sending it again", async () => {
    const { prisma } = await import("../db.js");
    clients.push(prisma);
    const { drainBatch, STALE_CLAIM_MS } = await import("../mail/mail-action-drain.js");
    const { createBatch } = await import("../mail/mail-action-ledger.js");
    const user = await prisma.user.create({
      data: { email: `recovery-${randomUUID()}@test.local` },
    });
    fixtureUser = user.id;
    const email = await prisma.emailMessage.create({
      data: {
        userId: user.id,
        gmailId: `gm-${randomUUID()}`,
        from: "provider-recovery@test.local",
        to: user.email,
        subject: "Mail action recovery fixture",
        labels: ["INBOX"],
        receivedAt: new Date(),
      },
    });
    const attention = await prisma.attentionItem.create({
      data: {
        userId: user.id,
        source: "EMAIL",
        sourceId: email.id,
        type: "REPLY_NEEDED",
        title: email.subject,
      },
    });
    const batchId = await createBatch({
      userId: user.id,
      action: "archive",
      source: "UI",
      claimToken: null,
      targets: [
        {
          emailId: email.id,
          providerMessageId: email.gmailId,
          linkedInboxAccountId: null,
          provider: "GOOGLE",
          priorTier: "QUEUE",
        },
      ],
    });
    m.mutate.mockImplementation(
      async (_userId: string, _step: string, targets: RunTarget[]) =>
        new Map<string, RunOutcome>(
          targets.map((target) => {
            m.moved.add(target.providerMessageId);
            return [target.emailId, { ok: true }];
          }),
        ),
    );

    await drainBatch(user.id, batchId);

    expect(m.moved.has(email.gmailId)).toBe(true);
    expect(m.capture).toHaveBeenCalled();
    expect(await prisma.mailActionItem.findFirst({ where: { batchId } })).toMatchObject({
      status: "IN_FLIGHT",
    });
    expect(await prisma.emailMessage.count({ where: { id: email.id } })).toBe(1);
    expect(await prisma.attentionItem.findUnique({ where: { id: attention.id } })).toMatchObject({
      status: "OPEN",
    });

    await prisma.mailActionBatch.update({
      where: { id: batchId },
      data: { claimedAt: new Date(Date.now() - STALE_CLAIM_MS - 60_000) },
    });
    vi.resetModules();
    const { prisma: restartedDb } = await import("../db.js");
    clients.push(restartedDb);
    const { resumeStaleBatches } = await import("../mail/mail-action-drain.js");
    await resumeStaleBatches(user.id);

    expect(m.mutate).toHaveBeenCalledTimes(1);
    expect(await restartedDb.mailActionItem.findFirst({ where: { batchId } })).toMatchObject({
      status: "DONE",
      failureCode: null,
    });
    expect(await restartedDb.mailActionBatch.findUnique({ where: { id: batchId } })).toMatchObject({
      status: "DONE",
      succeeded: 1,
      failed: 0,
      claimToken: null,
    });
    expect(await restartedDb.emailMessage.count({ where: { id: email.id } })).toBe(0);
    expect(
      await restartedDb.attentionItem.findUnique({ where: { id: attention.id } }),
    ).toMatchObject({ status: "RESOLVED" });
  });
});

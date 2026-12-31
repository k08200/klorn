import { beforeEach, describe, expect, it, vi } from "vitest";

/** A mail cut off mid-send and its receipt say the same, and both or neither. */
interface Write {
  table: "heldSend" | "sendReceipt";
  where: { status: string; updatedAt?: { lt: Date }; createdAt?: { lt: Date } };
  data: Record<string, unknown>;
}
const db = vi.hoisted(() => ({ together: [] as unknown[][], alone: 0 }));
vi.mock("../db.js", () => {
  const table = (name: string) => ({
    // Like Prisma's: nothing is written until it is awaited or handed to $transaction.
    updateMany: (args: object) => ({
      write: { table: name, ...args },
      // biome-ignore lint/suspicious/noThenProperty: a lazy query, as Prisma returns it
      then: (done: (r: { count: number }) => void) => {
        db.alone += 1;
        done({ count: 0 });
      },
    }),
    findMany: async () => [],
  });
  const prisma = {
    heldSend: table("heldSend"),
    sendReceipt: table("sendReceipt"),
    actionOutbox: table("actionOutbox"),
    $transaction: async (queries: { write: unknown }[]) => {
      db.together.push(queries.map((query) => query.write));
      return queries.map(() => ({ count: 1 }));
    },
  };
  return { prisma, db: prisma };
});

const { settleStaleSending } = await import("../mail/send-queue.js");
const NOW = new Date("2026-12-31T12:00:00Z");
const FIVE_MINUTES_AGO = new Date("2026-12-31T11:55:00Z");

describe("a mail cut off mid-send", () => {
  beforeEach(() => {
    db.together = [];
    db.alone = 0;
  });

  it("is settled together with its receipt: outcome unknown", async () => {
    await settleStaleSending(NOW);
    expect(db.alone).toBe(0);
    expect(db.together).toHaveLength(1);
    const [held, receipt] = db.together[0] as Write[];
    expect(held).toMatchObject({
      table: "heldSend",
      where: { status: "SENDING", updatedAt: { lt: FIVE_MINUTES_AGO } },
      data: { status: "FAILED", errorCode: "OUTCOME_UNKNOWN", completedAt: NOW },
    });
    // Only what is still open, and not a send that may still be running.
    expect(receipt).toEqual({
      table: "sendReceipt",
      where: { status: "PENDING", createdAt: { lt: FIVE_MINUTES_AGO } },
      data: { status: "UNKNOWN", completedAt: NOW },
    });
  });
});

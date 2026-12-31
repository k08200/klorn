import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

// Cut-off sends and their receipts on real Postgres.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { prisma } = await import("../db.js");
const { settleStaleSending } = await import("../mail/send-queue.js");
const { settleSendReceipt } = await import("../mail/send-receipt.js");
const describePg = url ? describe : describe.skip;
// It works off every held mail in the database.
lockHeldSends(url, "alone");
const MINUTE = 60_000;

describePg("receipts of cut-off sends", () => {
  let userId = "";
  beforeAll(async () => {
    const email = `cut-${randomUUID()}@test.local`;
    userId = (await prisma.user.create({ data: { email } })).id;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  const receipt = async (status: string, minutesAgo: number) =>
    (
      await prisma.sendReceipt.create({
        data: {
          userId,
          route: "send",
          action: "send_email",
          payloadHash: randomUUID(),
          receipt: {},
          inbox: "primary",
          status,
          createdAt: new Date(Date.now() - minutesAgo * MINUTE),
        },
      })
    ).id;
  const statusOf = async (id: string) =>
    (await prisma.sendReceipt.findUniqueOrThrow({ where: { id } })).status;

  it("says UNKNOWN for the cut-off one and for older ones, and leaves the rest", async () => {
    const held = await prisma.heldSend.create({
      data: {
        userId,
        kind: "send",
        payload: {},
        status: "SENDING",
        sendAt: new Date(),
        updatedAt: new Date(Date.now() - 6 * MINUTE),
      },
    });
    const cutOff = await receipt("PENDING", 6);
    const old = await receipt("PENDING", 3 * 24 * 60);
    const leaving = await receipt("PENDING", 1);
    const sent = await receipt("SENT", 6);
    const refused = await receipt("REFUSED", 6);

    await settleStaleSending(new Date());

    const after = await prisma.heldSend.findUniqueOrThrow({ where: { id: held.id } });
    expect(after).toMatchObject({ status: "FAILED", errorCode: "OUTCOME_UNKNOWN" });
    expect(await Promise.all([cutOff, old, leaving, sent, refused].map(statusOf))).toEqual([
      "UNKNOWN",
      "UNKNOWN",
      "PENDING",
      "SENT",
      "REFUSED",
    ]);

    // The cut-off one was only slow: its answer arrives after the sweep.
    const late = { id: cutOff, receipt: {} } as never;
    await settleSendReceipt(late, userId, { status: "REFUSED" });
    expect(await statusOf(cutOff)).toBe("UNKNOWN");
    await settleSendReceipt(late, userId, { status: "SENT" });
    expect(await statusOf(cutOff)).toBe("SENT");
  });
});

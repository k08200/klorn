import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

// A mail held in the old process at the moment of a hand-over, on real Postgres:
// the old one drops its timer, the new one reads the row and sends it at its own
// time, once. Two processes are two copies of the modules on one database.
// Skipped unless KLORN_TEST_PG_URL is set (see mail-v3-pg.test.ts).
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
const sends = vi.hoisted(() => ({ newMessage: vi.fn() }));
vi.mock("../mail/manual-send.js", () => ({
  sendNewMessage: sends.newMessage,
  sendComposedMessage: vi.fn(),
  reloadAnsweredEmail: vi.fn(async () => null),
}));

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "alone");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function newProcess(role: "live" | "standby") {
  vi.resetModules();
  const roles = await import("../handover/role.js");
  const queue = await import("../mail/send-queue.js");
  const { prisma } = await import("../db.js");
  roles.manageRole(role);
  return { ...queue, setRole: roles.setRole, prisma };
}
type Process = Awaited<ReturnType<typeof newProcess>>;

let old: Process;
let next: Process;
let userId = "";

beforeAll(async () => {
  if (!url) return;
  old = await newProcess("live");
  next = await newProcess("standby");
  const user = await old.prisma.user.create({ data: { email: `ho-${randomUUID()}@test.local` } });
  userId = user.id;
});
beforeEach(() => {
  sends.newMessage.mockReset();
  sends.newMessage.mockResolvedValue({
    kind: "sent",
    response: { success: true, messageId: "m-1" },
  });
  old?.setRole("live");
  next?.setRole("standby");
});
afterEach(() => {
  old?.stopSendQueue();
  next?.stopSendQueue();
});
afterAll(async () => {
  if (!url) return;
  await old.prisma.user.deleteMany({ where: { id: userId } });
  await old.prisma.$disconnect();
  await next.prisma.$disconnect();
});

const hold = (from: Process, delaySeconds: number) =>
  from.holdSend({
    userId,
    kind: "send",
    linkedInboxAccountId: null,
    payload: { to: "a@example.com", subject: "Hello", body: "Hi" } as never,
    delaySeconds,
  });

function handOver() {
  old.setRole("stopping");
  old.stopSendQueue();
  old.setRole("stopped");
  next.setRole("live");
  next.startSendQueue({ keepUndoTimes: true });
}

describePg("held mail across a hand-over", () => {
  it("leaves once, from the new process, and not before its undo time is over", async () => {
    const held = await hold(old, 2);
    handOver();
    await wait(800);
    expect(sends.newMessage).not.toHaveBeenCalled();
    await wait(2_200);
    expect(sends.newMessage).toHaveBeenCalledTimes(1);
    const row = await next.prisma.heldSend.findUnique({ where: { id: held.outboxId } });
    expect(row?.status).toBe("SENT");
  }, 15_000);

  it("can still be taken back after the hand-over, through either process", async () => {
    const held = await hold(old, 2);
    handOver();
    await wait(500);
    expect((await old.cancelHeldSend(userId, held.outboxId)).kind).toBe("cancelled");
    await wait(2_300);
    expect(sends.newMessage).not.toHaveBeenCalled();
  }, 15_000);

  it("one that the old process still accepts afterwards leaves from the new one", async () => {
    handOver();
    await hold(old, 1);
    // Looked for every 5 s after a take-over.
    await wait(6_500);
    expect(sends.newMessage).toHaveBeenCalledTimes(1);
  }, 15_000);

  it("a standby sends nothing, even what is long due", async () => {
    old.setRole("stopped");
    const held = await hold(next, 0);
    await wait(700);
    expect(sends.newMessage).not.toHaveBeenCalled();
    next.setRole("live");
    next.startSendQueue({ keepUndoTimes: true });
    await wait(700);
    expect(sends.newMessage).toHaveBeenCalledTimes(1);
    expect(held.held).toBe(true);
  }, 15_000);
});

describePg("held mail across a restart", () => {
  const row = (id: string) => next.prisma.heldSend.findUniqueOrThrow({ where: { id } });
  /** The only process stops; the hold runs out while it is away; the next one starts. */
  async function restart(id: string) {
    old.setRole("stopping");
    old.stopSendQueue();
    const { createdAt, sendAt } = await row(id);
    const own = sendAt.getTime() - createdAt.getTime();
    const longAgo = Date.now() - 90_000;
    await next.prisma.heldSend.update({
      where: { id },
      data: { createdAt: new Date(longAgo), sendAt: new Date(longAgo + own) },
    });
    next.setRole("live");
    next.startSendQueue();
    await wait(700);
  }

  it("gets its undo time again, and an Undo pressed then wins", async () => {
    const held = await hold(old, 20);
    const startedAt = Date.now();
    await restart(held.outboxId);
    const { status, sendAt } = await row(held.outboxId);
    expect(status).toBe("HELD");
    expect(sendAt.getTime() - startedAt).toBeGreaterThanOrEqual(19_000);
    expect(sendAt.getTime() - startedAt).toBeLessThan(25_000);
    expect((await next.cancelHeldSend(userId, held.outboxId)).kind).toBe("cancelled");
    expect(sends.newMessage).not.toHaveBeenCalled();
  }, 15_000);

  it("waits at least 10 s, then leaves once", async () => {
    const held = await hold(old, 5);
    await restart(held.outboxId);
    await wait(7_000);
    expect(sends.newMessage).not.toHaveBeenCalled();
    await wait(5_000);
    expect(sends.newMessage).toHaveBeenCalledTimes(1);
    expect((await row(held.outboxId)).status).toBe("SENT");
  }, 25_000);

  it("one whose time passed hours ago leaves once, one planned for later keeps its time", async () => {
    const [overdue, later] = [await hold(old, 10), await hold(old, 10)];
    old.setRole("stopping");
    old.stopSendQueue();
    const at = (ms: number) => new Date(Date.now() + ms);
    const move = (id: string, createdAt: Date, sendAt: Date) =>
      next.prisma.heldSend.update({ where: { id }, data: { createdAt, sendAt } });
    await move(overdue.outboxId, at(-6 * 3_600_000), at(-6 * 3_600_000 + 10_000));
    const planned = at(6 * 3_600_000);
    await move(later.outboxId, at(-60_000), planned);
    next.setRole("live");
    next.startSendQueue();
    await wait(13_000);
    expect(sends.newMessage).toHaveBeenCalledTimes(1);
    expect((await row(overdue.outboxId)).status).toBe("SENT");
    const waiting = await row(later.outboxId);
    expect(waiting.status).toBe("HELD");
    expect(waiting.sendAt).toEqual(planned);
    await next.cancelHeldSend(userId, later.outboxId);
  }, 25_000);

  it("a second restart does not make the wait longer than the longest one there is", () => {
    const createdAt = new Date(0);
    const after = (ms: number) =>
      next.undoTimeAfterRestart({ createdAt, sendAt: new Date(ms) }) / 1000;
    expect([after(0), after(5_000), after(20_000), after(600_000)]).toEqual([10, 10, 20, 30]);
  });
});

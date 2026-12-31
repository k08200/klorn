/**
 * Many held mails of one IMAP mailbox due at the same moment. Before the line
 * (held-line.ts) the eleventh open task, or one that waited 20 s, was turned
 * away as "busy" and its mail did not go. The mailbox queue here is the real one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
  id: string;
  userId: string;
  kind: string;
  linkedInboxAccountId: string;
  payload: unknown;
  status: string;
  sendAt: Date;
  result?: unknown;
  errorCode?: string | null;
}
const rows = vi.hoisted(() => new Map<string, Row>());
const box = vi.hoisted(() => ({ provider: "NAVER", ms: 2_000, order: [] as string[] }));

vi.mock("../db.js", () => {
  const prisma = {
    linkedInboxAccount: {
      findFirst: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        provider: box.provider,
      }),
      findMany: async () => [
        {
          id: "row-1",
          userId: "u1",
          provider: "NAVER",
          email: "me@naver.com",
          imapHost: "imap.naver.com:993",
          imapPasswordCipher: "cipher",
          needsReconnect: false,
        },
      ],
      updateMany: async () => ({ count: 1 }),
    },
    heldSend: {
      findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
      findFirst: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
      updateMany: async ({ where, data }: { where: Partial<Row>; data: Partial<Row> }) => {
        const row = rows.get(where.id ?? "");
        if (!row || row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
        Object.assign(rows.get(where.id) as Row, data),
    },
    actionOutbox: { updateMany: async () => ({ count: 0 }), findFirst: async () => null },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/held-files.js", async (original) => ({
  ...(await original<typeof import("../mail/held-files.js")>()),
  heldFileBytes: async () => 0,
}));
vi.mock("../crypto-tokens.js", () => ({ decryptToken: () => "pw" }));
// The regular fetching connects and then never gets an answer.
const fetching = vi.hoisted(() => ({ connects: 0 }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    on() {}
    connect() {
      fetching.connects += 1;
      return new Promise(() => {});
    }
    close() {}
  },
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
// The provider half, on the mailbox's real queue: a mail takes `box.ms`.
vi.mock("../mail/manual-send.js", async () => {
  const session = await import("../mail/providers/imap-session.js");
  const { IMAP_PROVIDERS } = await import("../mail/imap-providers.js");
  return {
    reloadAnsweredEmail: async () => null,
    sendNewMessage: async (input: { userId: string; subject: string; linkedId: string }) => {
      const result = await session.runAccountTask(
        IMAP_PROVIDERS.NAVER,
        accountOf(input.userId, input.linkedId),
        async () => {
          await new Promise((done) => setTimeout(done, box.ms));
          box.order.push(input.subject);
          return { success: true as const };
        },
      );
      return "error" in result
        ? { kind: "refused", result }
        : { kind: "sent", response: { success: true } };
    },
  };
});

function accountOf(userId: string, rowId: string) {
  return {
    userId,
    rowId,
    email: "me@naver.com",
    host: "imap.naver.com:993",
    password: "pw",
    credentialKey: `${rowId}:c`,
    inboxUidValidity: "7",
  };
}

const { cancelHeldSend, flushHeldSend, stopSendQueue } = await import("../mail/send-queue.js");
const { IMAP_PROVIDERS } = await import("../mail/imap-providers.js");
const { mailboxIdle, MAX_OUTSTANDING_TASKS_PER_USER, resetImapSessionState, runAccountTask } =
  await import("../mail/providers/imap-session.js");

function hold(count: number, mailbox = "row-1"): string[] {
  return Array.from({ length: count }, (_, i) => {
    const id = `${mailbox}-${i + 1}`;
    rows.set(id, {
      id,
      userId: "u1",
      kind: "send",
      linkedInboxAccountId: mailbox,
      payload: { to: "a@example.com", subject: id, body: "Hi", originalEmailId: null },
      status: "HELD",
      sendAt: new Date(Date.now() - 1),
    });
    return id;
  });
}
const states = () => [...rows.values()].map((row) => row.status);
/** What a person does on the mailbox: archive, read. */
const direct = (name: string, ms = 100) =>
  runAccountTask(IMAP_PROVIDERS.NAVER, accountOf("u1", "row-1"), async () => {
    await new Promise((done) => setTimeout(done, ms));
    box.order.push(name);
    return { success: true as const };
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  rows.clear();
  Object.assign(box, { provider: "NAVER", ms: 2_000, order: [] });
  resetImapSessionState();
});
afterEach(() => {
  stopSendQueue();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("held mails of one mailbox due together", () => {
  it("more than the ten a person may have open: every one leaves, once, in order", async () => {
    const ids = hold(15);
    const all = Promise.all(ids.map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await all).toEqual(ids.map(() => "sent"));
    expect(box.order).toEqual(ids);
    expect(states()).toEqual(ids.map(() => "SENT"));
  });

  it("a mail server so slow that the last ones wait far over 20 s: every one leaves", async () => {
    box.ms = 15_000;
    const ids = hold(5);
    const all = Promise.all(ids.map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(76_000);
    expect(await all).toEqual(ids.map(() => "sent"));
    expect(box.order).toEqual(ids);
  });

  it("the mailbox is full of the person's own actions: the mail waits and leaves", async () => {
    const own = Array.from({ length: MAX_OUTSTANDING_TASKS_PER_USER }, (_, i) =>
      direct(`own-${i + 1}`, 1_500),
    );
    const [id] = hold(1);
    const sent = flushHeldSend(id);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(states()).toEqual(["HELD"]);
    await vi.advanceTimersByTimeAsync(17_000);
    await Promise.all(own);
    expect(await sent).toBe("sent");
    expect(box.order.at(-1)).toBe(id);
  });

  it("the person's own action does not wait behind the line", async () => {
    const all = Promise.all(hold(15).map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(500);
    const archived = direct("archive");
    await vi.advanceTimersByTimeAsync(1_700);
    expect(await archived).toEqual({ success: true });
    expect(box.order).toEqual(["row-1-1", "archive"]);
    await vi.advanceTimersByTimeAsync(30_000);
    await all;
    expect(box.order).toHaveLength(16);
  });

  it("one that waits can be taken back, and the rest still leave", async () => {
    const ids = hold(4);
    const all = Promise.all(ids.map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await cancelHeldSend("u1", ids[2])).kind).toBe("cancelled");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await all).toEqual(["sent", "sent", "skipped", "sent"]);
    expect(box.order).toEqual([ids[0], ids[1], ids[3]]);
  });

  it("a stop: the one leaving ends, the others are still HELD and go once after the start", async () => {
    const ids = hold(4);
    const all = Promise.all(ids.map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(500);
    stopSendQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(states()).toEqual(["SENDING", "HELD", "HELD", "HELD"]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await all).toEqual(["sent", "skipped", "skipped", "skipped"]);
    const again = Promise.all(ids.map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await again).toEqual(["skipped", "sent", "sent", "sent"]);
    expect(box.order).toEqual(ids);
  });

  it("the sweep and the timer together: one place in the line, one mail", async () => {
    const ids = hold(3);
    const all = Promise.all([...ids, ...ids].map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await all).filter((outcome) => outcome === "sent")).toHaveLength(3);
    expect(box.order).toEqual(ids);
  });

  it("another mailbox does not wait for this one", async () => {
    const all = Promise.all([...hold(5), ...hold(1, "row-2")].map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(2_100);
    expect(box.order).toContain("row-2-1");
    await vi.advanceTimersByTimeAsync(10_000);
    await all;
  });

  it("a mailbox that is not IMAP has no line: all start at once", async () => {
    box.provider = "GOOGLE";
    const all = Promise.all(hold(3).map((id) => flushHeldSend(id)));
    await vi.advanceTimersByTimeAsync(100);
    expect(states()).toEqual(["SENDING", "SENDING", "SENDING"]);
    await vi.advanceTimersByTimeAsync(7_000);
    await all;
  });
});

describe("what else the mailbox is used for", () => {
  it("the regular fetching of new mail, however long, does not hold a held mail up", async () => {
    const { syncImapAccountsForUser } = await import("../mail/imap-accounts.js");
    let fetched = false;
    void syncImapAccountsForUser("u1", IMAP_PROVIDERS.NAVER).finally(() => {
      fetched = true;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetching.connects).toBe(1);
    const sent = flushHeldSend(hold(1)[0]);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(await sent).toBe("sent");
    expect(fetched).toBe(false);
  });

  it("a chat-approved send that meets a full mailbox is tried again, not given up", async () => {
    const own = Array.from({ length: MAX_OUTSTANDING_TASKS_PER_USER }, () => direct("own"));
    const busy = await direct("one more");
    expect(busy).toHaveProperty("error");
    const { isTransientToolError } = await import("../agentcore/action-outbox.js");
    expect(isTransientToolError(new Error((busy as { error: string }).error))).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(own);
  });
});

describe("mailboxIdle", () => {
  it("ends at its limit when the mailbox never rests", async () => {
    void direct("long", 50_000);
    let idle = false;
    void mailboxIdle("row-1", 5_000).then(() => {
      idle = true;
    });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(idle).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(idle).toBe(true);
    await vi.advanceTimersByTimeAsync(50_000);
  });
});

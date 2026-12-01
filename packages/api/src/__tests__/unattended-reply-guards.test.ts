import { beforeEach, describe, expect, it, vi } from "vitest";

// Guards shared by both unattended send paths (AUTO_REPLY rules and auto-mode):
// no reply to machine or list mail (loops, backscatter), none to the user's own
// addresses (a self-send loop), and at most MAX_UNATTENDED_REPLIES_PER_DAY a
// UTC day, with one visible notice when the cap stops a reply. RFC 3834 (epic
// #1844, PR1b): none to mail whose stored headers forbid an automatic reply or
// were never captured, and at most one per conversation (thread) per 24h.

const db = vi.hoisted(() => ({
  ledgerRows: [] as Array<{ userId: string; dedupeKey: string; createdAt: Date }>,
  notices: [] as Array<Record<string, unknown>>,
  userEmail: "me@example.com" as string | null,
  linked: [] as Array<{ email: string }>,
  google: [] as Array<{ googleEmail: string | null }>,
  slots: [] as Array<{ userId: string; dedupeKey: string; createdAt: Date }>,
}));

vi.mock("../db.js", () => ({
  prisma: {
    notification: {
      count: vi.fn(
        async ({
          where,
        }: {
          where: { userId: string; dedupeKey: { startsWith: string }; createdAt: { gte: Date } };
        }) =>
          db.ledgerRows.filter(
            (r) =>
              r.userId === where.userId &&
              r.dedupeKey.startsWith(where.dedupeKey.startsWith) &&
              r.createdAt >= where.createdAt.gte,
          ).length,
      ),
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { userId: string; dedupeKey: string; createdAt: { gte: Date } };
        }) =>
          db.slots.find(
            (r) =>
              r.userId === where.userId &&
              r.dedupeKey === where.dedupeKey &&
              r.createdAt >= where.createdAt.gte,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.notices.some((n) => n.dedupeKey === data.dedupeKey && n.userId === data.userId)) {
          throw Object.assign(new Error("unique"), { code: "P2002" });
        }
        db.notices.push(data);
        return data;
      }),
    },
    user: { findUnique: vi.fn(async () => (db.userEmail ? { email: db.userEmail } : null)) },
    linkedInboxAccount: { findMany: vi.fn(async () => db.linked) },
    userToken: { findMany: vi.fn(async () => db.google) },
  },
}));

import {
  type GuardEmail,
  isMachineOrListMail,
  MAX_UNATTENDED_REPLIES_PER_DAY,
  unattendedReplyBlock,
} from "../agentcore/unattended-reply-guards.js";
import { threadSlotKey } from "../agentcore/unattended-thread-slot.js";

const NOW = new Date("2026-10-16T12:00:00Z");
const HOUR = 60 * 60 * 1000;
/** Headers captured at ingest, none of them forbidding a reply. */
const CLEAN_HEADERS = {
  autoSubmitted: null,
  precedence: null,
  listId: null,
  xAutoreply: null,
  xAutorespond: null,
  xAutoResponseSuppress: null,
};
const mail = (from: string, over: Partial<GuardEmail> = {}): GuardEmail => ({
  from,
  threadId: "t1",
  linkedInboxAccountId: null,
  autoResponseHeaders: CLEAN_HEADERS,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.ledgerRows = [];
  db.notices = [];
  db.userEmail = "me@example.com";
  db.linked = [];
  db.google = [];
  db.slots = [];
});

describe("isMachineOrListMail", () => {
  it("catches loop-prone machine senders the judge heuristic misses", () => {
    for (const from of [
      "MAILER-DAEMON@mx.example",
      "postmaster@example.org",
      "Do Not Reply <do-not-reply@shop.example>",
      "do_not_reply@shop.example",
      "bounces+abc@lists.example",
      "autoreply@helpdesk.example",
      "Auto Reply <auto-reply@helpdesk.example>",
      "alerts@monitor.example",
      "notify@app.example",
      "No Reply <no-reply@service.example>",
      '"no-reply"@service.example',
    ]) {
      expect(isMachineOrListMail({ from }), from).toBe(true);
    }
  });

  it("treats list mail as machine mail even from a person's address", () => {
    expect(
      isMachineOrListMail({ from: "ann@example.com", listUnsubscribeUrl: "https://x/u" }),
    ).toBe(true);
    expect(
      isMachineOrListMail({ from: "ann@example.com", listUnsubscribeMailto: "u@x.example" }),
    ).toBe(true);
  });

  it("lets a person through", () => {
    for (const from of [
      "Ann <ann@example.com>",
      "notifier.bob@example.com",
      "alertson@example.com",
    ]) {
      expect(isMachineOrListMail({ from }), from).toBe(false);
    }
  });
});

describe("unattendedReplyBlock", () => {
  it("blocks a reply to the user's own primary or linked address", async () => {
    db.linked = [{ email: "Me@Linked.example" }];
    expect(await unattendedReplyBlock("u1", mail("Me <me@example.com>"), NOW)).toBe("own-address");
    expect(await unattendedReplyBlock("u1", mail("me@linked.example"), NOW)).toBe("own-address");
    expect(await unattendedReplyBlock("u1", mail("ann@example.com"), NOW)).toBeNull();
  });

  it("blocks a reply to the primary Google address when it is not the account email", async () => {
    // Signed up with Apple or another address: the Gmail address is still theirs.
    db.google = [
      { googleEmail: "Gmail.Me@example.org" },
      { googleEmail: null },
      { googleEmail: "" },
    ];
    expect(await unattendedReplyBlock("u1", mail("Me <gmail.me@example.org>"), NOW)).toBe(
      "own-address",
    );
    expect(await unattendedReplyBlock("u1", mail("ann@example.com"), NOW)).toBeNull();
  });

  it("counts only today's (UTC) claims of this user against the cap", async () => {
    const today = new Date("2026-10-16T00:30:00Z");
    for (let i = 0; i < MAX_UNATTENDED_REPLIES_PER_DAY - 1; i++) {
      db.ledgerRows.push({ userId: "u1", dedupeKey: `auto-reply:g${i}`, createdAt: today });
    }
    db.ledgerRows.push({
      userId: "u1",
      dedupeKey: "auto-reply:old",
      createdAt: new Date("2026-10-15T23:59:00Z"),
    });
    db.ledgerRows.push({ userId: "u2", dedupeKey: "auto-reply:other", createdAt: today });
    db.ledgerRows.push({ userId: "u1", dedupeKey: "auto-mode-reply:legacy", createdAt: today });

    expect(await unattendedReplyBlock("u1", mail("ann@example.com"), NOW)).toBeNull();

    db.ledgerRows.push({ userId: "u1", dedupeKey: "auto-reply:last", createdAt: today });
    expect(await unattendedReplyBlock("u1", mail("ann@example.com"), NOW)).toBe("daily-cap");
  });

  it("tells the user once a day that the cap stopped a reply", async () => {
    const today = new Date("2026-10-16T01:00:00Z");
    for (let i = 0; i < MAX_UNATTENDED_REPLIES_PER_DAY; i++) {
      db.ledgerRows.push({ userId: "u1", dedupeKey: `auto-reply:g${i}`, createdAt: today });
    }

    await unattendedReplyBlock("u1", mail("ann@example.com"), NOW);
    await unattendedReplyBlock("u1", mail("bob@example.com"), NOW);

    expect(db.notices).toHaveLength(1);
    expect(db.notices[0]).toMatchObject({
      userId: "u1",
      dedupeKey: "auto-reply-cap:2026-10-16",
      isRead: false,
    });
    // Matching mail is not revisited later, so the notice must not promise it.
    expect(String(db.notices[0]?.message)).not.toMatch(/tomorrow/i);
    // The notice must never read as a ledger claim, or it would count itself.
    expect(String(db.notices[0]?.dedupeKey).startsWith("auto-reply:")).toBe(false);
  });

  it("checks machine mail before touching the database", async () => {
    const { prisma } = await import("../db.js");
    expect(await unattendedReplyBlock("u1", mail("no-reply@x.example"), NOW)).toBe(
      "machine-or-list",
    );
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("refuses mail whose RFC 3834 headers were never captured (unknown), before any DB read", async () => {
    const { prisma } = await import("../db.js");
    for (const autoResponseHeaders of [null, undefined, {}, "auto-replied", { listId: null }]) {
      expect(
        await unattendedReplyBlock("u1", mail("ann@example.com", { autoResponseHeaders }), NOW),
      ).toBe("headers-unknown");
    }
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("refuses mail whose stored headers forbid an automatic reply", async () => {
    for (const over of [
      { autoSubmitted: "auto-replied" },
      { precedence: "bulk" },
      { listId: "<team.example.com>" },
      { xAutoResponseSuppress: "OOF" },
    ]) {
      const autoResponseHeaders = { ...CLEAN_HEADERS, ...over };
      expect(
        await unattendedReplyBlock("u1", mail("ann@example.com", { autoResponseHeaders }), NOW),
        JSON.stringify(over),
      ).toBe("auto-submitted");
    }
    const human = { ...CLEAN_HEADERS, autoSubmitted: "no" };
    expect(
      await unattendedReplyBlock(
        "u1",
        mail("ann@example.com", { autoResponseHeaders: human }),
        NOW,
      ),
    ).toBeNull();
  });

  it("refuses a mail with no conversation id: the per-thread limit could not hold", async () => {
    expect(await unattendedReplyBlock("u1", mail("ann@example.com", { threadId: null }), NOW)).toBe(
      "thread-unknown",
    );
  });

  it("refuses a second unattended reply in the same thread within 24h", async () => {
    db.slots.push({
      userId: "u1",
      dedupeKey: threadSlotKey(null, "t1"),
      createdAt: new Date(NOW.getTime() - 23 * HOUR),
    });
    expect(await unattendedReplyBlock("u1", mail("ann@example.com"), NOW)).toBe("thread-cap");
    // Another thread, the same thread id on another inbox, or another user: free.
    expect(
      await unattendedReplyBlock("u1", mail("ann@example.com", { threadId: "t2" }), NOW),
    ).toBeNull();
    expect(
      await unattendedReplyBlock(
        "u1",
        mail("ann@example.com", { linkedInboxAccountId: "lia-1" }),
        NOW,
      ),
    ).toBeNull();
    expect(await unattendedReplyBlock("u2", mail("ann@example.com"), NOW)).toBeNull();
  });

  it("frees the thread once its last unattended reply is more than 24h old", async () => {
    db.slots.push({
      userId: "u1",
      dedupeKey: threadSlotKey(null, "t1"),
      createdAt: new Date(NOW.getTime() - 25 * HOUR),
    });
    expect(await unattendedReplyBlock("u1", mail("ann@example.com"), NOW)).toBeNull();
  });
});

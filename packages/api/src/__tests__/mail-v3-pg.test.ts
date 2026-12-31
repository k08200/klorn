import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of the MAIL_V3 API (docs/design/redesign-2026-12/mail.md
// §12 A2–A4): the list search's SQL (operators, account scoping, lane join)
// and the undo-send queue's compare-and-set between a cancel and a flush.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL before db.ts loads.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
// The flush sends through these; the test only proves who wins the row.
const sends = vi.hoisted(() => ({ newMessage: vi.fn() }));
vi.mock("../mail/manual-send.js", () => ({
  sendNewMessage: sends.newMessage,
  sendComposedMessage: vi.fn(),
  reloadAnsweredEmail: vi.fn(async () => null),
}));

import { prisma } from "../db.js";
import {
  neighbourMailSearchIds,
  pageMailSearchIds,
  parseMailQuery,
  resolveAccountOperators,
} from "../mail/mail-local-search.js";
import { cancelHeldSend, flushHeldSend, holdSend, stopSendQueue } from "../mail/send-queue.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");
const NOW = new Date("2026-12-10T09:00:00.000Z");
const HOUR = 3_600_000;

let userId = "";
let otherUserId = "";
let workId = "";
const idOf = new Map<string, string>();

async function seedMail(input: {
  key: string;
  linkedInboxAccountId?: string | null;
  from?: string;
  subject?: string;
  hoursAgo: number;
  isRead?: boolean;
  tier?: string | null;
  attachment?: boolean;
  owner?: string;
}) {
  const owner = input.owner ?? userId;
  const email = await prisma.emailMessage.create({
    data: {
      userId: owner,
      gmailId: `g-${randomUUID()}`,
      linkedInboxAccountId: input.linkedInboxAccountId ?? null,
      from: input.from ?? "Sender <s@example.com>",
      to: "me@test.local",
      subject: input.subject ?? input.key,
      receivedAt: new Date(NOW.getTime() - input.hoursAgo * HOUR),
      isRead: input.isRead ?? false,
    },
  });
  idOf.set(input.key, email.id);
  if (input.tier !== undefined && input.tier !== null) {
    await prisma.attentionItem.create({
      data: {
        userId: owner,
        source: "EMAIL",
        sourceId: email.id,
        type: "REPLY_NEEDED",
        title: input.key,
        tier: input.tier,
      },
    });
  }
  if (input.attachment) {
    await prisma.emailAttachment.create({
      data: {
        userId: owner,
        emailId: email.id,
        gmailAttachmentId: `a-${randomUUID()}`,
        filename: "deck.pdf",
        mimeType: "application/pdf",
        size: 10,
      },
    });
  }
}

beforeAll(async () => {
  if (!url) return;
  const user = await prisma.user.create({
    data: {
      email: `mailv3-${randomUUID()}@test.local`,
      primaryInboxLabel: "Home",
    },
  });
  userId = user.id;
  const other = await prisma.user.create({ data: { email: `other-${randomUUID()}@test.local` } });
  otherUserId = other.id;
  const work = await prisma.linkedInboxAccount.create({
    data: { userId, email: "me@work.example", label: "Work" },
  });
  workId = work.id;
  await seedMail({
    key: "invoice-push",
    from: "Billing <bill@acme.com>",
    subject: "Invoice 42",
    hoursAgo: 1,
    tier: "PUSH",
    attachment: true,
  });
  await seedMail({
    key: "invoice-work",
    linkedInboxAccountId: workId,
    from: "Billing <bill@acme.com>",
    subject: "Invoice 43",
    hoursAgo: 2,
    tier: "INFO",
    isRead: true,
  });
  await seedMail({ key: "lunch-unjudged", subject: "Lunch?", hoursAgo: 3, tier: null });
  await seedMail({ key: "legacy-auto", subject: "Invoice old", hoursAgo: 4, tier: "AUTO" });
  await seedMail({
    key: "foreign",
    owner: otherUserId,
    from: "Billing <bill@acme.com>",
    subject: "Invoice 99",
    hoursAgo: 1,
    tier: "PUSH",
  });
});

afterAll(async () => {
  if (!url) return;
  stopSendQueue();
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  await prisma.$disconnect();
});

async function search(
  q: string,
  inbox: Parameters<typeof pageMailSearchIds>[0]["inbox"] = { kind: "all" },
) {
  const parsed = parseMailQuery(q, NOW, { listOperators: true });
  const accounts =
    parsed.accounts.length > 0 ? await resolveAccountOperators(userId, parsed.accounts) : null;
  const page = await pageMailSearchIds({ userId, parsed, accounts, inbox, skip: 0, take: 50 });
  const keyOf = new Map([...idOf].map(([k, v]) => [v, k]));
  return { keys: page.ids.map((id) => keyOf.get(id)), total: page.total, ignored: parsed.ignored };
}

describePg("GET /api/email?q= search SQL (A4)", () => {
  it("free words and from:, newest first, never another user's mail", async () => {
    const res = await search("from:acme invoice");
    expect(res.keys).toEqual(["invoice-push", "invoice-work"]);
    expect(res.total).toBe(2);
  });

  it("lane: joins the mail's own attention item; queue holds unjudged and retired AUTO mail", async () => {
    expect((await search("lane:push")).keys).toEqual(["invoice-push"]);
    expect((await search("lane:queue")).keys).toEqual(["lunch-unjudged", "legacy-auto"]);
    expect((await search("lane:push lane:info")).keys).toEqual(["invoice-push", "invoice-work"]);
  });

  it("has:attachment and is:unread", async () => {
    expect((await search("has:attachment")).keys).toEqual(["invoice-push"]);
    expect((await search("invoice is:unread")).keys).toEqual(["invoice-push", "legacy-auto"]);
  });

  it("account: by label, address, local part or primary — only the caller's accounts", async () => {
    expect((await search("account:work invoice")).keys).toEqual(["invoice-work"]);
    expect((await search("account:me@work.example")).keys).toEqual(["invoice-work"]);
    expect((await search("account:home invoice")).keys).toEqual(["invoice-push", "legacy-auto"]);
    expect((await search("account:primary lane:push")).keys).toEqual(["invoice-push"]);
    // Names nothing of the caller's: nothing, never every account.
    expect((await search("account:nobody invoice")).keys).toEqual([]);
  });

  it("the list's inbox scope narrows the search as well", async () => {
    expect((await search("invoice", { kind: "linked", id: workId })).keys).toEqual([
      "invoice-work",
    ]);
    expect((await search("invoice", { kind: "unknown" })).keys).toEqual([]);
  });

  it("reports operators it does not understand instead of matching nothing", async () => {
    const res = await search("invoice label:receipts lane:auto");
    expect(res.ignored).toEqual(["label:receipts", "lane:auto"]);
    expect(res.keys).toEqual(["invoice-push", "invoice-work", "legacy-auto"]);
  });

  it("the reader's previous / next walk the results across lanes, in the list's order", async () => {
    const around = async (key: string, q: string) => {
      const parsed = parseMailQuery(q, NOW, { listOperators: true });
      const n = await neighbourMailSearchIds({
        userId,
        parsed,
        accounts: null,
        inbox: { kind: "all" },
        emailId: idOf.get(key) as string,
      });
      const keyOf = new Map([...idOf].map(([k, v]) => [v, k]));
      return [n.newerId && keyOf.get(n.newerId), n.olderId && keyOf.get(n.olderId)];
    };
    // PUSH, INFO and an old AUTO mail: three lanes, one list; lunch is skipped.
    expect((await search("invoice")).keys).toEqual(["invoice-push", "invoice-work", "legacy-auto"]);
    expect(await around("invoice-push", "invoice")).toEqual([null, "invoice-work"]);
    expect(await around("invoice-work", "invoice")).toEqual(["invoice-push", "legacy-auto"]);
    expect(await around("legacy-auto", "invoice")).toEqual(["invoice-work", null]);
    // Read since it was opened: no longer in the results, still walked from.
    expect(await around("invoice-work", "is:unread")).toEqual(["invoice-push", "lunch-unjudged"]);
    // Another user's mail anchors nothing.
    expect(await around("foreign", "invoice")).toEqual([null, null]);
  });

  it("a LIKE wildcard in a term matches itself only", async () => {
    expect((await search("from:%")).keys).toEqual([]);
  });
});

describePg("undo send queue on Postgres (A3)", () => {
  it("cancel wins a held row: the flush then sends nothing", async () => {
    const held = await holdSend({
      userId,
      kind: "send",
      linkedInboxAccountId: null,
      payload: { to: "a@example.com", subject: "s", body: "b", originalEmailId: null },
      delaySeconds: 10,
    });
    expect(await cancelHeldSend(userId, held.outboxId)).toEqual({ kind: "cancelled" });
    expect(await flushHeldSend(held.outboxId, { force: true })).toBe("skipped");
    expect(sends.newMessage).not.toHaveBeenCalled();
    const row = await prisma.heldSend.findUniqueOrThrow({ where: { id: held.outboxId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.payload).toBeNull();
  });

  it("flush wins: a later cancel is too late, and another user cannot even see it", async () => {
    sends.newMessage.mockResolvedValueOnce({
      kind: "sent",
      response: { success: true, messageId: "m-1" },
    });
    const held = await holdSend({
      userId,
      kind: "send",
      linkedInboxAccountId: workId,
      payload: { to: "a@example.com", subject: "s", body: "b", originalEmailId: null },
      delaySeconds: 10,
    });
    expect(await cancelHeldSend(otherUserId, held.outboxId)).toEqual({ kind: "not_found" });
    expect(await flushHeldSend(held.outboxId, { force: true })).toBe("sent");
    expect(sends.newMessage).toHaveBeenCalledWith(
      expect.objectContaining({ userId, linkedId: workId, to: "a@example.com" }),
    );
    expect(await cancelHeldSend(userId, held.outboxId)).toEqual({
      kind: "too_late",
      status: "SENT",
    });
    const row = await prisma.heldSend.findUniqueOrThrow({ where: { id: held.outboxId } });
    expect(row.status).toBe("SENT");
    expect(row.payload).toBeNull();
    expect(row.result).toEqual({ success: true, messageId: "m-1" });
  });

  it("a held row is not due before its time unless forced (the boot flush)", async () => {
    const held = await holdSend({
      userId,
      kind: "send",
      linkedInboxAccountId: null,
      payload: { to: "a@example.com", subject: "s", body: "b", originalEmailId: null },
      delaySeconds: 30,
    });
    expect(await flushHeldSend(held.outboxId)).toBe("skipped");
    await cancelHeldSend(userId, held.outboxId);
  });
});

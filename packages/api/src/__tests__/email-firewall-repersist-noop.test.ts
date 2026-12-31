/**
 * Re-sync of a message that is already stored (the IMAP poll re-reads its
 * 50-message window every 5 minutes; the spam sweep re-reads its 10 every
 * minute). Most of those passes change nothing, yet each wrote the row back and
 * read it twice in full: a full-row SELECT plus an UPDATE that returned every
 * column, about 3.3 KB of SQL per message (pg_stat_statements, 2026-11-12 to
 * 2026-12-08: ~45k of each per day). Both statements are outbound traffic.
 *
 * Now the read names only the columns it compares, an unchanged row is not
 * written, and a changed one returns only its id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
const findFirst = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => ({
  prisma: {
    emailMessage: { findUnique, findFirst, create, update },
  },
  db: {},
}));

// Stub every collaborator persistGmailEmail touches so nothing hits a real DB
// or LLM; we only care about the create/update data shape.
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForEmailJudgement: vi.fn() }));
vi.mock("../pim/commitment-ingestion.js", () => ({
  extractAndUpsertCommitmentsFromText: vi.fn(() => Promise.resolve()),
}));
vi.mock("../agentcore/email-action-trigger.js", () => ({
  scheduleAgentForActionableEmail: vi.fn(() => Promise.resolve()),
}));
vi.mock("../mail/email-attachments.js", () => ({
  analyzePendingEmailAttachments: vi.fn(() => Promise.resolve()),
  upsertEmailAttachments: vi.fn(() => Promise.resolve()),
}));
vi.mock("../mail/email-priority.js", () => ({
  classifyNeedsReplyFromSignals: vi.fn(() => ({
    needsReply: false,
    reason: null,
    confidence: 0,
  })),
  classifyPriority: vi.fn(() => "NORMAL"),
}));
vi.mock("../mail/gmail.js", () => ({ markAsRead: vi.fn(() => Promise.resolve()) }));
vi.mock("../judge/judge-context.js", () => ({
  buildJudgeContext: vi.fn(() => Promise.resolve({})),
}));
vi.mock("../judge/judge-health.js", () => ({ recordJudgeSource: vi.fn() }));
vi.mock("../judge/keyword-policy.js", () => ({ isClearMarketing: vi.fn(() => false) }));
vi.mock("../llm/llm-credentials.js", () => ({
  getUserLlmCredentials: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail: vi.fn(() => Promise.resolve("QUEUE")) }));
vi.mock("../resolve-user-email.js", () => ({
  resolveUserEmail: vi.fn(() => Promise.resolve("me@example.com")),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { persistGmailEmail } from "../judge/email-firewall.js";

function rawEmail(overrides: Record<string, unknown> = {}) {
  return {
    gmailId: "g1",
    threadId: "t1",
    from: "Jane Doe <jane@acme.com>",
    to: "me@example.com",
    cc: null,
    subject: "hello",
    snippet: "hi there",
    body: null,
    htmlBody: null,
    labels: ["INBOX"],
    isRead: false,
    isStarred: false,
    receivedAt: new Date("2026-07-01T00:00:00Z"),
    attachments: [],
    ...overrides,
    // biome-ignore lint/suspicious/noExplicitAny: test fixture
  } as any;
}

const stored = {
  id: "row-1",
  isRead: false,
  isStarred: false,
  labels: ["INBOX"],
  fromAddress: "jane@acme.com",
  snippet: "hi there",
  htmlBody: null,
  listUnsubscribeMailto: null,
  listUnsubscribeUrl: null,
  listUnsubscribeOneClick: false,
  linkedInboxAccountId: "lia-1",
  messageIdHeader: "<m1@acme.com>",
};

function unchangedEmail(overrides: Record<string, unknown> = {}) {
  return rawEmail({ messageIdHeader: "<m1@acme.com>", ...overrides });
}

beforeEach(() => {
  findUnique.mockReset();
  findFirst.mockReset();
  create.mockReset();
  update.mockReset();
  update.mockResolvedValue({ id: "row-1" });
});

describe("persistGmailEmail re-sync of a stored message", () => {
  it("does not write a row the re-sync left unchanged", async () => {
    findUnique.mockResolvedValue(stored);

    const result = await persistGmailEmail("u1", unchangedEmail(), {
      linkedInboxAccountId: "lia-1",
      refreshBody: true,
    });

    expect(result).toEqual({ emailId: "row-1", isNew: false });
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("does not write a Gmail row whose parsed List-Unsubscribe is unchanged", async () => {
    findUnique.mockResolvedValue({
      ...stored,
      linkedInboxAccountId: null,
      listUnsubscribeUrl: "https://acme.com/u",
      listUnsubscribeOneClick: true,
    });

    await persistGmailEmail(
      "u1",
      unchangedEmail({ listUnsubscribeUrl: "https://acme.com/u", listUnsubscribeOneClick: true }),
      { linkedInboxAccountId: null },
    );

    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["read state", { isRead: true }, { isRead: true }],
    ["star", { isStarred: true }, { isStarred: true }],
    ["labels", { labels: ["INBOX", "IMPORTANT"] }, { labels: ["INBOX", "IMPORTANT"] }],
    ["label order", { labels: ["IMPORTANT", "INBOX"] }, { labels: ["IMPORTANT", "INBOX"] }],
    ["sender", { from: "Jane <jane@other.com>" }, { fromAddress: "jane@other.com" }],
    [
      "unsubscribe target",
      { listUnsubscribeUrl: "https://acme.com/u" },
      { listUnsubscribeUrl: "https://acme.com/u" },
    ],
  ])("writes the row when its %s changed, returning only the id", async (_what, change, expected) => {
    findUnique.mockResolvedValue(stored);

    await persistGmailEmail("u1", unchangedEmail(change), { linkedInboxAccountId: "lia-1" });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].data).toMatchObject(expected);
    expect(update.mock.calls[0][0].select).toEqual({ id: true });
  });

  it("writes the row when it adopts its account, its Message-ID or its decoded body", async () => {
    findUnique.mockResolvedValue({ ...stored, linkedInboxAccountId: null });
    await persistGmailEmail("u1", unchangedEmail(), { linkedInboxAccountId: "lia-1" });
    expect(update.mock.calls.at(-1)?.[0].data).toMatchObject({ linkedInboxAccountId: "lia-1" });

    findUnique.mockResolvedValue({ ...stored, messageIdHeader: null });
    await persistGmailEmail("u1", unchangedEmail(), { linkedInboxAccountId: "lia-1" });
    expect(update.mock.calls.at(-1)?.[0].data).toMatchObject({ messageIdHeader: "<m1@acme.com>" });

    findUnique.mockResolvedValue(stored);
    await persistGmailEmail("u1", unchangedEmail({ snippet: "decoded", body: "decoded text" }), {
      linkedInboxAccountId: "lia-1",
      refreshBody: true,
    });
    expect(update.mock.calls.at(-1)?.[0].data).toMatchObject({ snippet: "decoded" });

    expect(update).toHaveBeenCalledTimes(3);
  });

  it("spares the read when the batch's row says nothing changed, never when it writes", async () => {
    const options = { linkedInboxAccountId: "lia-1", stored };
    expect(await persistGmailEmail("u1", unchangedEmail(), options)).toEqual({
      emailId: "row-1",
      isNew: false,
    });
    expect(findUnique).not.toHaveBeenCalled();

    // A difference, or files to store: decided on a fresh read, as without the row.
    findUnique.mockResolvedValue({ ...stored, isRead: true });
    await persistGmailEmail("u1", unchangedEmail({ isRead: true }), options);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    findUnique.mockResolvedValue(stored);
    await persistGmailEmail("u1", unchangedEmail({ attachments: [{ partKey: "1" }] }), options);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("reads only the columns it compares, never the stored HTML", async () => {
    findUnique.mockResolvedValue(stored);

    await persistGmailEmail("u1", unchangedEmail(), { linkedInboxAccountId: "lia-1" });
    await persistGmailEmail("u1", unchangedEmail(), {
      linkedInboxAccountId: "lia-1",
      refreshBody: true,
    });

    const gmailRead = findUnique.mock.calls[0][0];
    const imapRead = findUnique.mock.calls[1][0];
    expect(gmailRead.where).toEqual({ userId_gmailId: { userId: "u1", gmailId: "g1" } });
    expect(gmailRead.select).toMatchObject({ id: true, isRead: true, labels: true });
    expect(gmailRead.select).not.toHaveProperty("body");
    expect(gmailRead.select).not.toHaveProperty("htmlBody");
    expect(imapRead.select).not.toHaveProperty("htmlBody");
    // No HTML fetched, so nothing to fill and no presence check.
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("asks whether HTML is missing without reading it, once per row that has it", async () => {
    // An IMAP message's HTML is ~40 KB and the poll re-touches 50 of them every
    // five minutes: the check selects the id of a row whose HTML is empty.
    findUnique.mockResolvedValue({ ...stored, id: "row-html" });
    findFirst.mockResolvedValue(null); // the stored row already has HTML

    for (let pass = 0; pass < 3; pass++) {
      await persistGmailEmail("u1", unchangedEmail({ htmlBody: "<p>hi</p>" }), {
        linkedInboxAccountId: "lia-1",
        refreshBody: true,
      });
    }

    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(findFirst.mock.calls[0][0]).toEqual({
      where: { id: "row-html", OR: [{ htmlBody: null }, { htmlBody: "" }] },
      select: { id: true },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("fills HTML on a row that has none, and asks again on the next pass until it has", async () => {
    findUnique.mockResolvedValue({ ...stored, id: "row-bare" });
    findFirst.mockResolvedValue({ id: "row-bare" });

    await persistGmailEmail("u1", unchangedEmail({ htmlBody: "<p>hi</p>" }), {
      linkedInboxAccountId: "lia-1",
      refreshBody: true,
    });
    await persistGmailEmail("u1", unchangedEmail({ htmlBody: "<p>hi</p>" }), {
      linkedInboxAccountId: "lia-1",
      refreshBody: true,
    });

    expect(findFirst).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[0][0].data).toMatchObject({ htmlBody: "<p>hi</p>" });
  });
});

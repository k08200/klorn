/**
 * The IMAP poll downloads a message's body once, not on every pass
 * (mail/imap-body-gate.ts). It used to download the whole TEXT of its newest 50
 * messages every five minutes. The real poll and the real persist path run against
 * the stateful fake server and the in-memory database; a body download is the only
 * FETCH the poll sends by UID, so `downloads()` lists exactly the UIDs downloaded.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeDb } from "./helpers/fake-db.js";
import { fakeServer } from "./helpers/fake-imap-server.js";
import {
  accountRow,
  idOf,
  localIds,
  localRowFor,
  NAVER,
  newDb,
  USER,
} from "./helpers/imap-move-harness.js";

let db: FakeDb;

vi.mock("imapflow", async () => ({
  ImapFlow: (await import("./helpers/fake-imap-server.js")).FakeImapFlow,
}));
vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => db);
  return { prisma, db: prisma };
});
vi.mock("../crypto-tokens.js", () => ({ decryptToken: () => "app-pw" }));

// Collaborators persistGmailEmail fires on a NEW row: nothing reaches an LLM.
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
  classifyNeedsReplyFromSignals: vi.fn(() => ({ needsReply: false, reason: null, confidence: 0 })),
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
  resolveUserEmail: vi.fn(() => Promise.resolve("me@naver.com")),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { BODY_RECHECKS_PER_POLL, resetBodyReads } = await import("../mail/imap-body-gate.js");
const { resetPollGuardState } = await import("../mail/imap-poll-guards.js");
const { syncImapInbox } = await import("../mail/imap-sync.js");
const { IMAP_PROVIDERS } = await import("../mail/imap-providers.js");

const poll = (over: Partial<Parameters<typeof syncImapInbox>[0]> = {}) =>
  syncImapInbox({
    provider: IMAP_PROVIDERS.NAVER,
    userId: USER,
    email: NAVER.email,
    password: "app-pw",
    host: NAVER.host,
    linkedInboxAccountId: NAVER.rowId,
    inboxUidValidity: "1000",
    ...over,
  });

/** The UIDs each body download asked for, then forgets the commands seen so far. */
function downloads(): number[][] {
  const asked = fakeServer.commands
    .filter((command) => command.startsWith("UID FETCH "))
    .map((command) => command.slice("UID FETCH ".length).split(",").map(Number));
  fakeServer.commands.length = 0;
  return asked;
}

const rowFor = (uid: number) =>
  (db.tables.emailMessage ?? []).find((row) => row.gmailId === idOf(NAVER, uid));

/** Rows stored before this process started, and their messages on the server. */
function storedEarlier(uids: number[]): void {
  for (const uid of uids) fakeServer.add("INBOX", { uid, body: `Body ${uid}` });
  db = newDb({ accounts: [accountRow(NAVER)], emails: uids.map((uid) => localRowFor(NAVER, uid)) });
}

beforeEach(() => {
  fakeServer.reset();
  resetPollGuardState();
  resetBodyReads();
  db = newDb({ accounts: [accountRow(NAVER)] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("a poll downloads only the bodies it does not have", () => {
  it("downloads zero bodies when every message is stored", async () => {
    for (const uid of [101, 102, 103]) fakeServer.add("INBOX", { uid, body: `Body ${uid}` });
    await poll();
    expect(downloads()).toEqual([[101, 102, 103]]);

    const again = await poll();

    expect(downloads()).toEqual([]);
    expect(again).toEqual({ fetched: 3, inserted: 0, classified: 0, errors: 0 });
    expect(rowFor(102)?.body).toBe("Body 102");
  });

  it("downloads the body of a new message only", async () => {
    fakeServer.add("INBOX", { uid: 101, body: "old" });
    await poll();
    downloads();
    fakeServer.add("INBOX", { uid: 102, body: "new" });

    const result = await poll();

    expect(downloads()).toEqual([[102]]);
    expect(result).toMatchObject({ fetched: 2, inserted: 1, errors: 0 });
    expect(rowFor(102)?.body).toBe("new");
  });

  it("still applies read and star changes, leaving the stored body alone", async () => {
    fakeServer.add("INBOX", { uid: 101, body: "keep me" });
    await poll();
    downloads();
    expect(rowFor(101)).toMatchObject({ isRead: false, isStarred: false });
    fakeServer.folder("INBOX").messages.get(101)?.flags.add("\\Seen").add("\\Flagged");

    await poll();

    expect(downloads()).toEqual([]);
    expect(rowFor(101)).toMatchObject({ isRead: true, isStarred: true, body: "keep me" });
  });

  it("reads no row again while nothing changed, and sees at once what changed elsewhere", async () => {
    for (const uid of [101, 102, 103]) fakeServer.add("INBOX", { uid });
    await poll();
    await poll();
    const { prisma } = await import("../db.js");
    const reads = [
      vi.spyOn(prisma.emailMessage, "findMany"),
      vi.spyOn(prisma.emailMessage, "findUnique"),
    ];
    const count = () => reads.map((read) => read.mock.calls.length);

    await poll();
    expect(count()).toEqual([0, 0]);

    // Another process marked one read in Klorn; the server still says unread.
    const row = rowFor(102);
    Object.assign(row ?? {}, { isRead: true, updatedAt: new Date(Date.now() + 5) });
    await poll();
    expect(rowFor(102)?.isRead).toBe(false);
    // The changed row alone, and once more before it is written.
    expect(count()).toEqual([1, 1]);
    expect(reads[0].mock.calls[0]).toMatchObject([
      { where: { userId: USER, gmailId: { in: [idOf(NAVER, 102)] } } },
    ]);
  });

  it("downloads a message again when saving it failed", async () => {
    fakeServer.add("INBOX", { uid: 101, body: "first try" });
    fakeServer.add("INBOX", { uid: 102, body: "fine" });
    const { prisma } = await import("../db.js");
    const create = prisma.emailMessage.create.bind(prisma.emailMessage);
    const failing = vi.spyOn(prisma.emailMessage, "create").mockImplementation(((call: {
      data: { gmailId: string };
    }) => {
      if (call.data.gmailId === idOf(NAVER, 101)) throw new Error("db down");
      return create(call as never);
    }) as never);
    expect(await poll()).toMatchObject({ inserted: 1, errors: 1 });
    failing.mockRestore();
    downloads();

    await poll();

    expect(downloads()).toEqual([[101]]);
    expect(rowFor(101)?.body).toBe("first try");
  });

  it("does not bring back an empty row for a message deleted while the poll ran", async () => {
    fakeServer.add("INBOX", { uid: 101 });
    await poll();
    const { prisma } = await import("../db.js");
    const list = prisma.emailMessage.findMany.bind(prisma.emailMessage);
    vi.spyOn(prisma.emailMessage, "findMany").mockImplementationOnce((async (call: never) => {
      const rows = await list(call);
      db.tables.emailMessage = [];
      return rows;
    }) as never);

    await poll();

    expect(localIds(db)).toEqual([]);
  });
});

describe("a renumbered mailbox", () => {
  it("is read in full once: a UID under a new UIDVALIDITY is another message", async () => {
    fakeServer.add("INBOX", { uid: 101, body: "old numbering" });
    await poll();
    downloads();
    // What the B2b repair leaves behind: the old row re-keyed, the new value stored.
    const old = rowFor(101);
    if (old) old.gmailId = `${idOf(NAVER, 101)}#uv1000.1`;
    fakeServer.folder("INBOX").uidValidity = 2000n;
    fakeServer.folder("INBOX").messages.clear();
    fakeServer.add("INBOX", { uid: 101, body: "new numbering" });

    await poll({ inboxUidValidity: "2000" });
    expect(downloads()).toEqual([[101]]);
    expect(rowFor(101)?.body).toBe("new numbering");

    await poll({ inboxUidValidity: "2000" });
    expect(downloads()).toEqual([]);
  });
});

describe("rows stored before this process started", () => {
  it("are read in full again a few per poll, the newest first, then never", async () => {
    const uids = Array.from({ length: BODY_RECHECKS_PER_POLL + 2 }, (_, i) => 101 + i);
    storedEarlier(uids);

    await poll();
    const [first] = downloads();
    expect(first).toHaveLength(BODY_RECHECKS_PER_POLL);
    expect(first).not.toContain(101);
    expect(first).not.toContain(102);

    await poll();
    expect(downloads().map((asked) => [...asked].sort())).toEqual([[101, 102]]);
    expect(rowFor(101)?.body).toBe("Body 101");

    await poll();
    expect(downloads()).toEqual([]);
  });

  it("does not count a new message against that cap", async () => {
    storedEarlier(Array.from({ length: BODY_RECHECKS_PER_POLL }, (_, i) => 101 + i));
    fakeServer.add("INBOX", { uid: 201 });
    fakeServer.add("INBOX", { uid: 202 });

    await poll();

    expect(downloads()[0]).toHaveLength(BODY_RECHECKS_PER_POLL + 2);
  });

  it("gives up on a stored message whose save keeps failing", async () => {
    storedEarlier([101]);
    const { prisma } = await import("../db.js");
    vi.spyOn(prisma.emailMessage, "update").mockRejectedValue(new Error("db down"));
    const asked: number[][] = [];
    for (let i = 0; i < 6; i++) {
      await poll();
      asked.push(...downloads());
    }

    expect(asked).toEqual([[101], [101], [101]]);
  });
});

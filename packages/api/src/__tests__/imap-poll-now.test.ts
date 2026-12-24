/** The Sync button for IMAP mailboxes: imap-poll-now.ts and imap-only-sync.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; provider: string; lastSyncedAt: Date | null }>,
  refused: 0,
  primary: null as { id: string } | null,
  sync: vi.fn(),
  notify: vi.fn(),
  summarize: vi.fn(async (..._args: unknown[]) => 0),
  linked: vi.fn(async (_userId: string) => ({ newCount: 0 })),
  bgDisabled: vi.fn(() => false),
  findMany: vi.fn(),
}));

vi.mock("../db.js", () => {
  const prisma = {
    linkedInboxAccount: {
      findMany: (args: unknown) => {
        m.findMany(args);
        return Promise.resolve(m.rows);
      },
      count: () => Promise.resolve(m.refused),
    },
    userToken: { findFirst: () => Promise.resolve(m.primary) },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/imap-accounts.js", () => ({
  syncImapAccountsForUser: (...args: unknown[]) => m.sync(...args),
}));
vi.mock("../mail/email-sync.js", () => ({
  summarizeUnsummarizedEmails: (...args: unknown[]) => m.summarize(...args),
  syncLinkedInboxesForUser: (userId: string) => m.linked(userId),
}));
vi.mock("../notify/conversations-updated.js", () => ({
  notifyConversationsUpdated: (...args: unknown[]) => m.notify(...args),
}));
vi.mock("../scheduler-heartbeat.js", () => ({
  isBackgroundAgentsDisabled: () => m.bgDisabled(),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { MIN_POLL_GAP_MS, POLL_WAIT_MS, pollImapMailboxesNow } = await import(
  "../mail/imap-poll-now.js"
);
const { imapOnlySync } = await import("../mail/imap-only-sync.js");
const { IMAP_PROVIDERS } = await import("../mail/imap-providers.js");

const USER = "user-1";
const naver = (id = "row-1", lastSyncedAt: Date | null = null) => ({
  id,
  provider: "NAVER",
  lastSyncedAt,
});
const read = (inserted: number) => ({ fetched: 5, inserted, classified: inserted, errors: 0 });
const FAILED = { fetched: 0, inserted: 0, classified: 0, errors: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  m.rows = [naver()];
  m.refused = 0;
  m.primary = null;
  m.bgDisabled.mockReturnValue(false);
  m.sync.mockResolvedValue(read(2));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("pollImapMailboxesNow", () => {
  it("polls each of the caller's mailboxes and wakes the clients on new mail", async () => {
    m.rows = [naver("a"), naver("b")];
    expect(await pollImapMailboxesNow(USER)).toEqual({ mailboxes: 2, inserted: 4, failure: null });
    expect(m.sync).toHaveBeenCalledWith(USER, IMAP_PROVIDERS.NAVER, { rowId: "a" });
    expect(m.sync).toHaveBeenCalledWith(USER, IMAP_PROVIDERS.NAVER, { rowId: "b" });
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: USER }) }),
    );
    expect(m.notify).toHaveBeenCalledWith(USER);
  });

  it("leaves a mailbox synced a moment ago alone", async () => {
    m.rows = [naver("a", new Date(Date.now() - MIN_POLL_GAP_MS / 2))];
    expect(await pollImapMailboxesNow(USER)).toEqual({ mailboxes: 1, inserted: 0, failure: null });
    expect(m.sync).not.toHaveBeenCalled();
  });

  it("does not log in from a process that does not run the scheduler", async () => {
    m.bgDisabled.mockReturnValue(true);
    expect((await pollImapMailboxesNow(USER)).mailboxes).toBe(1);
    expect(m.sync).not.toHaveBeenCalled();
  });

  it("says why when no mailbox could be read, and stays quiet when one could", async () => {
    m.sync.mockResolvedValue(FAILED);
    expect((await pollImapMailboxesNow(USER)).failure).toBe("unavailable");
    m.refused = 1;
    expect((await pollImapMailboxesNow(USER)).failure).toBe("auth");
    m.rows = [naver("a"), naver("b")];
    m.sync.mockResolvedValueOnce(FAILED).mockResolvedValueOnce(read(0));
    expect((await pollImapMailboxesNow(USER)).failure).toBeNull();
  });

  it("answers after the wait when a mailbox hangs, and never rejects", async () => {
    vi.useFakeTimers();
    m.sync.mockReturnValue(new Promise(() => {}));
    const slow = pollImapMailboxesNow(USER);
    await vi.advanceTimersByTimeAsync(POLL_WAIT_MS);
    expect(await slow).toEqual({ mailboxes: 1, inserted: 0, failure: null });
    vi.useRealTimers();
    m.sync.mockRejectedValue(new Error("db down"));
    expect((await pollImapMailboxesNow(USER)).failure).toBe("unavailable");
  });
});

describe("imapOnlySync", () => {
  const polled = (over = {}) =>
    Promise.resolve({ mailboxes: 1, inserted: 3, failure: null, ...over });

  it("answers for a user without Google instead of failing on Gmail", async () => {
    expect(await imapOnlySync(USER, polled())).toEqual({ synced: 3, newCount: 3, source: "imap" });
    expect(m.summarize).toHaveBeenCalledWith(USER, 10);
  });

  it("leaves the Gmail path to a user with a primary account or no IMAP mailbox", async () => {
    expect(await imapOnlySync(USER, polled({ mailboxes: 0, inserted: 0 }))).toBeNull();
    m.primary = { id: "token" };
    expect(await imapOnlySync(USER, polled())).toBeNull();
    expect(m.summarize).not.toHaveBeenCalled();
  });

  it("names the mail account, not Gmail, when the password was refused", async () => {
    expect(await imapOnlySync(USER, polled({ inserted: 0, failure: "auth" }))).toEqual({
      error: "Your mail account is not connected. Reconnect it in Settings.",
      code: "PROVIDER_AUTH_FAILED",
    });
  });
});

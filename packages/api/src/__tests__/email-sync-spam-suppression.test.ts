/**
 * docs/design/mail-cleanup-actions.md (PR2, design §5; bug 5): the spam-lane
 * sweep does not read back a mail a live clean-up action took out of the inbox.
 * Archiving a spam-lane row used to be an INBOX-removal no-op plus a row delete,
 * so the next sweep re-ingested it. Everything else the sweep fetched is kept.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  fetch: vi.fn(),
  persist: vi.fn(async () => ({ emailId: "e", isNew: true })),
  suppressed: vi.fn(async () => new Set<string>()),
  stored: vi.fn(async () => new Map<string, unknown>()),
}));

vi.mock("../mail/gmail-fetch.js", () => ({
  fetchGmailEmails: m.fetch,
  fetchCurrentHistoryId: vi.fn(),
  fetchGmailEmailById: vi.fn(),
  fetchGmailHistory: vi.fn(),
}));
vi.mock("../mail/stored-mails.js", () => ({ storedMails: m.stored }));
vi.mock("../judge/email-firewall.js", () => ({ persistGmailEmail: m.persist }));
vi.mock("../mail/mail-action-ledger.js", () => ({ suppressedProviderIds: m.suppressed }));
vi.mock("../resolve-user-email.js", () => ({ resolveUserEmail: vi.fn(async () => "me@x.com") }));
vi.mock("../db.js", () => ({ prisma: {}, db: {} }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { syncSpamLane } = await import("../mail/email-sync.js");

const spam = (id: string) => ({ gmailId: id, labels: ["SPAM"] });

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  m.fetch.mockResolvedValue([spam("gm-1"), spam("gm-2"), spam("gm-3")]);
  m.suppressed.mockResolvedValue(new Set());
});

describe("syncSpamLane", () => {
  it("reads the newest spam once and persists all of it when nothing is suppressed", async () => {
    expect(await syncSpamLane("u1")).toBe(3);
    expect(m.fetch).toHaveBeenCalledWith("u1", 10, "in:spam");
    expect(m.persist).toHaveBeenCalledTimes(3);
  });

  it("skips the ids a live clean-up action took out of the inbox", async () => {
    m.suppressed.mockResolvedValue(new Set(["gm-2"]));
    expect(await syncSpamLane("u1")).toBe(2);
    expect(m.suppressed).toHaveBeenCalledWith("u1", ["gm-1", "gm-2", "gm-3"]);
    const persistedIds = m.persist.mock.calls.map(
      (call) => (call as unknown[])[1] as { gmailId: string },
    );
    expect(persistedIds.map((email) => email.gmailId)).toEqual(["gm-1", "gm-3"]);
  });

  it("keeps the sweep as it was when the ledger cannot be read (fail-open)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.suppressed.mockRejectedValueOnce(new Error("pooler dropped"));
    expect(await syncSpamLane("u1")).toBe(3);
  });

  it("asks for the stored rows of the batch in one read, and does without when it fails", async () => {
    const row = { id: "e-2" };
    m.stored.mockResolvedValueOnce(new Map([["gm-2", row]]));
    await syncSpamLane("u1");
    expect(m.stored).toHaveBeenCalledExactlyOnceWith("u1", ["gm-1", "gm-2", "gm-3"]);
    const passed = () =>
      m.persist.mock.calls.map((call) => ((call as unknown[])[2] as { stored?: unknown }).stored);
    expect(passed()).toEqual([undefined, row, undefined]);

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.persist.mockClear();
    m.stored.mockRejectedValueOnce(new Error("pooler dropped"));
    expect(await syncSpamLane("u1")).toBe(3);
    expect(passed()).toEqual([undefined, undefined, undefined]);
  });

  it("does nothing with the spam lane off, and answers 0 for a dead grant", async () => {
    vi.stubEnv("SPAM_INTAKE_ENABLED", "false");
    expect(await syncSpamLane("u1")).toBe(0);
    expect(m.fetch).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    m.fetch.mockResolvedValueOnce(null);
    expect(await syncSpamLane("u1")).toBe(0);
  });
});

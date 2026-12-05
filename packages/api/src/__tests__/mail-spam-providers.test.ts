/**
 * docs/design/mail-cleanup-actions.md (PR2), provider seam markSpam / unmarkSpam:
 *   - Gmail: +SPAM −INBOX and the reverse through messages.modify, and the label
 *     change of up to 500 ids in one messages.batchModify (inside gmail.modify);
 *   - Outlook: a Graph move to junkemail / inbox;
 *   - providers with no action surface (KLORN, an IMAP preset with its flags off): unsupported.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const g = vi.hoisted(() => ({
  modify: vi.fn(async () => ({})),
  batchModify: vi.fn(async () => ({})),
  resolveMailClient: vi.fn(async () => ({ client: "oauth" })),
  markInboxForReconnect: vi.fn(async () => {}),
  isGoogleAuthError: vi.fn(() => false),
  resolveOutlookBearer: vi.fn(),
}));

vi.mock("googleapis", () => ({
  google: {
    gmail: () => ({ users: { messages: { modify: g.modify, batchModify: g.batchModify } } }),
  },
}));
vi.mock("../mail/gmail.js", () => ({
  resolveMailClient: g.resolveMailClient,
  markInboxForReconnect: g.markInboxForReconnect,
  isGoogleAuthError: g.isGoogleAuthError,
  markLinkedInboxForReconnect: vi.fn(async () => {}),
}));
vi.mock("../mail/outlook-token.js", () => ({ resolveOutlookBearer: g.resolveOutlookBearer }));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const labels = await import("../mail/gmail-label-actions.js");
const { outlookMailActions } = await import("../mail/providers/outlook.js");
const { unsupportedMailActions } = await import("../mail/providers/unsupported.js");

beforeEach(() => {
  vi.clearAllMocks();
  g.resolveMailClient.mockResolvedValue({ client: "oauth" });
  g.isGoogleAuthError.mockReturnValue(false);
  g.resolveOutlookBearer.mockResolvedValue({ accessToken: "at", email: "me@outlook.com" });
  fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({}) });
});

describe("Gmail spam labels", () => {
  it("report spam adds SPAM and removes INBOX, in the mail's own account", async () => {
    expect(await labels.markSpamGmail("u1", "gm-1", "acc-2")).toEqual({ success: true });
    expect(g.resolveMailClient).toHaveBeenCalledWith("u1", "acc-2");
    expect(g.modify).toHaveBeenCalledWith({
      userId: "me",
      id: "gm-1",
      requestBody: { addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] },
    });
  });

  it("not spam is the reverse", async () => {
    await labels.unmarkSpamGmail("u1", "gm-1", null);
    expect(g.modify).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: { addLabelIds: ["INBOX"], removeLabelIds: ["SPAM"] },
      }),
    );
  });

  it("answers not connected without a client, and flags reconnect on an auth error", async () => {
    g.resolveMailClient.mockResolvedValueOnce(null as never);
    expect(await labels.markSpamGmail("u1", "gm-1")).toEqual({ error: "Gmail not connected." });
    g.isGoogleAuthError.mockReturnValue(true);
    g.modify.mockRejectedValueOnce(new Error("invalid_grant"));
    expect("error" in (await labels.markSpamGmail("u1", "gm-1", "acc-2"))).toBe(true);
    expect(g.markInboxForReconnect).toHaveBeenCalledWith("u1", "acc-2");
  });

  it("throws any other failure (never a soft answer the caller would treat as done)", async () => {
    g.modify.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: 500 }));
    await expect(labels.markSpamGmail("u1", "gm-1")).rejects.toThrow("boom");
  });
});

describe("Gmail batchModify", () => {
  it("sends one call for up to 500 ids", async () => {
    const ids = Array.from({ length: 500 }, (_, i) => `gm-${i}`);
    expect(await labels.batchModifyGmail("u1", ids, labels.ARCHIVE_CHANGE, null)).toEqual({
      success: true,
    });
    expect(g.batchModify).toHaveBeenCalledTimes(1);
    expect(g.batchModify).toHaveBeenCalledWith({
      userId: "me",
      requestBody: { ids, addLabelIds: [], removeLabelIds: ["INBOX"] },
    });
  });

  it("refuses more than 500 ids and makes no call for none", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => `gm-${i}`);
    await expect(labels.batchModifyGmail("u1", ids, labels.SPAM_CHANGE)).rejects.toThrow();
    expect(await labels.batchModifyGmail("u1", [], labels.SPAM_CHANGE)).toEqual({ success: true });
    expect(g.batchModify).not.toHaveBeenCalled();
  });
});

describe("Outlook spam moves", () => {
  it.each([
    ["markSpam", "junkemail"],
    ["unmarkSpam", "inbox"],
  ] as const)("%s moves the message to %s by its immutable id", async (step, folder) => {
    const result = await outlookMailActions[step]("u1", "outlook:me@outlook.com:AAMk-1", "acc-ol");
    expect(result).toEqual({ success: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.microsoft.com/v1.0/me/messages/AAMk-1/move");
    expect(JSON.parse(init.body)).toEqual({ destinationId: folder });
    expect(init.headers.Prefer).toBe('IdType="ImmutableId"');
  });
});

describe("providers without the action", () => {
  it.each(["KLORN", "NAVER"] as const)("%s answers unsupported for both", async (provider) => {
    const actions = unsupportedMailActions(provider);
    expect(await actions.markSpam("u1", "id", "row")).toEqual({
      unsupported: true,
      error: "This mailbox's provider does not support report spam from Klorn yet.",
    });
    expect("unsupported" in (await actions.unmarkSpam("u1", "id", "row"))).toBe(true);
  });
});

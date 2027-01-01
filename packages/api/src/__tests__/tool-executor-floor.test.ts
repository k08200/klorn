/**
 * Floor enforcement at the tool-executor seam.
 *
 * Locks down the property the doctrine depends on: a floor action
 * (`send_email`) cannot reach its side-effect path without a verified
 * ActionReceipt. The receipt's payloadHash must match a fresh hash of
 * the about-to-execute bytes; mismatch throws and refuses execution.
 *
 * The Gmail send call is mocked so this stays a unit test (no token,
 * no network). The assertion is on the floor — does executeToolCall
 * refuse / pass through correctly given the receipt state?
 */

import { describe, expect, it, vi } from "vitest";
import {
  mintReceipt,
  RECEIPT_SCHEMA_VERSION,
  sendEmailPayloadHash,
} from "../judge/attention-floor.js";

// Mock everything tool-executor pulls in that would touch external state.
// We only care about the floor guard at the send_email seam.
const sendEmailMock = vi.fn(async () => ({ success: true, messageId: "msg-1" }));
// Source-email lookup send_email uses to resolve the linked inbox account.
const findFirstMock = vi.fn(
  async (): Promise<{
    linkedInboxAccountId: string | null;
    gmailId?: string;
    threadId?: string | null;
  } | null> => null,
);
// The original's live RFC 822 headers, read only for an unattended reply.
const getReplyHeadersMock = vi.fn(async (..._args: unknown[]) => ({
  messageId: "<orig@x.example>",
  references: "<root@x.example>",
}));

vi.mock("../mail/gmail.js", () => ({
  GMAIL_TOOLS: [],
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
  getReplyHeaders: (...args: unknown[]) => getReplyHeadersMock(...args),
  listEmails: vi.fn(),
  readEmail: vi.fn(),
  markAsRead: vi.fn(),
  classifyEmails: vi.fn(),
}));
// The sent-mail ledger: an agent send must be recorded with its origin so the
// relationship layer can tell it from mail the user wrote.
const recordSentMock = vi.fn(async (..._args: unknown[]) => {});
vi.mock("../mail/sent-messages.js", () => ({
  recordSentMessage: (...args: unknown[]) => recordSentMock(...args),
}));
vi.mock("../db.js", () => ({
  prisma: {
    emailMessage: { findFirst: (...args: unknown[]) => findFirstMock(...args) },
    // The provider dispatch resolves a linked id to its provider row.
    linkedInboxAccount: { findFirst: async () => ({ provider: "GOOGLE" }) },
  },
  db: {},
}));
vi.mock("../pim/calendar.js", () => ({
  CALENDAR_TOOLS: [],
  createEvent: vi.fn(),
  deleteEvent: vi.fn(),
  listEvents: vi.fn(),
  checkConflicts: vi.fn(),
}));
vi.mock("../pim/meeting.js", () => ({
  MEETING_TOOLS: [],
  getUpcomingMeetings: vi.fn(),
  joinMeeting: vi.fn(),
  summarizeMeeting: vi.fn(),
}));
vi.mock("../pim/briefing.js", () => ({ BRIEFING_TOOLS: [] }));
vi.mock("../learning/memory.js", () => ({
  MEMORY_TOOLS: [],
  forget: vi.fn(),
  recall: vi.fn(),
  remember: vi.fn(),
}));
vi.mock("../agentcore/skill-executor.js", () => ({
  SKILL_TOOLS: [],
  executeSkill: vi.fn(),
  listUserSkills: vi.fn(),
}));
vi.mock("../agentcore/skill-recorder.js", () => ({ recordSkill: vi.fn() }));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForCalendarEvent: vi.fn(),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../agentcore/agent-mode.js", () => ({ AGENT_MODES: [] }));
vi.mock("../billing/stripe.js", () => ({
  planHasFeature: () => true,
  TOOL_FEATURE_MAP: {},
}));
vi.mock("../agentcore/tool-result-budget.js", () => ({
  capToolResult: (s: string) => s,
}));
vi.mock("../untrusted.js", () => ({
  wrapUntrusted: (s: string) => s,
}));
vi.mock("../utilities.js", () => ({
  UTILITY_TOOLS: [],
  calculate: vi.fn(),
  convertCurrency: vi.fn(),
  generatePassword: vi.fn(),
  shortenUrl: vi.fn(),
  translate: vi.fn(),
}));

const { executeToolCall, FloorReceiptRequiredError } = await import(
  "../agentcore/tool-executor.js"
);
const { ActionReceiptMismatchError } = await import("../judge/attention-floor.js");

const userId = "user-1";

describe("executeToolCall — floor enforcement for send_email", () => {
  const args = {
    to: "alice@example.com",
    subject: "Re: Q3 plan",
    body: "Sounds good.",
  };
  const receiptFor = () =>
    mintReceipt({
      action: "send_email",
      inputHash: "",
      payloadHash: sendEmailPayloadHash(args),
      target: args.to,
      approvedAt: new Date("2026-06-04T09:00:00Z"),
      approvedBy: userId,
    });

  it("refuses with FloorReceiptRequiredError when no receipt is provided", async () => {
    await expect(executeToolCall(userId, "send_email", args)).rejects.toBeInstanceOf(
      FloorReceiptRequiredError,
    );
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("refuses with FloorReceiptRequiredError when receipt is explicitly null", async () => {
    await expect(executeToolCall(userId, "send_email", args, null)).rejects.toBeInstanceOf(
      FloorReceiptRequiredError,
    );
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("executes when the receipt matches the payload exactly", async () => {
    sendEmailMock.mockClear();
    const payloadHash = sendEmailPayloadHash(args);
    const receipt = mintReceipt({
      action: "send_email",
      inputHash: "",
      payloadHash,
      target: args.to,
      approvedAt: new Date("2026-06-04T09:00:00Z"),
      approvedBy: userId,
    });
    const result = await executeToolCall(userId, "send_email", args, receipt);
    expect(JSON.parse(result)).toMatchObject({ success: true });
    expect(sendEmailMock).toHaveBeenCalledOnce();
    // No in_reply_to_email_id → no source lookup → primary account (undefined).
    expect(sendEmailMock).toHaveBeenCalledWith(userId, args.to, args.subject, args.body, [], {
      linkedInboxAccountId: undefined,
    });
  });

  it("routes the send through the linked inbox when in_reply_to_email_id resolves to one", async () => {
    sendEmailMock.mockClear();
    findFirstMock.mockClear();
    findFirstMock.mockResolvedValueOnce({ linkedInboxAccountId: "linked-abc" });
    // The routing arg is NOT part of the payload hash — the receipt still
    // verifies over {to,subject,body}, so the floor is unaffected.
    const receipt = mintReceipt({
      action: "send_email",
      inputHash: "",
      payloadHash: sendEmailPayloadHash(args),
      target: args.to,
      approvedAt: new Date("2026-06-04T09:00:00Z"),
      approvedBy: userId,
    });
    const result = await executeToolCall(
      userId,
      "send_email",
      { ...args, in_reply_to_email_id: "email-42" },
      receipt,
    );
    expect(JSON.parse(result)).toMatchObject({ success: true });
    expect(findFirstMock).toHaveBeenCalledOnce();
    expect(sendEmailMock).toHaveBeenCalledWith(userId, args.to, args.subject, args.body, [], {
      linkedInboxAccountId: "linked-abc",
    });
  });

  it("leaves an agent's send unthreaded and unmarked: the receipt does not cover the thread (A4)", async () => {
    sendEmailMock.mockClear();
    getReplyHeadersMock.mockClear();
    findFirstMock.mockResolvedValueOnce({
      linkedInboxAccountId: null,
      gmailId: "g-42",
      threadId: "t-42",
    });
    await executeToolCall(
      userId,
      "send_email",
      { ...args, in_reply_to_email_id: "email-42" },
      receiptFor(),
    );
    expect(sendEmailMock).toHaveBeenCalledWith(userId, args.to, args.subject, args.body, [], {
      linkedInboxAccountId: undefined,
    });
    expect(getReplyHeadersMock).not.toHaveBeenCalled();
  });

  it("threads an unattended reply into the original conversation and marks it (RFC 3834)", async () => {
    sendEmailMock.mockClear();
    findFirstMock.mockClear();
    findFirstMock.mockResolvedValueOnce({
      linkedInboxAccountId: "linked-abc",
      gmailId: "g-42",
      threadId: "t-42",
    });
    await executeToolCall(
      userId,
      "send_email",
      { ...args, in_reply_to_email_id: "email-42" },
      receiptFor(),
      { sentOrigin: "auto_reply" },
    );
    expect(getReplyHeadersMock).toHaveBeenCalledWith(userId, "g-42", "linked-abc");
    expect(sendEmailMock).toHaveBeenCalledWith(userId, args.to, args.subject, args.body, [], {
      threadId: "t-42",
      inReplyTo: "<orig@x.example>",
      references: "<root@x.example> <orig@x.example>",
      linkedInboxAccountId: "linked-abc",
      autoSubmitted: "auto-replied",
    });
  });

  it("never sends an unattended reply without the user's own source mail", async () => {
    for (const extra of [{ in_reply_to_email_id: "gone" }, {}]) {
      sendEmailMock.mockClear();
      if ("in_reply_to_email_id" in extra) findFirstMock.mockResolvedValueOnce(null);
      const result = await executeToolCall(
        userId,
        "send_email",
        { ...args, ...extra },
        receiptFor(),
        { sentOrigin: "auto_reply" },
      );
      expect(JSON.parse(result), JSON.stringify(extra)).toMatchObject({
        error: expect.any(String),
      });
      expect(sendEmailMock).not.toHaveBeenCalled();
    }
  });

  it("sends nothing when in_reply_to_email_id resolves to nothing: the account is not known", async () => {
    sendEmailMock.mockClear();
    findFirstMock.mockClear();
    findFirstMock.mockResolvedValueOnce(null); // stale / foreign id → no row
    const receipt = mintReceipt({
      action: "send_email",
      inputHash: "",
      payloadHash: sendEmailPayloadHash(args),
      target: args.to,
      approvedAt: new Date("2026-06-04T09:00:00Z"),
      approvedBy: userId,
    });
    const result = await executeToolCall(
      userId,
      "send_email",
      { ...args, in_reply_to_email_id: "does-not-exist" },
      receipt,
    );
    expect(JSON.parse(result)).toMatchObject({ error: expect.any(String) });
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  describe("sent-mail origin", () => {
    it("records an approved send as origin approved, keyed by the provider message id", async () => {
      recordSentMock.mockClear();
      sendEmailMock.mockResolvedValueOnce({ success: true, messageId: "msg-9", threadId: "th-9" });
      await executeToolCall(userId, "send_email", args, receiptFor());
      expect(recordSentMock).toHaveBeenCalledOnce();
      expect(recordSentMock).toHaveBeenCalledWith(userId, {
        gmailId: "msg-9",
        threadId: "th-9",
        to: args.to,
        subject: args.subject,
        sentAt: expect.any(Date),
        inbox: "primary",
        origin: "approved",
        text: args.body,
      });
    });

    it("records the linked inbox the agent sent from", async () => {
      recordSentMock.mockClear();
      findFirstMock.mockResolvedValueOnce({ linkedInboxAccountId: "linked-abc" });
      sendEmailMock.mockResolvedValueOnce({ success: true, messageId: "msg-10", threadId: null });
      await executeToolCall(
        userId,
        "send_email",
        { ...args, in_reply_to_email_id: "email-42" },
        receiptFor(),
      );
      expect(recordSentMock).toHaveBeenCalledWith(
        userId,
        expect.objectContaining({ gmailId: "msg-10", inbox: "linked-abc", origin: "approved" }),
      );
    });

    it("records the origin the trusted caller passes, never one from tool args", async () => {
      recordSentMock.mockClear();
      sendEmailMock.mockResolvedValueOnce({ success: true, messageId: "msg-11", threadId: null });
      findFirstMock.mockResolvedValueOnce({
        linkedInboxAccountId: null,
        gmailId: "g-1",
        threadId: "t-1",
      });
      await executeToolCall(
        userId,
        "send_email",
        { ...args, origin: "user", in_reply_to_email_id: "email-1" },
        receiptFor(),
        { sentOrigin: "auto_reply" },
      );
      expect(recordSentMock).toHaveBeenCalledWith(
        userId,
        expect.objectContaining({ gmailId: "msg-11", origin: "auto_reply" }),
      );
    });

    it("a failed record never turns a sent mail into a send error (no retry, no double send)", async () => {
      recordSentMock.mockClear();
      recordSentMock.mockRejectedValueOnce(new Error("db down"));
      sendEmailMock.mockResolvedValueOnce({ success: true, messageId: "msg-12", threadId: null });
      const result = await executeToolCall(userId, "send_email", args, receiptFor());
      expect(JSON.parse(result)).toMatchObject({ success: true, messageId: "msg-12" });
    });

    it("records nothing when the send failed or returned no message id", async () => {
      recordSentMock.mockClear();
      sendEmailMock.mockResolvedValueOnce({ error: "Gmail not connected." });
      await executeToolCall(userId, "send_email", args, receiptFor());
      sendEmailMock.mockResolvedValueOnce({ success: true });
      await executeToolCall(userId, "send_email", args, receiptFor());
      expect(recordSentMock).not.toHaveBeenCalled();
    });
  });

  it("throws ActionReceiptMismatchError when the body has been mutated post-approve", async () => {
    sendEmailMock.mockClear();
    // Receipt was minted for "Sounds good." but executor is asked to send
    // a single-character mutation. The verify must catch this.
    const approvedHash = sendEmailPayloadHash(args);
    const receipt = mintReceipt({
      action: "send_email",
      inputHash: "",
      payloadHash: approvedHash,
      target: args.to,
      approvedAt: new Date("2026-06-04T09:00:00Z"),
      approvedBy: userId,
    });
    const mutated = { ...args, body: "Sounds good!" };
    await expect(executeToolCall(userId, "send_email", mutated, receipt)).rejects.toBeInstanceOf(
      ActionReceiptMismatchError,
    );
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("throws ActionReceiptMismatchError when receipt is for a different action class", async () => {
    sendEmailMock.mockClear();
    // delete_permanent receipt cannot authorize send_email. verifyReceipt
    // catches the action mismatch even when payloadHash happens to align
    // (which it wouldn't here, but the action check fires first).
    const receipt = mintReceipt({
      action: "delete_permanent",
      inputHash: "",
      payloadHash: "a".repeat(64),
      target: "msg-1",
      approvedAt: new Date("2026-06-04T09:00:00Z"),
      approvedBy: userId,
    });
    await expect(executeToolCall(userId, "send_email", args, receipt)).rejects.toBeInstanceOf(
      ActionReceiptMismatchError,
    );
    expect(sendEmailMock).not.toHaveBeenCalled();
  });
});

describe("executeToolCall — central floor guard covers every FLOOR_ACTION", () => {
  // The doctrine names three floor actions. send_email is the only one wired
  // as a callable tool today, but the guard must fail closed for the other
  // two as well — so adding their tool case later cannot ship a path that
  // side-steps the receipt. Without the central guard these names fall through
  // to the default branch and return {error: "Unknown function"} instead of
  // refusing, which is the silent bypass the floor exists to prevent.
  it("refuses delete_permanent without a receipt (fail-closed before the switch)", async () => {
    await expect(
      executeToolCall(userId, "delete_permanent", { gmailId: "msg-1" }),
    ).rejects.toBeInstanceOf(FloorReceiptRequiredError);
  });

  it("refuses forward_external without a receipt", async () => {
    await expect(
      executeToolCall(userId, "forward_external", { gmailId: "msg-1", to: "x@y.com" }),
    ).rejects.toBeInstanceOf(FloorReceiptRequiredError);
  });
});

describe("executeToolCall — non-floor tools ignore receipt requirements", () => {
  it("schema version is wired through the receipt — sanity check", () => {
    // If this fails, the receipt format has drifted and existing pending
    // approvals need re-approve. Catch it loud, not on prod.
    expect(RECEIPT_SCHEMA_VERSION).toBe("v1");
  });
});

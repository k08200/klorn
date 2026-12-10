import { beforeEach, describe, expect, it, vi } from "vitest";
import { customerReplyDeadline } from "../mail/customer-reply-deadline.js";
import { QUOTE_MESSAGE_FIELDS } from "../mail/gmail-quote-delivery.js";
import { listSenderLabels } from "../mail/sender-labels.js";

const mocks = vi.hoisted(() => ({
  findRows: vi.fn(),
  saveReplies: vi.fn(),
  gmailThread: vi.fn(),
  gmailMessage: vi.fn(),
  resolveMailClient: vi.fn(),
  reportSentError: vi.fn(),
}));

vi.mock("../db.js", () => ({
  prisma: {
    userToken: { findFirst: vi.fn(async () => ({ id: "primary-token" })) },
    linkedInboxAccount: { findMany: vi.fn(async () => [{ id: "linked" }]) },
    emailMessage: { findMany: mocks.findRows, updateMany: mocks.saveReplies },
  },
}));
vi.mock("../user-timezone.js", () => ({
  getUserTimeZone: vi.fn(async () => "America/Los_Angeles"),
}));
vi.mock("../mail/sender-labels.js", () => ({ listSenderLabels: vi.fn() }));
vi.mock("../mail/gmail.js", () => ({ resolveMailClient: mocks.resolveMailClient }));
vi.mock("../mail/sent-errors.js", () => ({ reportSentError: mocks.reportSentError }));
vi.mock("googleapis", () => ({
  google: {
    gmail: () => ({
      users: { threads: { get: mocks.gmailThread }, messages: { get: mocks.gmailMessage } },
    }),
  },
}));

import { todayCustomerReplies } from "../mail/today-customer-replies.js";

const receivedAt = new Date("2026-12-07T17:00:00Z");
const today = new Date("2026-12-07T22:00:00Z");
const tomorrow = new Date("2026-12-08T17:00:00Z");
const request = "Please reply by 5pm today with your estimate.";
const generalRequest = "Please reply by 5pm today.";
const row = {
  id: "inbound-db-id",
  gmailId: "gmail-inbound",
  threadId: "gmail-thread",
  linkedInboxAccountId: null,
  from: "Customer <customer@example.com>",
  subject: "Quote",
  body: request,
  snippet: null,
  receivedAt,
  category: "customer",
  listUnsubscribeMailto: null,
  listUnsubscribeUrl: null,
  labels: ["INBOX"],
};

const ACK = "Thanks, we received your request and are on it.";
const INLINE_QUOTE = "Here is our quote: $1,200 for the full job.";

function inbound(id = row.gmailId) {
  return {
    id,
    labelIds: ["INBOX"],
    internalDate: String(+receivedAt),
    payload: { headers: [{ name: "Message-ID", value: `<${id}@example.com>` }] },
  };
}

function sent(
  to: string,
  at: number,
  autoSubmitted?: string,
  refersTo = row.gmailId,
  id = "gmail-outbound",
) {
  return {
    id,
    labelIds: ["SENT"],
    internalDate: String(at),
    payload: {
      headers: [
        { name: "To", value: to },
        { name: "In-Reply-To", value: `<${refersTo}@example.com>` },
        ...(autoSubmitted ? [{ name: "Auto-Submitted", value: autoSubmitted }] : []),
      ],
    },
  };
}

type Sent = ReturnType<typeof sent>;

/** The single-message projection Gmail returns for a SENT reply. */
function full(mail: Sent, text: string, attachment?: string, extra: Record<string, unknown> = {}) {
  return {
    ...mail,
    threadId: row.threadId,
    payload: {
      mimeType: "multipart/mixed",
      headers: [...mail.payload.headers, { name: "Subject", value: "Re: Quote" }],
      parts: [
        {
          partId: "0",
          mimeType: "text/plain",
          filename: "",
          body: { size: Buffer.byteLength(text), data: Buffer.from(text).toString("base64url") },
        },
        ...(attachment
          ? [
              {
                partId: "1",
                mimeType: "application/pdf",
                filename: attachment,
                body: { size: 2048 },
              },
            ]
          : []),
      ],
    },
    ...extra,
  };
}

function serve(...messages: ReturnType<typeof full>[]) {
  mocks.gmailMessage.mockImplementation(async ({ id }: { id: string }) => ({
    data: messages.find((message) => message.id === id),
  }));
}

describe("customer deadline", () => {
  it("uses the received date and the user's zone", () => {
    expect(
      customerReplyDeadline(request, receivedAt, "America/Los_Angeles")?.dueAt.toISOString(),
    ).toBe("2026-12-08T01:00:00.000Z");
    expect(
      customerReplyDeadline(
        "오늘 오후 5시까지 견적 회신 부탁드립니다.",
        receivedAt,
        "America/Los_Angeles",
      )?.dueAt.toISOString(),
    ).toBe("2026-12-08T01:00:00.000Z");
  });

  it.each([
    "> Please reply by 5pm today",
    "Thanks!\nOn Monday, someone wrote:\nPlease reply by 5pm today",
    "I will reply by 5pm today.",
    "Please reply. Our meeting is tomorrow at 5pm.",
    "Please reply by tomorrow at 8.",
    "Please reply when you can; please pay the invoice by Friday.",
  ])("leaves unsupported or quoted deadlines out: %s", (text) => {
    expect(customerReplyDeadline(text, receivedAt, "America/Los_Angeles")).toBeNull();
  });
});

describe("today's customer replies and Gmail reconciliation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(listSenderLabels).mockResolvedValue([]);
    mocks.findRows.mockResolvedValue([row]);
    mocks.resolveMailClient.mockResolvedValue({});
    mocks.gmailThread.mockResolvedValue({ data: { messages: [inbound()] } });
  });

  it("shows the reason and deadline, and carries an unanswered request into the next local day", async () => {
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [
        {
          emailId: row.id,
          threadKey: '[null,"gmail-thread"]',
          from: row.from,
          subject: row.subject,
          reason: request,
          deadline: "5pm today",
          dueAt: "2026-12-08T01:00:00.000Z",
          overdue: false,
          linkedInboxAccountId: null,
        },
      ],
      gmailCheckIncomplete: false,
      nextCursor: null,
    });
    expect((await todayCustomerReplies("user", tomorrow)).replies[0]).toMatchObject({
      emailId: row.id,
      overdue: true,
    });
    expect(mocks.gmailThread).toHaveBeenCalledWith(
      expect.objectContaining({
        id: row.threadId,
        format: "full",
        fields: "messages(id,labelIds,internalDate,payload(headers(name,value)))",
      }),
      expect.any(Object),
    );
    expect(mocks.gmailMessage).not.toHaveBeenCalled();
  });

  it.each([
    request,
    "Could you send us a quote by 5pm today?",
    "Please confirm by 10am today. Please submit your quote by 5pm today.",
    "오늘 오후 5시까지 견적서 보내주세요.",
    "견적서는 오늘 오후 5시까지 보내주실 수 있나요?",
  ])("keeps an unlabeled quote request after an acknowledgement and closes it on delivery: %s", async (body) => {
    mocks.findRows.mockResolvedValue([{ ...row, category: "other", body }]);
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, dueAt: "2026-12-08T01:00:00.000Z", overdue: false }],
    });
    expect(await todayCustomerReplies("user", tomorrow)).toMatchObject({
      replies: [{ emailId: row.id, overdue: true }],
    });

    const ack = sent("customer@example.com", +tomorrow, undefined, row.gmailId, "gmail-ack");
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack] } });
    serve(full(ack, ACK));
    expect(await todayCustomerReplies("user", tomorrow)).toMatchObject({
      replies: [{ emailId: row.id, overdue: true, quoteStatus: "awaitingQuote" }],
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();

    const quote = sent(
      "customer@example.com",
      +tomorrow + 60_000,
      undefined,
      row.gmailId,
      "gmail-quote",
    );
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack, quote] } });
    serve(full(ack, ACK), full(quote, INLINE_QUOTE));
    expect((await todayCustomerReplies("user", tomorrow)).replies).toEqual([]);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: tomorrow },
    });
  });

  it("keeps a quote request after exactly one acknowledgement and proves it with one bounded read", async () => {
    const ack = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack] } });
    serve(full(ack, ACK));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "awaitingQuote" }],
      gmailCheckIncomplete: false,
    });
    expect(mocks.gmailMessage).toHaveBeenCalledTimes(1);
    expect(mocks.gmailMessage).toHaveBeenCalledWith(
      expect.objectContaining({ id: ack.id, format: "full", fields: QUOTE_MESSAGE_FIELDS }),
      expect.any(Object),
    );
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("keeps primary and linked quote requests on the same Gmail thread id apart", async () => {
    const linked = {
      ...row,
      id: "linked-id",
      gmailId: "linked-inbound",
      linkedInboxAccountId: "linked",
    };
    mocks.findRows.mockResolvedValue([row, linked]);
    const expected = (
      source: typeof row | typeof linked,
      inboxId: string | null,
      extra: Record<string, unknown> = {},
    ) => ({
      emailId: source.id,
      threadKey: JSON.stringify([inboxId, row.threadId]),
      from: row.from,
      subject: row.subject,
      reason: request,
      deadline: "5pm today",
      dueAt: "2026-12-08T01:00:00.000Z",
      overdue: false,
      ...extra,
      linkedInboxAccountId: inboxId,
    });
    const linkedThread = { data: { messages: [inbound(linked.gmailId)] } };

    // Both mailboxes are pending.
    mocks.gmailThread
      .mockResolvedValueOnce({ data: { messages: [inbound()] } })
      .mockResolvedValueOnce(linkedThread);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [expected(row, null), expected(linked, "linked")],
      gmailCheckIncomplete: false,
      nextCursor: null,
    });

    // The primary mailbox acknowledges; only its row awaits a quote.
    const ack = sent("customer@example.com", +today, undefined, row.gmailId, "gmail-ack");
    mocks.gmailThread
      .mockResolvedValueOnce({ data: { messages: [inbound(), ack] } })
      .mockResolvedValueOnce(linkedThread);
    serve(full(ack, ACK));
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [expected(row, null, { quoteStatus: "awaitingQuote" }), expected(linked, "linked")],
      gmailCheckIncomplete: false,
      nextCursor: null,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();

    // The primary mailbox delivers a real quote; only the linked row remains.
    const quote = sent(
      "customer@example.com",
      +today + 60_000,
      undefined,
      row.gmailId,
      "gmail-quote",
    );
    mocks.gmailThread
      .mockResolvedValueOnce({ data: { messages: [inbound(), ack, quote] } })
      .mockResolvedValueOnce(linkedThread);
    serve(full(ack, ACK), full(quote, INLINE_QUOTE));
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [expected(linked, "linked")],
      gmailCheckIncomplete: false,
      nextCursor: null,
    });
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: today },
    });
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", null);
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", "linked");
    expect(mocks.gmailThread.mock.calls.every(([params]) => params.id === row.threadId)).toBe(true);
  });

  it.each([
    ["a real inline quote", INLINE_QUOTE, undefined],
    ["a quote sentence that states its amount", "Our quote for the full job is $1,200.", undefined],
    [
      "a quote lead-in with an adjacent quote total line",
      "Here is our quote:\n\nQuote total: $450",
      undefined,
    ],
    ["a Korean quote amount sentence", "견적 금액은 450만원입니다.", undefined],
    ["a quote-named attachment", "Please find attached our quote.", "Quote-1042.pdf"],
  ])("closes a quote request on %s", async (_name, text, attachment) => {
    const reply = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), reply] } });
    serve(full(reply, text, attachment));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [],
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: today },
    });
  });

  it.each([
    [
      "quote only in the quoted history",
      "Thanks, we're on it.\n\nOn Mon, Customer wrote:\n> Here is our quote: $500",
      undefined,
    ],
    [
      "an earlier quote mentioned as history",
      "As mentioned earlier, our quote was $500.",
      undefined,
    ],
    ["a promise of a later quote", "We will send the quote tomorrow.", undefined],
    [
      "an attachment statement without a quote-named file",
      "Please find attached our quote.",
      "notes.pdf",
    ],
    [
      "a follow-up question back to the customer",
      "Could you confirm the quantity before we quote?",
      undefined,
    ],
    [
      "a quote update next to an unrelated deposit amount",
      "Here's our quote update. The $200 deposit for your last order was received.",
      undefined,
    ],
    [
      "a quote lead-in followed by an unrelated amount",
      "Here is our quote.\nThe $200 deposit was received.",
      undefined,
    ],
  ])("keeps a quote request awaiting a quote for %s", async (_name, text, attachment) => {
    const reply = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), reply] } });
    serve(full(reply, text, attachment));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "awaitingQuote" }],
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("keeps a quote request unverified and signals a partial check when the message read fails", async () => {
    const reply = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), reply] } });
    mocks.gmailMessage.mockRejectedValueOnce(new Error("timeout"));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "unverified" }],
      gmailCheckIncomplete: true,
    });
    expect(mocks.reportSentError).toHaveBeenCalledWith(
      "customer-replies.gmail-quote",
      expect.any(Error),
      "user",
    );
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it.each([
    ["a different message id", { id: "other-message" }],
    ["a different thread", { threadId: "other-thread" }],
    ["a different internal date", { internalDate: String(+today + 1) }],
    ["a draft label", { labelIds: ["SENT", "DRAFT"] }],
  ])("does not trust a fetched quote with %s", async (_name, extra) => {
    const reply = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), reply] } });
    mocks.gmailMessage.mockResolvedValueOnce({ data: full(reply, INLINE_QUOTE, undefined, extra) });
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "unverified" }],
      gmailCheckIncomplete: true,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("does not trust a fetched quote whose recipients no longer match the thread metadata", async () => {
    const reply = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), reply] } });
    mocks.gmailMessage.mockResolvedValueOnce({
      data: full(sent("someone-else@example.com", +today), INLINE_QUOTE),
    });
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "unverified" }],
      gmailCheckIncomplete: true,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("does not read quotes sent to unrelated recipients or the customer's own follow-up request", async () => {
    const elsewhere = sent("someone-else@example.com", +today, undefined, row.gmailId, "elsewhere");
    const followUp = {
      ...inbound("customer-follow-up"),
      internalDate: String(+today),
      payload: {
        headers: [
          { name: "Message-ID", value: "<customer-follow-up@example.com>" },
          { name: "In-Reply-To", value: `<${row.gmailId}@example.com>` },
          { name: "To", value: "customer@example.com" },
        ],
      },
    };
    mocks.gmailThread.mockResolvedValueOnce({
      data: { messages: [inbound(), elsewhere, followUp] },
    });
    serve(full(elsewhere, INLINE_QUOTE));
    const result = await todayCustomerReplies("user", today);
    expect(result).toMatchObject({ replies: [{ emailId: row.id }], gmailCheckIncomplete: false });
    expect(result.replies[0]?.quoteStatus).toBeUndefined();
    expect(mocks.gmailMessage).not.toHaveBeenCalled();
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("bounds quote proof reads per thread and stays unverified when replies remain unchecked", async () => {
    const replies = Array.from({ length: 5 }, (_, index) =>
      sent("customer@example.com", +today + index, undefined, row.gmailId, `ack-${index}`),
    );
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ...replies] } });
    serve(...replies.map((reply) => full(reply, ACK)));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "unverified" }],
      gmailCheckIncomplete: true,
    });
    expect(mocks.gmailMessage).toHaveBeenCalledTimes(3);
    expect(mocks.gmailMessage.mock.calls.map(([params]) => params.id)).toEqual([
      "ack-4",
      "ack-3",
      "ack-2",
    ]);
  });

  it.each([
    "Please reply by 5pm today to get your quote.",
    "Please reply by 5pm today. Could you send us a quote sometime?",
    "Thanks!\nOn Monday, someone wrote:\nCould you send us a quote by 5pm today?",
    "Could you send us a quote when you have time?",
    "Please reply by 5pm today about the estimate I sent you.",
    "The customer said please send us a quote by 5pm today.",
    "Please send us a quote by today at 5pm ET.",
    "견적서 보내주세요, 양식은 오늘 오후 5시까지 작성하면 됩니다.",
  ])("does not infer a quote request from unrelated or quoted text: %s", async (body) => {
    mocks.findRows.mockResolvedValueOnce([{ ...row, category: "other", body }]);
    expect((await todayCustomerReplies("user", today)).replies).toEqual([]);
    expect(mocks.gmailThread).not.toHaveBeenCalled();
  });

  it("does not infer customer requests from promotions", async () => {
    mocks.findRows.mockResolvedValueOnce([
      { ...row, category: "other", labels: ["INBOX", "CATEGORY_PROMOTIONS"] },
    ]);
    expect((await todayCustomerReplies("user", today)).replies).toEqual([]);
    expect(mocks.gmailThread).not.toHaveBeenCalled();
  });

  it("preserves an existing manual sender label", async () => {
    vi.mocked(listSenderLabels).mockResolvedValueOnce([
      { scope: "sender", value: "customer@example.com", category: "internal" },
    ]);
    expect((await todayCustomerReplies("user", today)).replies).toEqual([]);
    expect(mocks.gmailThread).not.toHaveBeenCalled();
  });

  it("removes and remembers a later Gmail reply to the customer only for the correct inbox", async () => {
    const general = { ...row, body: generalRequest };
    const linked = {
      ...general,
      id: "linked-id",
      gmailId: "linked-inbound",
      linkedInboxAccountId: "linked",
    };
    mocks.findRows.mockResolvedValueOnce([general, linked]);
    mocks.gmailThread
      .mockResolvedValueOnce({
        data: { messages: [inbound(), sent("customer@example.com", +today)] },
      })
      .mockResolvedValueOnce({ data: { messages: [inbound(linked.gmailId)] } });
    const result = await todayCustomerReplies("user", today);
    expect(result.replies.map(({ emailId }) => emailId)).toEqual([linked.id]);
    expect(result.replies[0]?.quoteStatus).toBeUndefined();
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", null);
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", "linked");
    expect(mocks.gmailMessage).not.toHaveBeenCalled();
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: today },
    });
  });

  it("keeps the request when the Gmail thread contains an earlier send, a forward elsewhere or an auto-ack", async () => {
    mocks.findRows.mockResolvedValueOnce([{ ...row, body: generalRequest }]);
    mocks.gmailThread.mockResolvedValueOnce({
      data: {
        messages: [
          inbound(),
          sent("customer@example.com", +receivedAt - 1000),
          sent("someone-else@example.com", +today),
          sent("customer@example.com", +today, "auto-replied"),
          sent("customer@example.com", +today, undefined, "other-mail"),
        ],
      },
    });
    expect((await todayCustomerReplies("user", today)).replies).toHaveLength(1);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
    expect(mocks.gmailMessage).not.toHaveBeenCalled();
  });

  it("keeps unverified requests visible during a Gmail outage", async () => {
    mocks.findRows.mockResolvedValueOnce([{ ...row, body: generalRequest }]);
    mocks.gmailThread.mockRejectedValueOnce(new Error("timeout"));
    const result = await todayCustomerReplies("user", today);
    expect(result).toMatchObject({
      replies: [{ emailId: row.id }],
      gmailCheckIncomplete: true,
    });
    expect(result.replies[0]?.quoteStatus).toBeUndefined();
  });

  it("marks a quote request unverified when the Gmail thread cannot be read", async () => {
    mocks.gmailThread.mockRejectedValueOnce(new Error("timeout"));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, quoteStatus: "unverified" }],
      gmailCheckIncomplete: true,
    });
  });

  it("does not close a request when the provider response omits the original message", async () => {
    mocks.gmailThread.mockResolvedValueOnce({
      data: { messages: [sent("customer@example.com", +today)] },
    });
    expect((await todayCustomerReplies("user", today)).replies).toHaveLength(1);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("can continue checking older mail without checking an unbounded number of threads", async () => {
    const batch = Array.from({ length: 26 }, (_, index) => ({
      ...row,
      id: `page-${index}`,
      body: "Hello",
    }));
    mocks.findRows.mockResolvedValueOnce(batch);
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [],
      nextCursor: "page-24",
    });
    expect(mocks.gmailThread).not.toHaveBeenCalled();
    await todayCustomerReplies("user", today, "page-24");
    expect(mocks.findRows).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { id: "page-24" }, skip: 1, take: 26 }),
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { customerReplyDeadline } from "../mail/customer-reply-deadline.js";
import { listSenderLabels } from "../mail/sender-labels.js";

const mocks = vi.hoisted(() => ({
  findRows: vi.fn(),
  saveReplies: vi.fn(),
  gmailThread: vi.fn(),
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
  google: { gmail: () => ({ users: { threads: { get: mocks.gmailThread } } }) },
}));

import { todayCustomerReplies } from "../mail/today-customer-replies.js";

const receivedAt = new Date("2026-12-07T17:00:00Z");
const today = new Date("2026-12-07T22:00:00Z");
const tomorrow = new Date("2026-12-08T17:00:00Z");
const request = "Please reply by 5pm today with your estimate.";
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

function inbound(id = row.gmailId) {
  return {
    id,
    labelIds: ["INBOX"],
    internalDate: String(+receivedAt),
    payload: { headers: [{ name: "Message-ID", value: `<${id}@example.com>` }] },
  };
}

function sent(to: string, at: number, autoSubmitted?: string, refersTo = row.gmailId) {
  return {
    id: "gmail-outbound",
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
  });

  it.each([
    request,
    "Could you send us a quote by 5pm today?",
    "Please confirm by 10am today. Please submit your quote by 5pm today.",
    "오늘 오후 5시까지 견적서 보내주세요.",
    "견적서는 오늘 오후 5시까지 보내주실 수 있나요?",
  ])("tracks an unlabeled quote request through rollover and Gmail reply: %s", async (body) => {
    mocks.findRows.mockResolvedValue([{ ...row, category: "other", body }]);
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, dueAt: "2026-12-08T01:00:00.000Z", overdue: false }],
    });
    expect(await todayCustomerReplies("user", tomorrow)).toMatchObject({
      replies: [{ emailId: row.id, overdue: true }],
    });
    mocks.gmailThread.mockResolvedValueOnce({
      data: { messages: [inbound(), sent("customer@example.com", +tomorrow)] },
    });
    expect((await todayCustomerReplies("user", tomorrow)).replies).toEqual([]);
    expect(mocks.saveReplies).toHaveBeenCalled();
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
    const linked = {
      ...row,
      id: "linked-id",
      gmailId: "linked-inbound",
      linkedInboxAccountId: "linked",
    };
    mocks.findRows.mockResolvedValueOnce([row, linked]);
    mocks.gmailThread
      .mockResolvedValueOnce({
        data: { messages: [inbound(), sent("customer@example.com", +today)] },
      })
      .mockResolvedValueOnce({ data: { messages: [inbound(linked.gmailId)] } });
    expect(
      (await todayCustomerReplies("user", today)).replies.map(({ emailId }) => emailId),
    ).toEqual([linked.id]);
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", null);
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", "linked");
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: today },
    });
  });

  it("keeps the request when the Gmail thread contains an earlier send, a forward elsewhere or an auto-ack", async () => {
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
  });

  it("keeps unverified requests visible during a Gmail outage", async () => {
    mocks.gmailThread.mockRejectedValueOnce(new Error("timeout"));
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id }],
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

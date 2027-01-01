import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rows: [] as object[],
  provider: "GOOGLE",
  sentMail: [] as object[],
  updateMany: vi.fn(async () => ({ count: 1 })),
  updateManyAndReturn: vi.fn(async () => [{ id: "mail" }]),
  createMany: vi.fn(async () => ({ count: 1 })),
  thread: vi.fn(),
  message: vi.fn(),
}));

vi.mock("../db.js", async () => {
  const { servesMailTexts } = await import("./helpers/mail-texts.js");
  return {
    prisma: {
      userToken: { findFirst: async () => (mocks.provider === "GOOGLE" ? { id: "token" } : null) },
      linkedInboxAccount: {
        findMany: async () =>
          mocks.provider === "GOOGLE" ? [] : [{ id: "imap-box", provider: mocks.provider }],
      },
      sentMessage: { findMany: async () => mocks.sentMail },
      emailMessage: {
        findMany: servesMailTexts(
          async (args: { select?: object; where?: { gmailQuoteManualDueAt?: unknown } }) =>
            Object.keys(args.select ?? {}).join() === "id" || args.where?.gmailQuoteManualDueAt
              ? []
              : mocks.rows,
        ),
        findFirst: async () => mocks.rows[0] ?? null,
        updateMany: mocks.updateMany,
        updateManyAndReturn: mocks.updateManyAndReturn,
      },
    },
  };
});
vi.mock("../privacy/account-write-check.js", () => ({
  writeUnlessWiped: async (_user: string, _since: Date, write: (tx: object) => unknown) =>
    write({ analyticsEvent: { createMany: mocks.createMany } }),
}));
vi.mock("../user-timezone.js", () => ({ getUserTimeZone: async () => "UTC" }));
vi.mock("../mail/sender-labels.js", () => ({ listSenderLabels: async () => [] }));
vi.mock("../mail/gmail.js", () => ({ resolveMailClient: async () => ({}) }));
vi.mock("../mail/sent-errors.js", () => ({ reportSentError: vi.fn() }));
vi.mock("googleapis", () => ({
  google: {
    gmail: () => ({ users: { threads: { get: mocks.thread }, messages: { get: mocks.message } } }),
  },
}));

import {
  resetThreadChecks,
  setCustomerReplyDone,
  todayCustomerReplies,
} from "../mail/today-customer-replies.js";

// A thread's last check is remembered; each test starts with none.
beforeEach(resetThreadChecks);

const receivedAt = new Date("2026-12-07T09:00:00Z");
const now = new Date("2026-12-07T15:00:00Z");
const PLAIN = "Please reply by 5pm today.";
const QUOTE = "Could you send me a quote for a garden gate?";

function mail(body: string) {
  mocks.rows = [
    {
      id: "mail",
      gmailId: "in",
      threadId: mocks.provider === "GOOGLE" ? "thread" : null,
      linkedInboxAccountId: mocks.provider === "GOOGLE" ? null : "imap-box",
      from: "Customer <customer@example.com>",
      subject: "Garden gate",
      body,
      snippet: null,
      receivedAt,
      category: "customer",
      listUnsubscribeMailto: null,
      listUnsubscribeUrl: null,
      labels: ["INBOX"],
      gmailQuoteManualDueAt: null,
      gmailCustomerReplyVerifiedAt: null,
    },
  ];
}

/** The owner's reply in Gmail, as the thread and the single message show it. */
function reply(text: string, file?: string) {
  const headers = [
    { name: "To", value: "customer@example.com" },
    { name: "In-Reply-To", value: "<in@example.com>" },
  ];
  const out = { id: "out", labelIds: ["SENT"], internalDate: String(+now - 3_600_000) };
  mocks.thread.mockResolvedValue({
    data: {
      messages: [
        {
          id: "in",
          labelIds: ["INBOX"],
          internalDate: String(+receivedAt),
          payload: { headers: [{ name: "Message-ID", value: "<in@example.com>" }] },
        },
        { ...out, payload: { headers } },
      ],
    },
  });
  mocks.message.mockResolvedValue({
    data: {
      ...out,
      threadId: "thread",
      payload: {
        mimeType: "multipart/mixed",
        headers: [...headers, { name: "Subject", value: "Re: Garden gate" }],
        parts: [
          {
            partId: "0",
            mimeType: "text/plain",
            filename: "",
            body: { size: 9, data: Buffer.from(text).toString("base64url") },
          },
          ...(file
            ? [
                {
                  partId: "1",
                  mimeType: "application/pdf",
                  filename: file,
                  headers: [
                    { name: "Content-Disposition", value: `attachment; filename="${file}"` },
                  ],
                  body: { size: 1_024 },
                },
              ]
            : []),
        ],
      },
    },
  });
}

const logged = () =>
  (mocks.createMany.mock.calls as unknown as Array<[{ data: unknown }]>).map(([{ data }]) => data);
const row = (by: string) => [
  [{ userId: "user", event: "customer_request_closed", meta: { emailId: "mail", by } }],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  vi.clearAllMocks();
  mocks.provider = "GOOGLE";
  mocks.sentMail = [];
  vi.stubEnv("CUSTOMER_REPLY_CLOSED_LOG_ENABLED", "true");
  vi.stubEnv("CUSTOMER_REPLY_GMAIL_DONE_ENABLED", "true");
  vi.stubEnv("QUOTE_EVIDENCE_V2_ENABLED", "true");
  vi.stubEnv("QUOTE_PRICE_EVIDENCE_ENABLED", "true");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("why a customer left the list", () => {
  it.each([
    ["reply-in-gmail", PLAIN, "Will do, thanks.", undefined],
    ["quote-attachment", QUOTE, "Your quote is attached.", "scan0012.pdf"],
    ["quote-link", QUOTE, "Here is your quote: https://quotes.example.com/q/7", undefined],
    ["quote-price", QUOTE, "The total is $1,240 for the gate.", undefined],
  ])("records %s", async (by, asked, answer, file) => {
    mail(asked);
    reply(answer, file);
    const today = await todayCustomerReplies("user", now);
    expect([today.replies, today.undatedQuotes ?? []]).toEqual([[], []]);
    expect(logged()).toEqual(row(by));
  });

  it("records the rule that needs no flag", async () => {
    vi.stubEnv("QUOTE_EVIDENCE_V2_ENABLED", "");
    vi.stubEnv("QUOTE_PRICE_EVIDENCE_ENABLED", "");
    mail(QUOTE);
    reply("Please find attached our quote.", "Quote-1042.pdf");
    await todayCustomerReplies("user", now);
    expect(logged()).toEqual(row("quote-main-rule"));
  });

  it("records a reply sent through Klorn from an IMAP mailbox", async () => {
    mocks.provider = "NAVER";
    mocks.sentMail = [
      {
        inbox: "imap-box",
        to: "customer@example.com",
        sentAt: new Date(+now - 3_600_000),
      },
    ];
    mail(PLAIN);
    mocks.rows = [{ ...mocks.rows[0], repliedAt: new Date(+now - 3_600_000) }];
    await todayCustomerReplies("user", now);
    expect(logged()).toEqual(row("reply-in-klorn"));
  });

  it("records nothing while the request stays on the list", async () => {
    mail(QUOTE);
    reply("Thanks, I will send the quote tomorrow.");
    expect((await todayCustomerReplies("user", now)).undatedQuotes).toHaveLength(1);
    expect(logged()).toEqual([]);
  });

  it("records a request closed by hand, and one taken back", async () => {
    mail(QUOTE);
    expect(await setCustomerReplyDone("user", "mail", true)).toBe(true);
    expect(logged()).toEqual(row("by-hand"));
    mocks.createMany.mockClear();
    mocks.rows = [{ ...mocks.rows[0], gmailCustomerReplyVerifiedAt: now }];
    expect(await setCustomerReplyDone("user", "mail", false)).toBe(true);
    expect(logged()).toEqual(row("reopened"));
  });

  it("closes the request even when the reason cannot be written", async () => {
    mocks.createMany.mockRejectedValueOnce(new Error("db down"));
    mail(QUOTE);
    expect(await setCustomerReplyDone("user", "mail", true)).toBe(true);
  });

  it("records a request taken back in an IMAP mailbox only when it was closed", async () => {
    mocks.provider = "NAVER";
    mail(QUOTE);
    expect(await setCustomerReplyDone("user", "mail", false)).toBe(true);
    expect(logged()).toEqual(row("reopened"));
    expect(mocks.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { id: "mail", userId: "user", linkedInboxAccountId: { in: ["imap-box"] } },
            { gmailCustomerReplyVerifiedAt: { not: null } },
          ],
        },
      }),
    );
    // Asked again: nothing was closed any more. The answer is the same.
    mocks.createMany.mockClear();
    mocks.updateManyAndReturn.mockResolvedValueOnce([]);
    expect(await setCustomerReplyDone("user", "mail", false)).toBe(true);
    expect(logged()).toEqual([]);
  });

  it("opens to the rollout cohort alone", async () => {
    vi.stubEnv("CUSTOMER_REPLY_CLOSED_LOG_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "founder");
    mail(QUOTE);
    expect(await setCustomerReplyDone("user", "mail", true)).toBe(true);
    expect(logged()).toEqual([]);
    expect(await setCustomerReplyDone("founder", "mail", true)).toBe(true);
    expect(logged()).toEqual([[expect.objectContaining({ userId: "founder" })]]);
  });

  it("flag unset: writes no reason, and the mark with main's own query", async () => {
    vi.stubEnv("CUSTOMER_REPLY_CLOSED_LOG_ENABLED", "");
    mail(PLAIN);
    reply("Will do, thanks.");
    await todayCustomerReplies("user", now);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: ["mail"] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: now },
    });
    expect(mocks.updateManyAndReturn).not.toHaveBeenCalled();
    expect(logged()).toEqual([]);
  });
});

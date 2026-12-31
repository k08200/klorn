import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyCustomerRequest,
  customerReplyDeadline,
  QUOTE_SHORT_SEARCH_TERMS,
} from "../mail/customer-reply-deadline.js";
import { QUOTE_MESSAGE_FIELDS } from "../mail/gmail-quote-delivery.js";
import {
  MAX_QUOTE_BODY_IDS,
  quoteBodyMatch,
  resetQuoteBodyScans,
  SCAN_TIMEOUT_MS,
} from "../mail/quote-body-scan.js";
import { listSenderLabels } from "../mail/sender-labels.js";

const mocks = vi.hoisted(() => ({
  findRows: vi.fn(),
  scanBodies: vi.fn(),
  findRow: vi.fn(),
  saveReplies: vi.fn(),
  gmailThread: vi.fn(),
  gmailMessage: vi.fn(),
  resolveMailClient: vi.fn(),
  reportSentError: vi.fn(),
  linkedInboxes: vi.fn(),
  sentMail: vi.fn(),
  sentInThreads: vi.fn(),
}));

vi.mock("../db.js", async () => {
  const { servesMailTexts } = await import("./helpers/mail-texts.js");
  return {
    prisma: {
      attentionFacts: { findMany: async () => [] },
      userToken: { findFirst: vi.fn(async () => ({ id: "primary-token" })) },
      linkedInboxAccount: { findMany: mocks.linkedInboxes },
      sentMessage: {
        // When the user last wrote in a Gmail thread is asked apart from the rest.
        findMany: async (args: { where: { threadId?: unknown } }) =>
          args.where.threadId ? ((await mocks.sentInThreads(args)) ?? []) : mocks.sentMail(args),
      },
      emailMessage: {
        // The body scan (quote-body-scan.ts) asks for ids alone; it is its own mock.
        findMany: servesMailTexts(async (args: { select?: object }) =>
          Object.keys(args.select ?? {}).join() === "id"
            ? ((await mocks.scanBodies(args)) ?? [])
            : mocks.findRows(args),
        ),
        findFirst: mocks.findRow,
        updateMany: mocks.saveReplies,
      },
    },
  };
});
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

import {
  CUSTOMER_REPLY_WINDOW_DAYS,
  forgetThreadChecks,
  resetThreadChecks,
  setCustomerReplyDone,
  setQuoteManualDeadline,
  todayCustomerReplies,
} from "../mail/today-customer-replies.js";

// A thread's last check is remembered; each test starts with none.
beforeEach(resetThreadChecks);

const LINKED_GMAIL = { id: "linked", provider: "GOOGLE" };

const receivedAt = new Date("2026-12-07T17:00:00Z");
const today = new Date("2026-12-07T22:00:00Z");
const tomorrow = new Date("2026-12-08T17:00:00Z");
const request = "Please reply by 5pm today with your estimate.";
const generalRequest = "Please reply by 5pm today.";
const storefrontRequest = "Could you send your quote for the storefront signs by 5pm today?";
const storefrontEtRequest = "Could you send your quote for the storefront signs by 5pm today ET?";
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
// Closing a quote on a stated price, a link or a file whose name does not name
// a quote is behind these flags (OFF by default). The flows below are about
// what happens once a quote is delivered, so both are open here; the
// detector's own tests cover the closed flags.
vi.stubEnv("QUOTE_PRICE_EVIDENCE_ENABLED", "true");
vi.stubEnv("QUOTE_EVIDENCE_V2_ENABLED", "true");

/**
 * Explicit quote requests whose written deadline names a zone that is not read
 * (IST, a second zone, a named zone). They are undated quote requests, not
 * unrelated text, so they are covered as undated below.
 */
const UNREADABLE_DEADLINE_QUOTES: readonly string[] = [
  "Please send us a quote by today at 5pm IST.",
  "Please send your quote by 5pm ET - PT.",
  "Please send your quote by 5pm Baghdad time.",
];

const UNDATED = "Could you send us a quote for the kitchen remodel?";
const UNDATED_REASON = "Could you send us a quote for the kitchen remodel";
const undatedRow = { ...row, body: UNDATED, gmailQuoteManualDueAt: null as Date | null };
/** The local midnight (America/Los_Angeles) that ends `today`. */
const endOfToday = new Date("2026-12-08T08:00:00.000Z");

type Source = typeof undatedRow;

function undatedItem(
  source: Source = undatedRow,
  inboxId: string | null = null,
  extra: Record<string, unknown> = {},
) {
  return {
    emailId: source.id,
    threadKey: JSON.stringify([inboxId, source.threadId]),
    from: source.from,
    subject: source.subject,
    reason: UNDATED_REASON,
    ...extra,
    linkedInboxAccountId: inboxId,
  };
}

/**
 * Serves the page query and the scheduled-quote lookup separately, so the
 * lookup only ever returns the rows a test intends (never the page fixture).
 */
function mailbox(page: readonly object[], scheduled: readonly object[] = []) {
  mocks.findRows.mockImplementation(
    async ({ where }: { where: { gmailQuoteManualDueAt?: unknown } }) =>
      where.gmailQuoteManualDueAt ? scheduled : page,
  );
}

const isScheduledLookup = (args: { where: { gmailQuoteManualDueAt?: unknown } }) =>
  !!args.where.gmailQuoteManualDueAt;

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

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("reads a scoped quote request in the user's zone with quoteOnly %s", (_mode, quoteOnly) => {
    expect(
      customerReplyDeadline(storefrontRequest, receivedAt, "America/Los_Angeles", quoteOnly),
    ).toEqual({
      reason: "Could you send your quote for the storefront signs by 5pm today",
      deadline: "5pm today",
      dueAt: new Date("2026-12-08T01:00:00.000Z"),
      quote: true,
    });
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("reads no deadline from a quote whose deadline belongs to a later clause with quoteOnly %s", (_mode, quoteOnly) => {
    for (const text of [
      "Please send a quote for a roof before you send the deposit by tomorrow.",
      "Please send a quote for repair after I pay by tomorrow.",
      "Please send a quote for a roof if you can deliver by tomorrow.",
    ]) {
      expect(customerReplyDeadline(text, receivedAt, "America/Los_Angeles", quoteOnly)).toBeNull();
    }
  });

  it("keeps a standalone general request beside a clause-bound quote request", () => {
    expect(
      customerReplyDeadline(
        "Please send a quote for a roof if you can deliver by tomorrow. Please reply by 5pm today.",
        receivedAt,
        "America/Los_Angeles",
      ),
    ).toEqual({
      reason: "Please reply by 5pm today.",
      deadline: "5pm today",
      dueAt: new Date("2026-12-08T01:00:00.000Z"),
      quote: false,
    });
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("reads an adjacent ET deadline in New York time with quoteOnly %s", (_mode, quoteOnly) => {
    // Winter (EST, UTC-5): 5pm ET on Dec 7 is 22:00Z, not 5pm Pacific (01:00Z Dec 8).
    expect(
      customerReplyDeadline(storefrontEtRequest, receivedAt, "America/Los_Angeles", quoteOnly),
    ).toEqual({
      reason: "Could you send your quote for the storefront signs by 5pm today ET",
      deadline: "5pm today ET",
      dueAt: new Date("2026-12-07T22:00:00.000Z"),
      quote: true,
    });
    // Summer (EDT, UTC-4): 5pm ET on Jul 15 is 21:00Z.
    expect(
      customerReplyDeadline(
        storefrontEtRequest,
        new Date("2026-07-15T15:00:00Z"),
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toMatchObject({
      deadline: "5pm today ET",
      dueAt: new Date("2026-07-15T21:00:00.000Z"),
      quote: true,
    });
    // "today at 5pm ET" keeps the whole phrase, including the zone.
    expect(
      customerReplyDeadline(
        "Please send us a quote by today at 5pm ET.",
        receivedAt,
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toMatchObject({
      deadline: "today at 5pm ET",
      dueAt: new Date("2026-12-07T22:00:00.000Z"),
      quote: true,
    });
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("rejects an ET clock time in a DST gap or fold with quoteOnly %s", (_mode, quoteOnly) => {
    // 2:30am does not exist on Mar 14 2027 in New York; 1:30am happens twice on Nov 7 2027.
    expect(
      customerReplyDeadline(
        "Please send your quote by March 14 2027 at 2:30am ET.",
        new Date("2027-03-13T17:00:00Z"),
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toBeNull();
    expect(
      customerReplyDeadline(
        "Please send your quote by November 7 2027 at 1:30am ET.",
        new Date("2027-11-06T17:00:00Z"),
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toBeNull();
    // The first real hour after the gap still reads (3:30am EDT is 07:30Z).
    expect(
      customerReplyDeadline(
        "Please send your quote by March 14 2027 at 3:30am ET.",
        new Date("2027-03-13T17:00:00Z"),
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toMatchObject({
      deadline: "March 14 2027 at 3:30am ET",
      dueAt: new Date("2027-03-14T07:30:00.000Z"),
      quote: true,
    });
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("leaves a zone it does not read out with quoteOnly %s", (_mode, quoteOnly) => {
    expect(
      customerReplyDeadline(
        "Please send us a quote by today at 5pm IST.",
        receivedAt,
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toBeNull();
    expect(
      customerReplyDeadline(
        "Could you send your quote for the storefront signs by 5pm today IST?",
        receivedAt,
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toBeNull();
    for (const text of [
      "Please send your quote by 5pm ET - PT.",
      "Please send your quote by 5pm ET - ET.",
      "Please send your quote by 5pm ET – PT.",
      "Please send your quote by 5pm Baghdad time.",
      "Please send your quote by 5pm today ET Baghdad time.",
    ]) {
      expect(customerReplyDeadline(text, receivedAt, "America/Los_Angeles", quoteOnly)).toBeNull();
    }
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("still reads local-time wording and unrelated zone talk with quoteOnly %s", (_mode, quoteOnly) => {
    for (const text of [
      "Please send your quote by 5pm today local time.",
      "Please send your quote by 5pm today. Baghdad time is fine for the call.",
    ]) {
      expect(
        customerReplyDeadline(text, receivedAt, "America/Los_Angeles", quoteOnly),
      ).toMatchObject({
        deadline: "5pm today",
        dueAt: new Date("2026-12-08T01:00:00.000Z"),
        quote: true,
      });
    }
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ] as const)("does not read an ET deadline on an unrelated action as a request with quoteOnly %s", (_mode, quoteOnly) => {
    expect(
      customerReplyDeadline(
        "Please pay the invoice by 5pm today ET.",
        receivedAt,
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toBeNull();
    expect(
      customerReplyDeadline(
        "We will send the storefront signs by 5pm today ET.",
        receivedAt,
        "America/Los_Angeles",
        quoteOnly,
      ),
    ).toBeNull();
  });

  it("does not read an ET reply deadline as a quote request", () => {
    expect(
      customerReplyDeadline(
        "Please reply by 5pm today ET to get your quote.",
        receivedAt,
        "America/Los_Angeles",
        true,
      ),
    ).toBeNull();
    expect(
      customerReplyDeadline(
        "Could you send us a quote when you have time? Please reply by 5pm today ET.",
        receivedAt,
        "America/Los_Angeles",
        true,
      ),
    ).toBeNull();
  });
});

function resetMailbox() {
  vi.resetAllMocks();
  mocks.linkedInboxes.mockResolvedValue([LINKED_GMAIL]);
  mocks.sentMail.mockResolvedValue([]);
  vi.mocked(listSenderLabels).mockResolvedValue([]);
  mocks.resolveMailClient.mockResolvedValue({});
  mocks.gmailThread.mockResolvedValue({ data: { messages: [inbound()] } });
  mailbox([undatedRow]);
}

describe("classifying natural undated quote requests", () => {
  const classify = (text: string) =>
    classifyCustomerRequest(text, receivedAt, "America/Los_Angeles", true);

  it.each([
    [
      "Hi, can I get a quote for two storefront signs?",
      "Hi, can I get a quote for two storefront signs",
    ],
    ["Could you quote the sign installation?", "Could you quote the sign installation"],
    ["I would like a quote for a new sign.", "I would like a quote for a new sign."],
    [
      "Hi team, could you send a quote for new signs?",
      "Hi team, could you send a quote for new signs",
    ],
    ["Hello, we'd like an estimate for the patio.", "Hello, we'd like an estimate for the patio."],
  ])("reads an explicit request without a date as undated: %s", (text, reason) => {
    expect(classify(text)).toEqual({ kind: "undated", reason });
  });

  it.each([
    // Conditional, later or open-ended asks.
    "Hi, can I get a quote for two storefront signs if we order more?",
    "Could you quote the sign installation once the permit clears?",
    "I would like a quote for a new sign later.",
    "I would like a quote for a new sign next year, maybe.",
    // Quoted history, not the customer's own words.
    "Thanks!\nOn Monday, someone wrote:\nHi, can I get a quote for two storefront signs?",
    "> I would like a quote for a new sign.",
    // Marketing and offers.
    "Would you like a quote for a new sign?",
    "Get a quote for your new sign today!",
    "Can we get you a quote for new signs?",
    "Hi, we can get a quote for two storefront signs to you.",
    // A request not at the start of its sentence, or an arbitrary suffix.
    "Our customer asked, could you send a quote for new signs?",
    "Hi there friends and family, could you send a quote for new signs?",
    "I would like a quote for a new sign and then a call.",
    "Could you quote the sign installation and the removal and the paint and more stuff?",
    // Negated.
    "No need to send a quote for the signs.",
    "I would not like a quote for a new sign.",
  ])("does not read a non-request as undated: %s", (text) => {
    expect(classify(text)).toBeNull();
  });

  it("keeps a dated natural request dated", () => {
    expect(
      classifyCustomerRequest(storefrontRequest, receivedAt, "America/Los_Angeles", true),
    ).toEqual({
      kind: "dated",
      due: {
        reason: "Could you send your quote for the storefront signs by 5pm today",
        deadline: "5pm today",
        dueAt: new Date("2026-12-08T01:00:00.000Z"),
        quote: true,
      },
    });
  });
});

describe("how shops' customers really ask for a price", () => {
  const read = (text: string) =>
    classifyCustomerRequest(text, receivedAt, "America/Los_Angeles", true);

  it.each([
    ["Hi, I need a quote for 200 flyers.", "Hi, I need a quote for 200 flyers."],
    ["How much for 50 shirts by Friday?", "How much for 50 shirts by Friday"],
    ["What would you charge for a 4x8 banner?", "What would you charge for a 4x8 banner"],
    [
      "I'm looking to get a quote on vehicle lettering",
      "I'm looking to get a quote on vehicle lettering",
    ],
    ["Hello, we need an estimate.", "Hello, we need an estimate."],
    ["How much would it cost to wrap a van?", "How much would it cost to wrap a van"],
  ])("reads %s as an undated request", (text, reason) => {
    expect(read(text)).toEqual({ kind: "undated", reason });
  });

  it.each([
    "I need a quote from the CEO for the press release.",
    "I need a quote for the roof if the insurance pays.",
    "We don't need a quote for the banner.",
    "How much time do you need?",
    "How much did you charge for the banner?",
    "I know how much you charge for a banner.",
    "How much for the banner if I pick it up?",
    "I'm looking for a quote and then a contract.",
  ])("does not read %s as a request", (text) => {
    expect(read(text)).toBeNull();
  });
});

describe("the many ways a customer asks a shop for a price", () => {
  const read = (text: string) =>
    classifyCustomerRequest(text, receivedAt, "America/Los_Angeles", true);

  it.each([
    "Hello! I'd love a quote on 40 tote bags.",
    "We're hoping to get pricing for our softball team jerseys.",
    "Please let me know how much 25 mugs would be.",
    "Could you provide pricing on business cards, 500 qty?",
    "I was wondering if you could give me a quote for 30 hoodies.",
    "How much is it to wrap a Ford Transit?",
    "How much would 100 stickers cost?",
    "What would 200 brochures run me?",
    "What would it cost to print 1,000 postcards?",
    "What's the price for 24 embroidered hats?",
    "Can you price out 12 polos with our logo?",
    "Looking for a price on 500 business cards, need them Thursday.",
    "Need pricing on 12 aprons by Thursday.",
    "Need a quote ASAP on 3 window decals.",
    "Any chance I could get a quote today?",
    "Can you quote this for me?",
    "Please quote 500 door hangers, 4/4, by end of day.",
    "Requesting a quote for channel letters.",
    "Quote request: 48 x 96 banner, single sided.",
    "Hi there, how much for 50 shirts, one color, front only?",
    "Quote me 1,000 flyers, full color.",
    "Can u quote 200 koozies one color print",
    "quote for 500 stickers 3 inch round, waterproof",
    "If I bring in my own shirts, how much would you charge to print them?",
    "Can I get a ballpark on lettering for my food trailer by end of week?",
    "Would you mind sending over a quote for a lobby sign?",
    "Would you be able to quote 20 aluminum signs?",
    "Wondering what 36 trucker caps with a stitched logo would cost.",
  ])("lists for review: %s", (text) => {
    expect(read(text)?.kind).toBe("undated");
    // The database shortlist must let the same mail through.
    expect(QUOTE_SHORT_SEARCH_TERMS.some((term) => text.toLowerCase().includes(term))).toBe(true);
  });

  // No search term covers these: they are listed only for a sender already
  // labelled as a customer, whose mail is always shortlisted.
  it.each([
    "Can you let me know the cost of a 6 foot banner?",
    "What are your rates for screen printing?",
  ])("reads, once shortlisted: %s", (text) => {
    expect(read(text)?.kind).toBe("undated");
  });

  it.each([
    ["Hi Sam, can you send a quote by 5pm today?", "5pm today"],
    ["I need a quote by 5pm today.", "5pm today"],
    ["We need a quote by 5pm today for 10 yard signs.", "5pm today"],
    ["I need a quote for 200 flyers by 5pm today.", "5pm today"],
    ["Any chance we could get an estimate by 5pm today?", "5pm today"],
  ])("reads the quote's own deadline: %s", (text, deadline) => {
    expect(read(text)).toMatchObject({
      kind: "dated",
      due: { deadline, dueAt: new Date("2026-12-08T01:00:00.000Z"), quote: true },
    });
  });

  it.each([
    "How much are we paying you this month?",
    "What is the cost of the project so far?",
    "What's the cost of ignoring your SEO?",
    "Need a quote for your next project?",
    "Looking for a quote for your new roof?",
    "Requesting a quote is easy with our new app.",
    "Can you give us a price on your services so we can list you?",
    "We can give you a price on new windows.",
    "The price for the banner went up.",
    "Please price match this.",
    "Can you send me the invoice for the quote we approved?",
    "I want a quote from you about leadership for the blog.",
    "I need a quote attributed to the mayor.",
    "Did you get our quote for the banner?",
    "We already received a quote from another shop.",
    "Thanks for the pricing on the shirts.",
    "Please quote your account number in all correspondence.",
    "Please quote invoice 4471 with your payment.",
    'Could you change the quote on the shirt back to read "Stronger Together"?',
    "Quote for 500 stickers attached.",
    "Can you send me the tracking number?",
  ])("does not list: %s", (text) => {
    expect(read(text)).toBeNull();
  });

  it("reads a long run of repeated words in linear time", () => {
    for (const text of [
      `I need a quote for ${"a1 ".repeat(5_000)}`,
      `please quote 5 ${"ab, ".repeat(4_000)}`,
      `looking for a price on ${"1,000,".repeat(2_600)}`,
    ]) {
      const started = performance.now();
      read(text);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });
});

// The made-up shop sentences this wording was measured on: 30 requests, 8 look-alikes.
describe("the shop sentences the reader was measured on", () => {
  const listed = (text: string) =>
    QUOTE_SHORT_SEARCH_TERMS.some((term) => text.toLowerCase().includes(term)) &&
    classifyCustomerRequest(text, receivedAt, "America/Los_Angeles", true) !== null;

  it.each([
    "I need a quote for 200 flyers.",
    "How much for 50 shirts by Friday?",
    "What would you charge for a 4x8 banner?",
    "I'm looking to get a quote on vehicle lettering",
    "Looking for a price on 500 business cards, need them Thursday.",
    "Can you give me a price on 2 yard signs?",
    "How much would 100 stickers cost?",
    "How much are vinyl banners?",
    "How much do you charge for a truck wrap?",
    "What's the price for 24 embroidered hats?",
    "What is your pricing for 36 hoodies?",
    "Could I get pricing on 75 t-shirts?",
    "Can you price out 12 polos with our logo?",
    "Need a quote ASAP on 3 window decals.",
    "We need a quote by tomorrow for 10 yard signs.",
    "I need a quote by 3 PM today.",
    "I need a quote for 200 flyers by Friday.",
    "Please quote 500 door hangers, 4/4, by end of day.",
    "Please quote the attached.",
    "Can you quote this for me?",
    "Requesting a quote for channel letters.",
    "Quote request: 48 x 96 banner, single sided.",
    "I would like a quote for wrapping my van.",
    "Hoping to get an estimate for a storefront sign.",
    "Would you be able to send me an estimate for a monument sign?",
    "Can you get me a quote on this today?",
    "Wondering what it would cost to letter two trucks.",
    "What would it cost to print 1,000 postcards?",
    "Do you have a price for 18x24 yard signs?",
    "Hi there, how much for 50 shirts, one color, front only?",
  ])("lists: %s", (text) => {
    expect(listed(text)).toBe(true);
  });

  it.each([
    "Thanks for the quote, we'll go ahead.",
    "Your quote was approved.",
    "I love that quote from the book.",
    "How much longer will the order take?",
    "Here is our quote for your cleaning service.",
    "Get a free quote on car insurance today!",
    "No need to send a quote.",
    "We already received a quote from another shop.",
  ])("leaves out: %s", (text) => {
    expect(listed(text)).toBe(false);
  });
});

// Mail that talks about quotes and prices without asking for one (review of #2085).
describe("offers, existing quotes and other money talk", () => {
  it.each([
    "We'd like to provide a quote for your roof.",
    "I'm writing to provide a quote for the kitchen remodel.",
    "I'm reaching out with a quote for 500 stickers.",
    "I would love to give a free estimate for the driveway.",
    "We would love to offer a quote for the new sign.",
    "I am writing to share our pricing for next year.",
    "I am writing to share the pricing for next year.",
    "We are writing to update the pricing for 2027.",
    "I just wanted to resend the quote for the banners.",
    "I'd like to submit a quote for the project.",
    "Can we review the quote on Friday?",
    "I'd like to approve the quote for the sign.",
    "I'd like to accept the estimate.",
    "We want to discuss the estimate on Monday.",
    "I need to cancel the quote for the shirts.",
    "I want to change the quote for 200 flyers.",
    "Can I pay the estimate today?",
    "I was looking at the quote for the banners.",
    "We need to send the quote by Friday.",
    "I need to finish the estimate by 5 PM tomorrow.",
    "We'd like to approve the quote by Friday.",
    "Can we go over the estimate before Thursday?",
    "I am trying to understand the quote for the roof.",
    "Please review the quote by Friday.",
    "Let me know what time would be good.",
    "Let me know what day would be best for the install.",
    "Please let me know what color would be best.",
    "Let me know what address would be easiest for delivery.",
    "Tell me what size would be right for the shirts.",
    "I would like to know what date would be good.",
    "Let me know what else would be helpful.",
    "How much does it cost to build an app?",
    "What does it cost to hire an engineer?",
    "How much to tip a barber?",
    "What is the cost of a data breach?",
    "What's the price of a cup of coffee?",
    "How much are tickets?",
    "How much is it to park there?",
    "If you look at the numbers, how much is it to run this server?",
    "I love the idea, but how much would it cost to fix the roof?",
    "Can we lower the cost for the team?",
    "We need to cut the cost of a new hire.",
    "I want to lock in the price today.",
    "Can I get the rate for my mortgage today?",
    "I need a favorite quote for my essay.",
    "I need a quote for the article from the CEO.",
    "Can I get a quote for the press release?",
    "Please quote the CEO in the article.",
    "Can you quote this for me in the newsletter?",
    "How much for lunch?",
    "Price check on aisle five.",
    "We'd be happy to prepare an estimate for your office cleaning.",
    "I want to offer you a quote on new printers.",
    "We can do a quote for your windows by Friday.",
    "I'll get you a quote by tomorrow.",
    "Looking to provide quotes for 3 shops in your area.",
    "I'd love to share pricing for our vinyl rolls.",
    "Can I send you a price on 500 blank shirts?",
    "May we give you a quote for ink?",
    "Hoping to submit our quote for the signs by Friday.",
    "We'd like to get you an estimate for the wrap printer lease.",
    "Can we get the quote approved by Friday?",
    "I need to get the estimate out by 5pm today.",
    "We need to get a quote ready for the school by Friday.",
    "Can you review the quote for the banners by Friday?",
    "Can you send the quote to Maria by Friday?",
    "Could you update the quote for the shirts?",
    "Please revise the estimate for 200 flyers.",
    "I need to have the quote signed by tomorrow.",
    "Can we have the quote printed for the meeting?",
    "Did you send the quote for the banner?",
    "We need the estimate signed by Friday.",
    "Please make the quote bigger on the shirt.",
    "Can you do the quote in script on the hats?",
    "Let me know what 2 days would be good for the install.",
    "Let me know how much time that would be.",
    "Tell me what a good time would be for the call.",
    "Let me know how much vinyl would be left.",
    "I'm curious what a realistic timeline would be.",
    "Let me know what 3 colors would be best on the shirts.",
    "How much are we charging for the banners?",
    "What is the cost of living for a family of four?",
    "How much to feed 40 people?",
    "How much are the tickets for the print expo?",
    "What would it cost us if the sign falls?",
    "I need a quote for my yearbook page.",
    "Can we get a quote from you for the testimonial page?",
    "I'd like a quote from a customer for the website.",
    "Could you give us a quote about the event?",
    "Can you send me a quote I can use on the flyer?",
    "Please send a short quote for the brochure about your experience.",
    "I need an estimate of how long the job will take.",
    "Can you give me an estimate on when the shirts will be done?",
    "Can I get an estimate for the delivery time?",
    "What's the price of 2 coffees these days?",
    "How much are two tickets to the show?",
    "What's the price of 12 eggs now?",
    "Can you quote the third paragraph for me?",
    "How much to invest in two funds?",
    "Can you give me an estimate of the arrival date?",
  ])("is not a request: %s", (text) => {
    expect(classifyCustomerRequest(text, receivedAt, "America/Los_Angeles", true)).toBeNull();
  });
});

// Near-misses written in review to look like shop work, read as a whole mail.
describe("near-misses that look like shop work", () => {
  const read = (sentence: string) =>
    classifyCustomerRequest(
      `Hi,\n\n${sentence}\n\nThanks,\nSam`,
      new Date("2026-12-23T18:00:00Z"),
      "America/New_York",
      true,
    );

  // Known false listings. None invents a deadline. When a rule change stops
  // listing one, this fails: move the sentence to the list below.
  it.each([
    "Can you quote me on the banner story for the paper?",
    "I need a quote for the brochure from a happy customer.",
    "Can you quote the vendor's price for the signs again?",
    "How much for the used printer you listed?",
    "How much would it cost to rent the banner hall?",
  ])("still lists, wrongly and undated: %s", (sentence) => {
    expect(read(sentence)?.kind).toBe("undated");
  });

  it.each([
    "How much are the shirts you wore on stage?",
    "How much did you pay for the business cards?",
    "How much paper do we need for the flyers?",
    "Can we get a quote from Sam for the poster?",
    "Send me the quote for the banners when the vendor replies.",
    "Did they quote you for the 200 shirts yet?",
    "Our price for 500 flyers is going up in January.",
    "How much time would 200 embroidered hats take?",
    "We can quote 40 shirts for you this week.",
    "Please approve the quote for 60 mugs.",
    "Would you like a quote for new signs?",
    "Want a quote on 1,000 flyers? Reply today.",
    "How much do you make on 100 stickers?",
    "How much stock of the vinyl banners is left?",
    "What did the 300 menus cost us?",
    "How much are the menus at your restaurant?",
    "Could you estimate how many signs we need?",
    "Can you give me an estimate of the signs left in the closet?",
    "Need to quote 80 shirts for a client by Friday.",
    "Please send the customer a quote for 80 shirts.",
  ])("does not list: %s", (sentence) => {
    expect(read(sentence)).toBeNull();
  });
});

describe("undated quote requests on Today", () => {
  beforeEach(resetMailbox);

  it.each([
    ["an English question", UNDATED, UNDATED_REASON],
    [
      "an English request with a courtesy word",
      "Please send me a quote for the fence, thanks.",
      "Please send me a quote for the fence, thanks.",
    ],
    ["a Korean request", "주방 견적 부탁드립니다.", "주방 견적 부탁드립니다."],
    [
      "a greeting and a get-a-quote question",
      "Hi, can I get a quote for two storefront signs?",
      "Hi, can I get a quote for two storefront signs",
    ],
    [
      "quote used as the verb",
      "Could you quote the sign installation?",
      "Could you quote the sign installation",
    ],
    [
      "a would-like request",
      "I would like a quote for a new sign.",
      "I would like a quote for a new sign.",
    ],
    [
      "a greeting to the team",
      "Hi team, could you send a quote for new signs?",
      "Hi team, could you send a quote for new signs",
    ],
  ])("lists an unlabeled natural quote request without a date (%s) today and on later days", async (_name, body, reason) => {
    mailbox([{ ...undatedRow, category: "other", body }]);
    for (const now of [today, tomorrow, new Date("2026-12-14T17:00:00Z")]) {
      resetThreadChecks();
      expect(await todayCustomerReplies("user", now)).toEqual({
        replies: [],
        undatedQuotes: [undatedItem(undatedRow, null, { reason })],
        nextCursor: null,
        gmailCheckIncomplete: false,
      });
    }
    expect(mocks.gmailThread).toHaveBeenCalledTimes(3);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("keeps an undated quote after a same-thread acknowledgement and drops it once a quote is delivered", async () => {
    const ack = sent("customer@example.com", +today, undefined, row.gmailId, "gmail-ack");
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack] } });
    serve(full(ack, ACK));
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      undatedQuotes: [undatedItem(undatedRow, null, { quoteStatus: "awaitingQuote" })],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();

    // Still owed the next day.
    resetThreadChecks();
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack] } });
    expect((await todayCustomerReplies("user", tomorrow)).undatedQuotes).toEqual([
      undatedItem(undatedRow, null, { quoteStatus: "awaitingQuote" }),
    ]);
    expect(mocks.saveReplies).not.toHaveBeenCalled();

    const quote = sent(
      "customer@example.com",
      +today + 60_000,
      undefined,
      row.gmailId,
      "gmail-quote",
    );
    resetThreadChecks();
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack, quote] } });
    serve(full(ack, ACK), full(quote, INLINE_QUOTE));
    expect(await todayCustomerReplies("user", tomorrow)).toEqual({
      replies: [],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: tomorrow },
    });
  });

  it("keeps primary and linked undated quotes on the same Gmail thread id apart", async () => {
    const linked: Source = {
      ...undatedRow,
      id: "linked-id",
      gmailId: "linked-inbound",
      linkedInboxAccountId: "linked" as unknown as null,
      receivedAt: new Date("2026-12-07T16:00:00Z"),
    };
    mailbox([undatedRow, linked]);
    const linkedThread = { data: { messages: [inbound(linked.gmailId)] } };
    mocks.gmailThread
      .mockResolvedValueOnce({ data: { messages: [inbound()] } })
      .mockResolvedValueOnce(linkedThread);
    // Longest waiting first: the linked request arrived earlier.
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      undatedQuotes: [undatedItem(linked, "linked"), undatedItem(undatedRow, null)],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.findRows).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { linkedInboxAccountId: null, threadId: row.threadId },
            { linkedInboxAccountId: "linked", threadId: row.threadId },
          ],
        }),
      }),
    );

    // The primary mailbox delivers a quote; only the linked request remains.
    const quote = sent("customer@example.com", +today, undefined, row.gmailId, "gmail-quote");
    resetThreadChecks();
    mocks.gmailThread
      .mockResolvedValueOnce({ data: { messages: [inbound(), quote] } })
      .mockResolvedValueOnce(linkedThread);
    serve(full(quote, INLINE_QUOTE));
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      undatedQuotes: [undatedItem(linked, "linked")],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: today },
    });
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", null);
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", "linked");
  });

  it("keeps a quote open as undated when a labelled customer also asked for a dated reply and was acknowledged", async () => {
    const body = `${generalRequest} ${UNDATED}`;
    mailbox([{ ...undatedRow, category: "customer", body }]);
    const ack = sent("customer@example.com", +today, undefined, row.gmailId, "gmail-ack");
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound(), ack] } });
    serve(full(ack, ACK));
    // The acknowledgement answers the generic reply, not the quote.
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      undatedQuotes: [undatedItem(undatedRow, null, { quoteStatus: "awaitingQuote" })],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("lists nothing for a customer mail with neither a date nor a quote request", async () => {
    mailbox([{ ...undatedRow, category: "customer", body: "Thanks for the call yesterday." }]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.gmailThread).not.toHaveBeenCalled();
  });

  it("reads only the user's connected Gmail mailboxes", async () => {
    await todayCustomerReplies("user", today);
    expect(mocks.findRows).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user",
          gmailCustomerReplyVerifiedAt: null,
          AND: expect.arrayContaining([
            {
              OR: [
                { linkedInboxAccountId: null, threadId: { not: null } },
                { linkedInboxAccountId: "linked", threadId: { not: null } },
              ],
            },
          ]),
        }),
      }),
    );
    const lookups = mocks.findRows.mock.calls.filter(([args]) => isScheduledLookup(args));
    expect(lookups).toHaveLength(1);
    expect(lookups[0]?.[0]).toMatchObject({
      where: {
        userId: "user",
        gmailQuoteManualDueAt: { gte: endOfToday },
        gmailCustomerReplyVerifiedAt: null,
        listUnsubscribeMailto: null,
        listUnsubscribeUrl: null,
      },
    });
  });
});

describe("quote deadlines the user set", () => {
  beforeEach(resetMailbox);

  const dated = (
    dueAt: string,
    deadline: string,
    overdue: boolean,
    inboxId: string | null = null,
  ) => ({
    emailId: row.id,
    threadKey: JSON.stringify([inboxId, row.threadId]),
    from: row.from,
    subject: row.subject,
    reason: UNDATED_REASON,
    deadline,
    dueAt,
    overdue,
    linkedInboxAccountId: inboxId,
  });

  it.each([
    ["earlier today", "2026-12-07T18:00:00.000Z", "2026-12-07 10:00", true],
    ["later today", "2026-12-08T01:00:00.000Z", "2026-12-07 17:00", false],
    ["the last minute of today", "2026-12-08T07:59:00.000Z", "2026-12-07 23:59", false],
  ])("shows a deadline set for %s as a dated reply in the user's zone", async (_name, dueAt, deadline, overdue) => {
    mailbox([{ ...undatedRow, gmailQuoteManualDueAt: new Date(dueAt) }]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [dated(dueAt, deadline, overdue)],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
  });

  it("hides a deadline set from the next local midnight until that day, without reading Gmail", async () => {
    mailbox([{ ...undatedRow, gmailQuoteManualDueAt: endOfToday }]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.gmailThread).not.toHaveBeenCalled();

    // On its day it is a dated (here already overdue) reply.
    expect(await todayCustomerReplies("user", tomorrow)).toEqual({
      replies: [dated(endOfToday.toISOString(), "2026-12-08 00:00", true)],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
  });

  it("lets a deadline scheduled outside the page hide its own thread, never another mailbox's", async () => {
    const scheduled = {
      ...undatedRow,
      id: "scheduled-id",
      gmailId: "scheduled-inbound",
      receivedAt: new Date("2026-12-07T18:00:00Z"),
      gmailQuoteManualDueAt: new Date("2026-12-09T01:00:00.000Z"),
    };
    // Same Gmail thread id, but in the linked mailbox: it must not hide the
    // primary mailbox's request.
    mailbox([undatedRow], [{ ...scheduled, linkedInboxAccountId: "linked" }]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      undatedQuotes: [undatedItem()],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.findRows).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user",
          id: { notIn: [row.id] },
          gmailQuoteManualDueAt: { gte: endOfToday },
          OR: [{ linkedInboxAccountId: null, threadId: row.threadId }],
        }),
      }),
    );

    // In the same mailbox thread, the later scheduled quote is the thread's
    // request: nothing shows today, not the older undated one.
    mailbox([undatedRow], [scheduled]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
  });
});

describe("setting a quote deadline", () => {
  const updatedAt = new Date("2026-12-07T21:00:00Z");
  const dueAt = new Date("2026-12-08T01:00:00.000Z");

  beforeEach(() => {
    resetMailbox();
    mocks.findRow.mockResolvedValue({ ...undatedRow, updatedAt });
    mocks.saveReplies.mockResolvedValue({ count: 1 });
  });

  it("writes only the owner's open quote, fenced on owner, mailbox and version, and Today then shows it", async () => {
    expect(await setQuoteManualDeadline("user", row.id, dueAt)).toBe(true);
    expect(mocks.findRow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: row.id,
          userId: "user",
          gmailCustomerReplyVerifiedAt: null,
        }),
      }),
    );
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: row.id,
        userId: "user",
        user: { tokens: { some: { provider: "google" } } },
        linkedInboxAccountId: null,
        threadId: row.threadId,
        gmailId: row.gmailId,
        updatedAt,
        gmailCustomerReplyVerifiedAt: null,
      }),
      data: { gmailQuoteManualDueAt: dueAt },
    });

    // Round trip: the stored instant is the request's dated deadline on Today.
    mailbox([{ ...undatedRow, gmailQuoteManualDueAt: dueAt }]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [
        {
          emailId: row.id,
          threadKey: '[null,"gmail-thread"]',
          from: row.from,
          subject: row.subject,
          reason: UNDATED_REASON,
          deadline: "2026-12-07 17:00",
          dueAt: dueAt.toISOString(),
          overdue: false,
          linkedInboxAccountId: null,
        },
      ],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
  });

  it("hides a quote set for the next day today and shows it as dated on that day", async () => {
    const nextDay = new Date("2026-12-09T01:00:00.000Z"); // Dec 8, 17:00 in Los Angeles
    expect(await setQuoteManualDeadline("user", row.id, nextDay)).toBe(true);
    expect(mocks.saveReplies).toHaveBeenCalledWith(
      expect.objectContaining({ data: { gmailQuoteManualDueAt: nextDay } }),
    );

    mailbox([{ ...undatedRow, gmailQuoteManualDueAt: nextDay }]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    expect(mocks.gmailThread).not.toHaveBeenCalled();
    expect((await todayCustomerReplies("user", tomorrow)).replies).toEqual([
      expect.objectContaining({
        emailId: row.id,
        deadline: "2026-12-08 17:00",
        dueAt: nextDay.toISOString(),
        overdue: false,
      }),
    ]);
  });

  it("fences a linked mailbox row on that same linked Google inbox", async () => {
    mocks.findRow.mockResolvedValue({ ...undatedRow, linkedInboxAccountId: "linked", updatedAt });
    expect(await setQuoteManualDeadline("user", row.id, dueAt)).toBe(true);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: "user",
        user: { linkedInboxAccounts: { some: { id: "linked", provider: "GOOGLE" } } },
        linkedInboxAccountId: "linked",
      }),
      data: { gmailQuoteManualDueAt: dueAt },
    });
  });

  it.each<[string, () => void]>([
    ["missing or another user's mail", () => mocks.findRow.mockResolvedValue(null)],
    [
      "mail from a mailbox that is no longer connected",
      () =>
        mocks.findRow.mockResolvedValue({
          ...undatedRow,
          linkedInboxAccountId: "removed",
          updatedAt,
        }),
    ],
    [
      "a request that is not a quote",
      () => mocks.findRow.mockResolvedValue({ ...row, body: generalRequest, updatedAt }),
    ],
    [
      "a sender labelled as not a customer",
      () =>
        vi
          .mocked(listSenderLabels)
          .mockResolvedValue([
            { scope: "sender", value: "customer@example.com", category: "internal" },
          ]),
    ],
  ])("refuses %s without writing", async (_name, arrange) => {
    arrange();
    expect(await setQuoteManualDeadline("user", row.id, dueAt)).toBe(false);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("refuses a row that changed between the read and the write", async () => {
    mocks.saveReplies.mockResolvedValue({ count: 0 });
    expect(await setQuoteManualDeadline("user", row.id, dueAt)).toBe(false);
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
  });
});

describe("today's customer replies and Gmail reconciliation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.linkedInboxes.mockResolvedValue([LINKED_GMAIL]);
    vi.mocked(listSenderLabels).mockResolvedValue([]);
    mailbox([row]); // the scheduled-quote lookup answers [] unless staged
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

  it.each<{ body: string; dueAt: string; deadline?: string }>([
    { body: request, dueAt: "2026-12-08T01:00:00.000Z" },
    { body: "Could you send us a quote by 5pm today?", dueAt: "2026-12-08T01:00:00.000Z" },
    {
      body: "Please confirm by 10am today. Please submit your quote by 5pm today.",
      dueAt: "2026-12-08T01:00:00.000Z",
    },
    { body: "오늘 오후 5시까지 견적서 보내주세요.", dueAt: "2026-12-08T01:00:00.000Z" },
    { body: "견적서는 오늘 오후 5시까지 보내주실 수 있나요?", dueAt: "2026-12-08T01:00:00.000Z" },
    { body: storefrontRequest, dueAt: "2026-12-08T01:00:00.000Z", deadline: "5pm today" },
    // 5pm ET is 22:00Z on Dec 7, exactly `today`: due now is not yet overdue.
    { body: storefrontEtRequest, dueAt: "2026-12-07T22:00:00.000Z", deadline: "5pm today ET" },
  ])("keeps an unlabeled quote request after an acknowledgement and closes it on delivery: $body", async ({
    body,
    dueAt,
    deadline,
  }) => {
    mailbox([{ ...row, category: "other", body }]);
    expect(await todayCustomerReplies("user", today)).toMatchObject({
      replies: [{ emailId: row.id, dueAt, overdue: false, ...(deadline ? { deadline } : {}) }],
    });
    expect(await todayCustomerReplies("user", tomorrow)).toMatchObject({
      replies: [{ emailId: row.id, overdue: true, ...(deadline ? { dueAt, deadline } : {}) }],
    });

    const ack = sent("customer@example.com", +tomorrow, undefined, row.gmailId, "gmail-ack");
    resetThreadChecks();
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
    resetThreadChecks();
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
    mailbox([row, linked]);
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
    resetThreadChecks();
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
    resetThreadChecks();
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
    [
      "an attached quote whose file name says nothing",
      "Please find attached our quote.",
      "scan0012.pdf",
    ],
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

  it("with persistVerified false, removes a delivered quote from the response without persisting the marker", async () => {
    const reply = sent("customer@example.com", +today);
    mocks.gmailThread.mockResolvedValue({ data: { messages: [inbound(), reply] } });
    serve(full(reply, INLINE_QUOTE));

    const readOnly = await todayCustomerReplies("user", today, undefined, {
      persistVerified: false,
    });
    expect(readOnly).toEqual({ replies: [], gmailCheckIncomplete: false, nextCursor: null });
    expect(mocks.saveReplies).not.toHaveBeenCalled();
    expect(mocks.resolveMailClient).toHaveBeenCalledWith("user", null, { markUnusable: false });

    // The default (the Today route) answers the same response and does persist it.
    expect(await todayCustomerReplies("user", today)).toEqual(readOnly);
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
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
      "an attachment statement next to a file named as something else",
      "Please find attached our quote.",
      "artwork-proof.pdf",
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

  it.each(
    [
      "Please reply by 5pm today to get your quote.",
      "Please reply by 5pm today. Could you send us a quote sometime?",
      "Thanks!\nOn Monday, someone wrote:\nCould you send us a quote by 5pm today?",
      "Could you send us a quote when you have time?",
      "Please reply by 5pm today about the estimate I sent you.",
      "The customer said please send us a quote by 5pm today.",
      "Please send us a quote by today at 5pm IST.",
      "Please reply by 5pm today ET to get your quote.",
      "Please pay the invoice by 5pm today ET.",
      "Please send a quote for a roof if you can deliver by 5pm today.",
      "Please send your quote by 5pm ET - PT.",
      "Please send your quote by 5pm Baghdad time.",
      "견적서 보내주세요, 양식은 오늘 오후 5시까지 작성하면 됩니다.",
      // Explicit quote requests with an unreadable deadline are undated, not
      // unrelated: they are asserted as undated in the next test.
    ].filter((body) => !UNREADABLE_DEADLINE_QUOTES.includes(body)),
  )("does not infer a quote request from unrelated or quoted text: %s", async (body) => {
    mocks.findRows.mockResolvedValueOnce([{ ...row, category: "other", body }]);
    expect((await todayCustomerReplies("user", today)).replies).toEqual([]);
    expect(mocks.gmailThread).not.toHaveBeenCalled();
  });

  it.each(
    UNREADABLE_DEADLINE_QUOTES,
  )("lists a quote request whose written deadline is unreadable as undated, never dated: %s", async (body) => {
    const source = { ...row, category: "other", body };
    const unrelated = {
      ...row,
      id: "unrelated-id",
      gmailId: "unrelated-inbound",
      threadId: "unrelated-thread",
      category: "other",
      body: "Please pay the invoice by 5pm today ET.",
    };
    mailbox([source, unrelated]);
    expect(await todayCustomerReplies("user", today)).toEqual({
      replies: [],
      undatedQuotes: [
        {
          emailId: row.id,
          threadKey: '[null,"gmail-thread"]',
          from: row.from,
          subject: row.subject,
          reason: body,
          linkedInboxAccountId: null,
        },
      ],
      nextCursor: null,
      gmailCheckIncomplete: false,
    });
    // Only the eligible request's thread is read, once; the unrelated one never.
    expect(mocks.gmailThread).toHaveBeenCalledTimes(1);
    expect(mocks.gmailThread).toHaveBeenCalledWith(
      expect.objectContaining({ id: row.threadId }),
      expect.any(Object),
    );
    // The scheduled-quote lookup asks about the page's threads, read beside the rest.
    expect(mocks.findRows).toHaveBeenCalledTimes(2);
    expect(mocks.findRows).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user",
          id: { notIn: [row.id, unrelated.id] },
          OR: expect.arrayContaining([{ linkedInboxAccountId: null, threadId: row.threadId }]),
        }),
      }),
    );
    expect(mocks.saveReplies).not.toHaveBeenCalled();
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

  describe("the last check of a thread", () => {
    const START = +new Date("2026-12-07T22:00:00Z");
    const ask = () => todayCustomerReplies("user", new Date());
    const answered = { data: { messages: [inbound(), sent("customer@example.com", +today)] } };
    const REFRESH_MS = 60_000;

    beforeEach(() => {
      vi.useFakeTimers({ now: START });
      mocks.findRows.mockResolvedValue([{ ...row, body: generalRequest }]);
      mocks.gmailThread.mockResolvedValue({ data: { messages: [inbound()] } });
    });
    afterEach(() => vi.useRealTimers());

    it("does not hold the list up, and an answer given in Gmail is gone one refresh later", async () => {
      await ask();
      vi.advanceTimersByTime(REFRESH_MS);
      let arrive!: (value: unknown) => void;
      mocks.gmailThread.mockReturnValueOnce(
        new Promise((resolve) => {
          arrive = resolve;
        }),
      );
      expect((await ask()).replies).toHaveLength(1);
      expect(mocks.saveReplies).not.toHaveBeenCalled();
      arrive(answered);
      await vi.advanceTimersByTimeAsync(0);
      // Remembered in the database by the check itself, so it stays gone.
      expect(mocks.saveReplies).toHaveBeenCalledWith({
        where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
        data: { gmailCustomerReplyVerifiedAt: new Date(START + REFRESH_MS) },
      });
      vi.advanceTimersByTime(1_000);
      expect((await ask()).replies).toEqual([]);
    });

    it("asks at once after a reply through Klorn", async () => {
      await ask();
      vi.advanceTimersByTime(2_000);
      mocks.findRows.mockResolvedValue([
        { ...row, body: generalRequest, repliedAt: new Date(START + 1_000) },
      ]);
      mocks.gmailThread.mockResolvedValue(answered);
      expect((await ask()).replies).toEqual([]);
    });

    it("asks at once when the database knows of a later mail the user sent in the thread", async () => {
      const sentRow = (inbox: string, at: number) => ({
        inbox,
        threadId: row.threadId,
        sentAt: new Date(at),
      });
      await ask();
      vi.advanceTimersByTime(2_000);
      // Another mailbox's thread of the same id, and a mail from before the check, say nothing.
      mocks.sentInThreads.mockResolvedValue([
        sentRow("linked", START + 1_000),
        sentRow("primary", START - 1_000),
      ]);
      await ask();
      expect(mocks.gmailThread).toHaveBeenCalledTimes(1);
      mocks.sentInThreads.mockResolvedValue([sentRow("primary", START + 1_000)]);
      mocks.gmailThread.mockResolvedValue(answered);
      expect((await ask()).replies).toEqual([]);
      expect(mocks.sentInThreads.mock.calls[0]?.[0].where).toEqual({
        userId: "user",
        threadId: { in: [row.threadId] },
      });
    });

    it("asks at once when the thread holds another request", async () => {
      await ask();
      const second = { ...row, id: "second", gmailId: "gmail-second", body: generalRequest };
      mocks.findRows.mockResolvedValue([second, { ...row, body: generalRequest }]);
      await ask();
      expect(mocks.gmailThread).toHaveBeenCalledTimes(2);
    });

    it("asks at once when Gmail could not be reached the last time", async () => {
      mocks.gmailThread.mockRejectedValueOnce(new Error("timeout"));
      expect((await ask()).gmailCheckIncomplete).toBe(true);
      expect((await ask()).gmailCheckIncomplete).toBe(false);
    });

    it("keeps one user's checks from another, and forgets a deleted user's", async () => {
      await ask();
      await todayCustomerReplies("other-user", new Date());
      expect(mocks.gmailThread).toHaveBeenCalledTimes(2);
      forgetThreadChecks("user");
      await todayCustomerReplies("other-user", new Date());
      expect(mocks.gmailThread).toHaveBeenCalledTimes(2);
      await ask();
      expect(mocks.gmailThread).toHaveBeenCalledTimes(3);
    });

    it("answers a read-only caller from Gmail itself", async () => {
      await ask();
      mocks.gmailThread.mockResolvedValue(answered);
      const readOnly = await todayCustomerReplies("user", new Date(), undefined, {
        persistVerified: false,
      });
      expect(readOnly.replies).toEqual([]);
      expect(mocks.saveReplies).not.toHaveBeenCalled();
    });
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
    expect(mocks.findRows).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: { id: "page-24" }, skip: 1, take: 26 }),
    );
  });
});

describe("how far back Today looks", () => {
  beforeEach(resetMailbox);

  /** The page query as the database would answer it: only rows on or after its receivedAt bound. */
  function mailboxWithWindow(page: ReadonlyArray<{ receivedAt: Date }>) {
    mocks.findRows.mockImplementation(
      async ({
        where,
      }: {
        where: { gmailQuoteManualDueAt?: unknown; receivedAt?: { gte?: Date } };
      }) => {
        if (where.gmailQuoteManualDueAt) return [];
        const since = where.receivedAt?.gte;
        return since ? page.filter((r) => r.receivedAt >= since) : page;
      },
    );
  }

  const daysAfter = (days: number) => new Date(receivedAt.getTime() + days * 86_400_000);

  it("is 90 days", () => {
    expect(CUSTOMER_REPLY_WINDOW_DAYS).toBe(90);
  });

  it("still lists an unanswered request 89 days old", async () => {
    mailboxWithWindow([undatedRow]);
    expect((await todayCustomerReplies("user", daysAfter(89))).undatedQuotes).toEqual([
      undatedItem(),
    ]);
  });

  it("no longer lists one 91 days old", async () => {
    mailboxWithWindow([undatedRow]);
    const response = await todayCustomerReplies("user", daysAfter(91));
    expect(response.replies).toEqual([]);
    expect(response.undatedQuotes ?? []).toEqual([]);
    expect(mocks.gmailThread).not.toHaveBeenCalled();
  });

  it("bounds the page query by the window counted from now, and nothing else", async () => {
    mailbox([row]);
    const now = today;
    await todayCustomerReplies("user", now);
    const page = mocks.findRows.mock.calls.find(([args]) => !isScheduledLookup(args));
    expect(page?.[0].where.receivedAt).toEqual({
      gte: new Date(now.getTime() - 90 * 86_400_000),
    });
  });
});

describe("the customer mail page query and quote words in the body", () => {
  beforeEach(() => {
    resetMailbox();
    resetQuoteBodyScans();
  });
  const quoteClause = () => {
    const where = mocks.findRows.mock.calls[0]?.[0].where as {
      AND: Array<{ OR?: Array<{ OR?: unknown[] }> }>;
    };
    return where.AND.at(-1)?.OR?.at(-1)?.OR?.[0];
  };

  it("asks for the mails the body scan found, and reads no body itself", async () => {
    mailbox([row]);
    mocks.scanBodies.mockResolvedValueOnce([{ id: "quote-mail" }]);
    await todayCustomerReplies("user", today);
    expect(quoteClause()).toEqual({ id: { in: ["quote-mail"] } });
    expect(JSON.stringify(mocks.findRows.mock.calls[0]?.[0].where)).not.toContain('"body"');
  });

  it("matches the bodies itself when the scan hangs", async () => {
    vi.useFakeTimers({ now: today });
    try {
      mailbox([row]);
      mocks.scanBodies.mockReturnValueOnce(new Promise(() => {}));
      const replies = todayCustomerReplies("user", today);
      await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS);
      await replies;
    } finally {
      vi.useRealTimers();
    }
    expect(quoteClause()).toEqual(quoteBodyMatch);
  });

  it("matches the bodies itself when the scan found too many to list", async () => {
    mailbox([row]);
    mocks.scanBodies.mockResolvedValueOnce(
      Array.from({ length: MAX_QUOTE_BODY_IDS + 1 }, (_, i) => ({ id: `m${i}` })),
    );
    await todayCustomerReplies("user", today);
    expect(quoteClause()).toEqual(quoteBodyMatch);
  });
});

describe("the customer mail page query and bulk mail", () => {
  type Clause = { OR?: Array<Record<string, unknown>> };
  const headers = [null, "", "x@example.com"];
  const cases = headers.flatMap((mailto) => headers.map((url) => ({ mailto, url })));

  it.each(cases)("leaves out exactly what the code drops (mailto $mailto, url $url)", async ({
    mailto,
    url,
  }) => {
    const source = { ...row, listUnsubscribeMailto: mailto, listUnsubscribeUrl: url };
    mailbox([source]);
    const response = await todayCustomerReplies("user", today);
    const keptByCode = response.replies.length === 1;

    const where = mocks.findRows.mock.calls[0]?.[0].where as { AND: Clause[] };
    const bulk = where.AND.filter(({ OR }) =>
      OR?.some((c) => "listUnsubscribeMailto" in c || "listUnsubscribeUrl" in c),
    );
    expect(bulk).toHaveLength(2);
    const keptByQuery = bulk.every(({ OR }) =>
      OR?.some((c) =>
        Object.entries(c).every(([k, v]) => (source as Record<string, unknown>)[k] === v),
      ),
    );
    expect(keptByQuery).toBe(keptByCode);
    expect(keptByCode).toBe(!mailto && !url);
  });

  it("still reads one row past the page of 25, and logs only a count of thread reads", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mailbox([row]);
    await todayCustomerReplies("user", today);
    expect(mocks.findRows.mock.calls[0]?.[0].take).toBe(26);
    expect(log).toHaveBeenCalledWith("[customer-replies] gmail threads=1 waited=1");
    log.mockRestore();
  });

  it("counts the requests found by their words, and no more than counts them", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const byWords = { ...undatedRow, body: "How much would two window decals be?" };
    const page = [
      undatedRow,
      { ...byWords, id: "older", gmailId: "g-older", threadId: "t-older" },
      {
        ...byWords,
        id: "newer",
        gmailId: "g-newer",
        threadId: "t-newer",
        receivedAt: new Date(Date.now() + 1000),
      },
    ];
    const lines = () => log.mock.calls.flat().filter((line) => /words listed/.test(String(line)));
    try {
      mailbox(page);
      await todayCustomerReplies("user", today);
      expect(lines()).toEqual([]);

      vi.stubEnv("PRICE_REQUEST_WORDS_ENABLED", "true");
      const { undatedQuotes } = await todayCustomerReplies("user", today);
      expect(undatedQuotes).toHaveLength(3);
      expect(JSON.stringify(undatedQuotes)).not.toContain("byWords");
      expect(lines()).toEqual([
        "[customer-replies] words listed=2 new=1 looked=3 lookedNew=1 user=user",
      ]);
    } finally {
      vi.stubEnv("PRICE_REQUEST_WORDS_ENABLED", "");
      log.mockRestore();
    }
  });
});

describe.each(["NAVER", "ICLOUD"])("customer mail in a %s mailbox", (provider) => {
  const imapRow = {
    ...undatedRow,
    id: "imap-mail",
    gmailId: "imap:owner@example.com:7",
    threadId: null,
    linkedInboxAccountId: "imap-box",
    repliedAt: null as Date | null,
  };
  const repliedAt = new Date(+receivedAt + 3_600_000);
  const reply = { inbox: "imap-box", to: "Customer <customer@example.com>", sentAt: repliedAt };

  beforeEach(() => {
    resetMailbox();
    mocks.saveReplies.mockResolvedValue({ count: 1 });
    mocks.linkedInboxes.mockResolvedValue([LINKED_GMAIL, { id: "imap-box", provider }]);
  });

  it("lists each request on its own, without reading Gmail, and lets the user close it", async () => {
    mailbox([imapRow, { ...imapRow, id: "imap-mail-2", body: request }]);
    const result = await todayCustomerReplies("user", today);
    expect(result.undatedQuotes).toEqual([
      {
        emailId: "imap-mail",
        threadKey: '["imap-box",null,"imap-mail"]',
        from: row.from,
        subject: row.subject,
        reason: UNDATED_REASON,
        canMarkDone: true,
        linkedInboxAccountId: "imap-box",
      },
    ]);
    expect(result.replies).toMatchObject([{ emailId: "imap-mail-2", canMarkDone: true }]);
    expect(result.gmailCheckIncomplete).toBe(false);
    expect(mocks.gmailThread).not.toHaveBeenCalled();
    expect(mocks.resolveMailClient).not.toHaveBeenCalled();
  });

  it("closes a plain request the user answered through Klorn", async () => {
    mailbox([{ ...imapRow, category: "customer", body: generalRequest, repliedAt }]);
    mocks.sentMail.mockResolvedValue([reply]);
    expect((await todayCustomerReplies("user", today)).replies).toEqual([]);
    expect(mocks.sentMail.mock.calls[0]?.[0].where.origin).toEqual({ in: ["user", "approved"] });
    expect(mocks.saveReplies).toHaveBeenCalledWith(
      expect.objectContaining({ data: { gmailCustomerReplyVerifiedAt: today } }),
    );
  });

  it.each([
    ["an unattended reply leaves no user mail", []],
    ["mail to someone else", [{ ...reply, to: "other@example.com" }]],
    ["mail from another mailbox", [{ ...reply, inbox: "primary" }]],
    ["mail sent before the request", [{ ...reply, sentAt: new Date(+receivedAt - 1) }]],
  ])("keeps a request open when there is only %s", async (_name, sentMail) => {
    mailbox([{ ...imapRow, category: "customer", body: generalRequest, repliedAt }]);
    mocks.sentMail.mockResolvedValue(sentMail);
    expect((await todayCustomerReplies("user", today)).replies).toHaveLength(1);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("keeps an answered quote request, because nothing shows the quote went out", async () => {
    mailbox([{ ...imapRow, repliedAt }]);
    mocks.sentMail.mockResolvedValue([reply]);
    expect((await todayCustomerReplies("user", today)).undatedQuotes).toMatchObject([
      { emailId: "imap-mail", quoteStatus: "unverified", canMarkDone: true },
    ]);
  });

  it("leaves out a mass mailing whose unsubscribe header was not stored", async () => {
    mailbox([{ ...imapRow, category: "other", body: `${UNDATED}\n\nUnsubscribe here` }]);
    expect((await todayCustomerReplies("user", today)).undatedQuotes).toBeUndefined();
  });

  it("saves the user's own deadline, fenced on the same mailbox", async () => {
    mocks.findRow.mockResolvedValue({ ...imapRow, updatedAt: receivedAt });
    expect(await setQuoteManualDeadline("user", "imap-mail", today)).toBe(true);
    expect(mocks.saveReplies.mock.calls[0]?.[0].where).toMatchObject({
      user: { linkedInboxAccounts: { some: { id: "imap-box", provider } } },
      threadId: null,
    });
  });

  it("closes and reopens only the user's own mail in an IMAP mailbox", async () => {
    const where = { id: "imap-mail", userId: "user", linkedInboxAccountId: { in: ["imap-box"] } };
    mocks.findRow.mockResolvedValue({ ...imapRow, gmailCustomerReplyVerifiedAt: null });
    expect(await setCustomerReplyDone("user", "imap-mail", true)).toBe(true);
    expect(mocks.findRow.mock.calls[0]?.[0].where).toEqual(where);
    expect(mocks.saveReplies).toHaveBeenLastCalledWith({
      where: { ...where, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: expect.any(Date) },
    });
    expect(await setCustomerReplyDone("user", "imap-mail", false)).toBe(true);
    expect(mocks.saveReplies).toHaveBeenLastCalledWith({
      where,
      data: { gmailCustomerReplyVerifiedAt: null },
    });
    mocks.findRow.mockResolvedValue(null);
    mocks.saveReplies.mockClear();
    expect(await setCustomerReplyDone("user", "someone-elses", true)).toBe(false);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("closes only mail that is an open customer request", async () => {
    // Not a customer request at all: nothing is stamped.
    mocks.findRow.mockResolvedValue({
      ...imapRow,
      body: "Thanks, see you next week.",
      snippet: "Thanks, see you next week.",
      gmailCustomerReplyVerifiedAt: null,
    });
    expect(await setCustomerReplyDone("user", "imap-mail", true)).toBe(false);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
    // Already closed: answered true without a second write.
    mocks.findRow.mockResolvedValue({ ...imapRow, gmailCustomerReplyVerifiedAt: receivedAt });
    expect(await setCustomerReplyDone("user", "imap-mail", true)).toBe(true);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });
});

it("refuses to close a request when only Gmail is connected", async () => {
  resetMailbox();
  expect(await setCustomerReplyDone("user", row.id, true)).toBe(false);
  expect(mocks.saveReplies).not.toHaveBeenCalled();
});

describe("marking a Gmail thread done by hand (CUSTOMER_REPLY_GMAIL_DONE_ENABLED)", () => {
  const FLAG = "CUSTOMER_REPLY_GMAIL_DONE_ENABLED";
  const stored = (inboxId: string | null, marker: Date | null = null) => ({
    threadId: row.threadId,
    linkedInboxAccountId: inboxId,
    receivedAt,
    gmailCustomerReplyVerifiedAt: marker,
  });

  beforeEach(() => {
    resetMailbox();
    vi.stubEnv(FLAG, "true");
    mocks.saveReplies.mockResolvedValue({ count: 2 });
  });
  afterEach(() => {
    // Only this block's own variables: the file may hold other stubs.
    vi.stubEnv(FLAG, "");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
  });

  it("offers the control on a Gmail row, scoped to the thread, only while the flag is open", async () => {
    expect((await todayCustomerReplies("user", today)).undatedQuotes).toEqual([
      undatedItem(undatedRow, null, { canMarkDone: true, doneScope: "thread" }),
    ]);
    vi.stubEnv(FLAG, "");
    expect((await todayCustomerReplies("user", today)).undatedQuotes).toEqual([undatedItem()]);
  });

  it("opens to the rollout cohort alone", async () => {
    vi.stubEnv(FLAG, "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user");
    mocks.findRow.mockResolvedValue(stored(null));
    expect(await setCustomerReplyDone("user", row.id, true)).toBe(true);
    expect(await setCustomerReplyDone("someone-else", row.id, true)).toBe(false);
  });

  it.each([
    ["the primary account", null],
    ["a linked Gmail inbox", "linked"],
  ])("closes the whole thread up to the request in %s, and only there", async (_name, inboxId) => {
    mocks.findRow.mockResolvedValue(stored(inboxId));
    expect(await setCustomerReplyDone("user", row.id, true)).toBe(true);
    // The mail must be the user's, threaded, and in a still connected Gmail mailbox.
    expect(mocks.findRow.mock.calls[0]?.[0].where).toEqual({
      id: row.id,
      userId: "user",
      threadId: { not: null },
      OR: [{ linkedInboxAccountId: null }, { linkedInboxAccountId: "linked" }],
    });
    // The thread's mails are read in the mail's own mailbox: the same thread
    // id in another mailbox is another thread. A mail the customer sends
    // later is not read, so it is not closed and reopens the row.
    expect(mocks.findRows.mock.calls.at(-1)?.[0].where).toEqual({
      userId: "user",
      linkedInboxAccountId: inboxId,
      threadId: row.threadId,
      receivedAt: { lte: receivedAt },
      gmailCustomerReplyVerifiedAt: null,
    });
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: [row.id] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: expect.any(Date) },
    });
  });

  it("closes every open request of the thread, and leaves one that is not shown yet", async () => {
    vi.useFakeTimers({ now: today });
    try {
      const older = { ...undatedRow, id: "older-open" };
      // Not shown today: a deadline read from the mail, or set by the user, after today.
      const dueLater = {
        ...undatedRow,
        id: "due-later",
        body: "Please send your quote by Dec 30.",
      };
      const scheduled = { ...undatedRow, id: "scheduled", gmailQuoteManualDueAt: tomorrow };
      const notARequest = { ...undatedRow, id: "thanks", body: "Thanks, talk soon." };
      mailbox([undatedRow, older, dueLater, scheduled, notARequest]);
      mocks.findRow.mockResolvedValue(stored(null));
      expect(await setCustomerReplyDone("user", row.id, true)).toBe(true);
      expect(mocks.saveReplies.mock.calls[0]?.[0].where.id).toEqual({
        in: [row.id, "older-open"],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a mail that is not an open request today", async () => {
    mailbox([{ ...undatedRow, gmailQuoteManualDueAt: new Date(Date.now() + 7 * 86_400_000) }]);
    mocks.findRow.mockResolvedValue(stored(null));
    expect(await setCustomerReplyDone("user", row.id, true)).toBe(false);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("takes it back for exactly the mails that were closed together", async () => {
    const marker = new Date("2026-12-07T21:00:00.123Z");
    mocks.findRow.mockResolvedValue(stored("linked", marker));
    expect(await setCustomerReplyDone("user", row.id, false)).toBe(true);
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: {
        userId: "user",
        linkedInboxAccountId: "linked",
        threadId: row.threadId,
        gmailCustomerReplyVerifiedAt: marker,
      },
      data: { gmailCustomerReplyVerifiedAt: null },
    });
  });

  it("writes nothing when the thread is already in the asked state", async () => {
    mocks.findRow.mockResolvedValue(stored(null, new Date()));
    expect(await setCustomerReplyDone("user", row.id, true)).toBe(true);
    mocks.findRow.mockResolvedValue(stored(null));
    expect(await setCustomerReplyDone("user", row.id, false)).toBe(true);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("refuses mail that is missing, someone else's, unthreaded or in a disconnected mailbox", async () => {
    mocks.findRow.mockResolvedValue(null);
    expect(await setCustomerReplyDone("user", "unknown", true)).toBe(false);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("refuses while the flag is closed, without reading the mail", async () => {
    vi.stubEnv(FLAG, "");
    expect(await setCustomerReplyDone("user", row.id, true)).toBe(false);
    expect(mocks.findRow).not.toHaveBeenCalled();
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("never contacts Gmail", async () => {
    mocks.findRow.mockResolvedValue(stored(null));
    await setCustomerReplyDone("user", row.id, true);
    mocks.findRow.mockResolvedValue(stored(null, new Date()));
    await setCustomerReplyDone("user", row.id, false);
    expect(mocks.resolveMailClient).not.toHaveBeenCalled();
    expect(mocks.gmailThread).not.toHaveBeenCalled();
    expect(mocks.gmailMessage).not.toHaveBeenCalled();
  });

  it("still closes an IMAP mail alone when the same user also has Gmail", async () => {
    mocks.linkedInboxes.mockResolvedValue([LINKED_GMAIL, { id: "imap-box", provider: "NAVER" }]);
    mocks.saveReplies.mockResolvedValue({ count: 1 });
    mocks.findRow.mockResolvedValue({
      ...row,
      id: "imap-mail",
      gmailId: "imap:owner@example.com:7",
      threadId: null,
      linkedInboxAccountId: "imap-box",
      repliedAt: null,
      gmailCustomerReplyVerifiedAt: null,
    });
    expect(await setCustomerReplyDone("user", "imap-mail", true)).toBe(true);
    expect(mocks.saveReplies).toHaveBeenCalledTimes(1);
    expect(mocks.saveReplies.mock.calls[0]?.[0].where).toEqual({
      id: "imap-mail",
      userId: "user",
      linkedInboxAccountId: { in: ["imap-box"] },
      gmailCustomerReplyVerifiedAt: null,
    });
    // Only the IMAP lookup ran; the Gmail thread path was never reached.
    expect(mocks.findRow).toHaveBeenCalledTimes(1);
    expect(mocks.findRows).not.toHaveBeenCalled();
  });

  it("lists a later customer mail of a closed thread as a new request", async () => {
    // The closed mails carry the marker and are left out by the page query;
    // the later mail has none, so it is read and judged like any other.
    const later = { ...undatedRow, id: "later-db-id", gmailId: "gmail-later" };
    mailbox([later]);
    mocks.gmailThread.mockResolvedValue({
      data: { messages: [inbound(), inbound("gmail-later")] },
    });
    const page = await todayCustomerReplies("user", today);
    expect(page.undatedQuotes).toMatchObject([{ emailId: "later-db-id", canMarkDone: true }]);
    expect(mocks.findRows.mock.calls.at(-1)?.[0].where.gmailCustomerReplyVerifiedAt).toBeNull();
  });
});

describe("customer mail in an Outlook mailbox (CUSTOMER_REPLY_OUTLOOK_ENABLED)", () => {
  const FLAGS = ["CUSTOMER_REPLY_OUTLOOK_ENABLED", "OUTLOOK_INBOX_ENABLED"] as const;
  const outlookRow = {
    ...undatedRow,
    id: "outlook-mail",
    gmailId: "outlook:owner@example.com:AAMk",
    threadId: null,
    linkedInboxAccountId: "outlook-box",
    repliedAt: null as Date | null,
  };
  const repliedAt = new Date(+receivedAt + 3_600_000);
  const mailboxFilter = () =>
    mocks.findRows.mock.calls
      .at(-1)?.[0]
      .where.AND.find((part: { OR?: Array<{ linkedInboxAccountId?: unknown }> }) =>
        part.OR?.some((item) => "linkedInboxAccountId" in item),
      ).OR;

  beforeEach(() => {
    resetMailbox();
    for (const flag of FLAGS) vi.stubEnv(flag, "true");
    mocks.saveReplies.mockResolvedValue({ count: 1 });
    mocks.linkedInboxes.mockResolvedValue([
      LINKED_GMAIL,
      { id: "outlook-box", provider: "OUTLOOK" },
    ]);
  });
  afterEach(() => {
    for (const flag of FLAGS) vi.stubEnv(flag, "");
  });

  it("lists each request on its own, from its own mailbox, without reading Gmail", async () => {
    mailbox([outlookRow, { ...outlookRow, id: "outlook-mail-2", body: request }]);
    const result = await todayCustomerReplies("user", today);
    expect(result.undatedQuotes).toEqual([
      {
        emailId: "outlook-mail",
        threadKey: '["outlook-box",null,"outlook-mail"]',
        from: row.from,
        subject: row.subject,
        reason: UNDATED_REASON,
        canMarkDone: true,
        linkedInboxAccountId: "outlook-box",
      },
    ]);
    expect(result.replies).toMatchObject([
      { emailId: "outlook-mail-2", canMarkDone: true, linkedInboxAccountId: "outlook-box" },
    ]);
    expect(mailboxFilter()).toContainEqual({ linkedInboxAccountId: "outlook-box" });
    expect(mocks.gmailThread).not.toHaveBeenCalled();
    expect(mocks.resolveMailClient).not.toHaveBeenCalled();
  });

  it.each(FLAGS)("leaves the mailbox out while %s is closed", async (flag) => {
    vi.stubEnv(flag, "");
    mailbox([]);
    await todayCustomerReplies("user", today);
    expect(mailboxFilter()).toEqual([
      { linkedInboxAccountId: null, threadId: { not: null } },
      { linkedInboxAccountId: "linked", threadId: { not: null } },
    ]);
    expect(await setCustomerReplyDone("user", "outlook-mail", true)).toBe(false);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("closes a plain request on the user's reply through Klorn, with no sent-mail lookup", async () => {
    mailbox([{ ...outlookRow, category: "customer", body: generalRequest, repliedAt }]);
    expect(await todayCustomerReplies("user", today)).toMatchObject({ replies: [] });
    expect(mocks.sentMail).not.toHaveBeenCalled();
    expect(mocks.saveReplies).toHaveBeenCalledWith({
      where: { userId: "user", id: { in: ["outlook-mail"] }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: today },
    });
  });

  it("keeps a plain request the user has not answered", async () => {
    mailbox([{ ...outlookRow, category: "customer", body: generalRequest }]);
    expect((await todayCustomerReplies("user", today)).replies).toHaveLength(1);
    expect(mocks.saveReplies).not.toHaveBeenCalled();
  });

  it("keeps an answered quote request, because nothing shows the quote went out", async () => {
    mailbox([{ ...outlookRow, repliedAt }]);
    expect((await todayCustomerReplies("user", today)).undatedQuotes).toMatchObject([
      { emailId: "outlook-mail", quoteStatus: "unverified", canMarkDone: true },
    ]);
  });

  it("still asks for sent mail to close an IMAP reply next to an Outlook one", async () => {
    mocks.linkedInboxes.mockResolvedValue([
      { id: "outlook-box", provider: "OUTLOOK" },
      { id: "imap-box", provider: "NAVER" },
    ]);
    const plain = { ...outlookRow, category: "customer", body: generalRequest, repliedAt };
    mailbox([plain, { ...plain, id: "imap-mail", linkedInboxAccountId: "imap-box" }]);
    expect((await todayCustomerReplies("user", today)).replies).toMatchObject([
      { emailId: "imap-mail" },
    ]);
    expect(mocks.sentMail).toHaveBeenCalledTimes(1);
    expect(mocks.sentMail.mock.calls[0]?.[0].where.OR).toHaveLength(1);
  });

  it("closes and reopens the user's own mail, fenced on the Outlook mailbox", async () => {
    const where = {
      id: "outlook-mail",
      userId: "user",
      linkedInboxAccountId: { in: ["outlook-box"] },
    };
    mocks.findRow.mockResolvedValue({ ...outlookRow, gmailCustomerReplyVerifiedAt: null });
    expect(await setCustomerReplyDone("user", "outlook-mail", true)).toBe(true);
    expect(mocks.findRow.mock.calls[0]?.[0].where).toEqual(where);
    expect(mocks.saveReplies).toHaveBeenLastCalledWith({
      where: { ...where, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: expect.any(Date) },
    });
    expect(await setCustomerReplyDone("user", "outlook-mail", false)).toBe(true);
    expect(mocks.saveReplies).toHaveBeenLastCalledWith({
      where,
      data: { gmailCustomerReplyVerifiedAt: null },
    });
  });

  it("saves the user's own deadline, fenced on the same mailbox", async () => {
    mocks.findRow.mockResolvedValue({ ...outlookRow, updatedAt: receivedAt });
    expect(await setQuoteManualDeadline("user", "outlook-mail", today)).toBe(true);
    expect(mocks.saveReplies.mock.calls[0]?.[0].where).toMatchObject({
      user: { linkedInboxAccounts: { some: { id: "outlook-box", provider: "OUTLOOK" } } },
      threadId: null,
    });
  });
});

describe("a deadline whose mail names no hour", () => {
  // The user is in Los Angeles; the mail came Monday 7 December.
  const at = (local: string) => new Date(`2026-12-${local}:00-08:00`);
  const read = async (body: string, now: Date, over: object = {}) => {
    mailbox([{ ...row, body, ...over }]);
    mocks.gmailThread.mockResolvedValueOnce({ data: { messages: [inbound()] } });
    const { replies } = await todayCustomerReplies("user", now);
    return replies.map(({ dueAt, dueTimeKnown, overdue }) => ({ dueAt, dueTimeKnown, overdue }))[0];
  };

  it.each([
    ["today", "Please reply by today with your estimate.", "07T16:00", "08T00:01"],
    ["오늘", "오늘까지 회신 부탁드립니다.", "07T16:00", "08T00:01"],
    ["tomorrow", "Please reply by tomorrow with your estimate.", "08T16:00", "09T00:01"],
    ["midnight", "Please reply by midnight with your estimate.", "07T16:00", "08T00:01"],
    // Read as noon: at 15:00 it is not late, for nobody wrote noon.
    ["tomorrow morning", "Please reply by tomorrow morning.", "08T15:00", "09T00:01"],
  ])("by %s: no hour, and late only once the day is over", async (_, body, inTheDay, after) => {
    expect(await read(body, at(inTheDay))).toMatchObject({ dueTimeKnown: false, overdue: false });
    expect(await read(body, at(after))).toMatchObject({ dueTimeKnown: false, overdue: true });
  });

  it.each([
    ["5pm", "Please reply by 5pm today.", "07T16:59", "07T17:01"],
    ["noon", "Please reply by noon tomorrow.", "08T11:59", "08T12:01"],
    ["오후 5시", "오늘 오후 5시까지 회신 부탁드립니다.", "07T16:59", "07T17:01"],
    ["five", "Please reply by five.", "07T16:59", "07T17:01"],
    ["5시", "오늘 5시까지 회신 부탁드립니다.", "07T16:59", "07T17:01"],
    [
      "a weekday in brackets",
      "12월 8일(화요일) 오후 3시까지 회신 부탁드립니다.",
      "08T14:59",
      "08T15:01",
    ],
    // Another zone's hour is still an hour the sender wrote.
    ["5pm ET", "Please reply by 5pm ET.", "07T13:59", "07T14:01"],
  ])("by %s: a written hour is late at that hour", async (_, body, before, after) => {
    expect(await read(body, at(before))).toMatchObject({ dueTimeKnown: undefined, overdue: false });
    expect(await read(body, at(after))).toMatchObject({ dueTimeKnown: undefined, overdue: true });
  });

  it("a deadline the user set has the hour they chose", async () => {
    const body = "Could you send your quote for the storefront signs?";
    const over = { gmailQuoteManualDueAt: at("07T15:00") };
    expect(await read(body, at("07T15:01"), over)).toMatchObject({
      dueTimeKnown: undefined,
      overdue: true,
    });
  });
});

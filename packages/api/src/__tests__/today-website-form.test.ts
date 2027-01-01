import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUOTE_REQUEST_FORMS_FLAG } from "../config.js";
import { resetQuoteBodyScans } from "../mail/quote-body-scan.js";
import { resetQuoteRequestModelReads } from "../mail/quote-request-model-queue.js";
import {
  MODEL_READ_FORM_NOTE,
  MODEL_READ_SYSTEM,
  QUOTE_REQUEST_MODEL_READ_FLAG,
} from "../mail/quote-request-model-read.js";
import { resetPersonalMailScans } from "../mail/quote-request-unread.js";
import { listSenderLabels } from "../mail/sender-labels.js";

/**
 * A website form's mail in Today's "Customers to reply"
 * (QUOTE_REQUEST_FORMS_ENABLED), and the same mailbox with the flag unset.
 */

type Args = {
  where: { id?: string | { in?: string[] }; threadId?: string };
  select?: object;
  take?: number;
};
const mocks = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown> & { id: string }>,
  queries: [] as unknown[],
  replyTo: null as string | null,
  sent: [] as Array<Record<string, unknown>>,
  gmailGet: vi.fn(),
  threadGet: vi.fn(),
  updateMany: vi.fn(),
  sentMessages: vi.fn(),
  linkedInboxes: vi.fn(),
}));

vi.mock("../mail/quote-request-read-room.js", () => ({ moneyForRead: async () => true }));
vi.mock("../pim/coattendance/coattendance-store.js", () => ({
  loadOwnAddresses: async () => new Set(["me@shop.example.com"]),
}));
vi.mock("../privacy/account-write-check.js", () => ({
  accountAllowsWork: async () => true,
  writeUnlessWiped: async () => true,
}));
vi.mock("../db.js", async () => {
  const { servesMailTexts } = await import("./helpers/mail-texts.js");
  return {
    prisma: {
      userToken: { findFirst: async () => ({ id: "primary-token" }) },
      linkedInboxAccount: { findMany: mocks.linkedInboxes },
      sentMessage: { findMany: mocks.sentMessages },
      analyticsEvent: { findMany: async () => [], create: async () => ({}) },
      emailMessage: {
        findMany: servesMailTexts(async (args: Args) => {
          mocks.queries.push(args);
          const keys = Object.keys(args.select ?? {}).join();
          if (keys === "id") return [];
          const byId = args.where.id;
          const ids = typeof byId === "object" ? byId.in : undefined;
          if (ids) return mocks.rows.filter(({ id }) => ids.includes(id));
          if (args.where.threadId) return mocks.rows.filter(({ id }) => !byId || id === byId);
          // The page query names none of these mails; the search for unread mail sees all.
          return args.take === 26 ? [] : mocks.rows;
        }),
        findFirst: async ({ where }: Args) => mocks.rows.find(({ id }) => id === where.id) ?? null,
        updateMany: mocks.updateMany,
      },
    },
  };
});
vi.mock("../user-timezone.js", () => ({ getUserTimeZone: async () => "America/Los_Angeles" }));
vi.mock("../mail/sender-labels.js", () => ({ listSenderLabels: vi.fn() }));
vi.mock("../mail/gmail.js", () => ({ resolveMailClient: async () => ({}) }));
vi.mock("../mail/sent-errors.js", () => ({ reportSentError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => ({}) }));
vi.mock("googleapis", () => ({
  google: {
    gmail: () => ({
      users: { threads: { get: mocks.threadGet }, messages: { get: mocks.gmailGet } },
    }),
  },
}));

import {
  resetThreadChecks,
  setCustomerReplyDone,
  todayCustomerReplies,
} from "../mail/today-customer-replies.js";
import { websiteFormFor } from "../mail/website-form-reply.js";

// A thread's last check is remembered; each test starts with none.
beforeEach(resetThreadChecks);

const receivedAt = new Date("2026-12-07T17:00:00Z");
const today = new Date("2026-12-07T22:00:00Z");
const QUOTE_TEXT = Buffer.from("Please find attached our quote.").toString("base64url");
const FORM_TEXT = "Name: Jo Bloggs\nEmail: jo@example.com\nMessage: What would a new gate be?";
const row = (id: string, body = FORM_TEXT, over: object = {}) => ({
  id,
  gmailId: `gmail-${id}`,
  threadId: "one-thread",
  linkedInboxAccountId: null,
  from: "Shop website <noreply@forms.example.com>",
  to: "info@shop.example.com",
  cc: null,
  subject: "New submission",
  body,
  htmlBody: null,
  snippet: null,
  receivedAt,
  category: null,
  listUnsubscribeMailto: null,
  listUnsubscribeUrl: null,
  labels: ["INBOX"],
  gmailQuoteManualDueAt: null,
  gmailCustomerReplyVerifiedAt: null,
  repliedAt: null,
  ...over,
});
/** What the model names as the visitor's address. */
const named = { address: "" };
/** A model that says yes to every mail asking about a gate, and "form" to one with a name in it. */
const gates = vi.fn(async (params: { messages: Array<{ content: string }> }) => {
  const text = params.messages[1]?.content ?? "";
  const answer = {
    form: /^(?:.*untrusted.*>)?(?:Name|Who)\b/m.test(text),
    sender: "customer",
    request: text.includes("gate"),
    sentence: "What would a new gate be?",
    address: named.address,
  };
  return { choices: [{ message: { content: JSON.stringify(answer) } }] };
});
const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const load = () => todayCustomerReplies("user", today);
async function afterReading() {
  const first = await load();
  await settle();
  return { first, second: await load() };
}
const open = () => {
  vi.stubEnv(QUOTE_REQUEST_MODEL_READ_FLAG, "true");
  vi.stubEnv(QUOTE_REQUEST_FORMS_FLAG, "true");
};

beforeEach(() => {
  resetQuoteBodyScans();
  resetPersonalMailScans();
  resetQuoteRequestModelReads(gates as never);
  gates.mockClear();
  mocks.rows = [row("a")];
  named.address = "";
  mocks.queries = [];
  mocks.replyTo = null;
  mocks.sent = [];
  mocks.linkedInboxes.mockResolvedValue([]);
  mocks.sentMessages.mockResolvedValue([]);
  mocks.updateMany.mockReset().mockResolvedValue({ count: 1 });
  mocks.gmailGet.mockReset().mockImplementation(async () => ({
    data: {
      payload: { headers: mocks.replyTo ? [{ name: "Reply-To", value: mocks.replyTo }] : [] },
    },
  }));
  mocks.threadGet.mockReset().mockImplementation(async () => ({
    data: {
      messages: [
        ...mocks.rows.map(({ id }) => ({
          id: `gmail-${id}`,
          labelIds: ["INBOX"],
          internalDate: String(+receivedAt),
          payload: {
            headers: [
              { name: "Message-ID", value: `<${id}@example.com>` },
              ...(mocks.replyTo ? [{ name: "Reply-To", value: mocks.replyTo }] : []),
            ],
          },
        })),
        ...mocks.sent,
      ],
    },
  }));
  vi.mocked(listSenderLabels).mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe("a website form's mail with QUOTE_REQUEST_FORMS_ENABLED closed", () => {
  it.each([
    ["unset", {}],
    ["on without the model read", { [QUOTE_REQUEST_FORMS_FLAG]: "true" }],
    ["unset beside the model read", { [QUOTE_REQUEST_MODEL_READ_FLAG]: "true" }],
  ])("is neither read nor listed: %s", async (_, env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value as string);
    const { first, second } = await afterReading();
    const nothing = { replies: [], nextCursor: null, gmailCheckIncomplete: false };
    expect(first).toEqual(nothing);
    expect(second).toEqual(nothing);
    expect(gates).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.queries)).not.toContain("htmlBody");
    expect(await websiteFormFor("user", mocks.rows[0] as never)).toBeNull();
    expect(await setCustomerReplyDone("user", "a", true)).toBe(false);
  });
});

describe("a website form's mail with QUOTE_REQUEST_FORMS_ENABLED", () => {
  beforeEach(open);

  it("is listed with the visitor's name and whole address, once the model has read it", async () => {
    const { first, second } = await afterReading();
    expect(first.stillReading).toBe(true);
    expect(first.undatedQuotes).toBeUndefined();
    expect(second.stillReading).toBeUndefined();
    expect(second.undatedQuotes).toEqual([
      expect.objectContaining({
        emailId: "a",
        reason: "What would a new gate be?",
        canMarkDone: true,
        websiteForm: { name: "Jo Bloggs", replyTo: "jo@example.com" },
      }),
    ]);
    expect(second.undatedQuotes?.[0]).not.toHaveProperty("doneScope");
    const system = gates.mock.calls[0]?.[0].messages[0]?.content ?? "";
    expect(system.endsWith(MODEL_READ_FORM_NOTE)).toBe(true);
    // One answer format, the form's own.
    expect(system.match(/Answer with JSON only/g)).toHaveLength(1);
    expect(MODEL_READ_SYSTEM).not.toContain("address");
  });

  it("goes to the address the model finds where no rule reads the layout", async () => {
    mocks.rows = [row("a", "Who sent this: Jo, on jo@example.com. What would a new gate be?")];
    named.address = "Jo@Example.com";
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm?.replyTo).toBe("jo@example.com");
  });

  it.each([
    ["not in the mail", "eve@example.net"],
    ["the form tool's", "help@forms.example.com"],
    ["a no-reply one", "no-reply@example.net"],
    ["part of a longer one", "o@example.com"],
    ["more than one", "jo@example.com, ann@example.com"],
  ])("never goes to an address the model names that is %s", async (_, address) => {
    const text =
      "Who: Jo\nWhat would a new gate be?\nWe mailed me@shop.example.com, help@forms.example.com, " +
      "no-reply@example.net, jo@example.com, ann@example.com";
    mocks.rows = [row("a", text)];
    named.address = address;
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm?.replyTo).toBeNull();
  });

  it("is listed without an address to reply to when it names none", async () => {
    mocks.rows = [row("a", "Name: Jo\nPhone: 555-0100\nMessage: What would a new gate be?")];
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm).toEqual({ name: "Jo", replyTo: null });
  });

  it("takes Reply-To from the mail itself when the text names none", async () => {
    mocks.rows = [row("a", "Name: Jo\nMessage: What would a new gate be?")];
    mocks.replyTo = "Jo <jo@example.com>";
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm?.replyTo).toBe("jo@example.com");
    expect((await websiteFormFor("user", mocks.rows[0] as never))?.replyTo).toBe("jo@example.com");
  });

  it("lists two visitors whose mails Gmail put in one thread, reading it once", async () => {
    mocks.rows = [row("a"), row("b", FORM_TEXT.replaceAll("Jo", "Ann").replace("jo@", "ann@"))];
    await afterReading();
    resetThreadChecks();
    mocks.threadGet.mockClear();
    const { undatedQuotes = [] } = await load();
    expect(undatedQuotes.map(({ websiteForm }) => websiteForm?.replyTo).sort()).toEqual([
      "ann@example.com",
      "jo@example.com",
    ]);
    expect(new Set(undatedQuotes.map(({ threadKey }) => threadKey)).size).toBe(2);
    expect(mocks.threadGet).toHaveBeenCalledTimes(1);
  });

  it("never lists an order notice, a form that asks nothing or the user's own enquiry", async () => {
    mocks.rows = [
      row("notice", "Order 12 is confirmed. The gate ships on Friday."),
      row("thanks", "Name: Jo\nEmail: jo@example.com\nMessage: Thank you, it looks great."),
      row("mine", FORM_TEXT.replace("jo@example.com", "me@shop.example.com")),
      // Words main's own rule reads as a quote request, in a machine's mail.
      row("quote", "Name: Jo\nEmail: jo@example.com\nMessage: Can you send me a quote for signs?"),
    ];
    const { second } = await afterReading();
    expect(second.undatedQuotes).toBeUndefined();
    // Its yes to the notice counts for nothing: it is no form's mail. The user's
    // own enquiry is not even asked about.
    expect(gates).toHaveBeenCalledTimes(3);
  });

  it("reads what a form marks with > as the visitor's, not as an earlier mail", async () => {
    mocks.rows = [row("a", "Order enquiry\n\n>> Two posts\n>> What would a new gate be?\n\nOpen")];
    await afterReading();
    const user = gates.mock.calls[0]?.[0].messages[1]?.content;
    expect(user).toContain("What would a new gate be?");
    expect(user).not.toContain("Quoted earlier messages");
  });

  it("still tells an earlier mail from what a person wrote above it", async () => {
    const text =
      "Name: Jo\nPhone: 1\nNo.\n\nOn Mon, Jun 1, 2026 at 9:00 AM Me wrote:\n> What would a new gate be?";
    mocks.rows = [row("a", text)];
    await afterReading();
    expect(gates.mock.calls[0]?.[0].messages[1]?.content).toContain("Quoted earlier messages");
  });

  it("lists a chat that the model does not call a form, from a sender nobody writes from", async () => {
    mocks.rows = [row("a", "2 unread chats.\nLion: What would a new gate be?")];
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm).toMatchObject({ replyTo: null });
  });

  it.each([
    "Wix <alarm@wix.example.com>",
    "Shop <web@shop.example.com>",
  ])("offers no reply to %s when the model does not call its mail a form", async (from) => {
    mocks.rows = [row("a", "New today. Lion: What would a new gate be?", { from })];
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm).toMatchObject({ replyTo: null });
    expect(await websiteFormFor("user", mocks.rows[0] as never)).not.toBeNull();
  });

  it("offers both addresses when a request the model calls no form names a second one", async () => {
    const body = "견적문의\n답변 받을 메일 : haneul@sky.example.org\nWhat would a new gate be?";
    mocks.rows = [row("a", body, { from: "문의접수 <desk@tool.example.net>" })];
    const { second } = await afterReading();
    const both = { replyTo: null, choices: ["desk@tool.example.net", "haneul@sky.example.org"] };
    expect(second.undatedQuotes?.[0]?.websiteForm).toEqual(both);
    expect(await websiteFormFor("user", mocks.rows[0] as never)).toEqual(both);
  });

  it("offers no reply to a machine's address before the model has read its mail", async () => {
    const mail = row("a", "Can you send me a quote?", {
      from: "Site <wordpress@host.example.com>",
    });
    mocks.rows = [mail];
    expect(await websiteFormFor("user", mail as never)).toMatchObject({ replyTo: null });
  });

  it("lists nothing when the visitor the model names is the user", async () => {
    mocks.rows = [
      row("a", "We got this from you (me@shop.example.com): What would a new gate be?"),
    ];
    named.address = "me@shop.example.com";
    const { second } = await afterReading();
    expect(gates).toHaveBeenCalledTimes(1);
    expect(second.undatedQuotes).toBeUndefined();
  });

  it("tells the model that the user's own site sent it", async () => {
    mocks.rows = [row("a", FORM_TEXT, { from: "Shop <me@shop.example.com>" })];
    await afterReading();
    const user = gates.mock.calls[0]?.[0].messages[1]?.content;
    expect(user).toContain("Sent by the business's own website");
  });

  it("tells the model which address in the text is the user's own", async () => {
    mocks.rows = [row("a", "Ticket opened by me@shop.example.com.\nWhat would a new gate be?")];
    await afterReading();
    const user = gates.mock.calls[0]?.[0].messages[1]?.content;
    expect(user).toContain("Addresses of the business itself: me@shop.example.com\n");
  });

  it.each([
    "Jo <jo@example.com>",
    "Jo <info@smith.example.com>",
  ])("still lists a person's reply above a quoted mail of the user's own: %s", async (from) => {
    const quoted = "From: me@shop.example.com\nSent: 1 June\nTo: jo@example.com\nSubject: Gates";
    const body = `Hello again. What would a new gate be?\n\n${quoted}\n\nThanks for calling.`;
    mocks.rows = [row("a", body, { from })];
    const { second } = await afterReading();
    expect(gates).toHaveBeenCalledTimes(1);
    expect(second.undatedQuotes).toHaveLength(1);
    expect(second.undatedQuotes?.[0]?.websiteForm).toBeUndefined();
  });

  it("does not list the user's own enquiry sent back by a company's support desk", async () => {
    const text = "Email: me@shop.example.com\nText: Can you send me a quote for a gate?";
    mocks.rows = [row("a", text, { from: "Ropes <support@ropes.example.com>" })];
    const { second } = await afterReading();
    expect(gates).not.toHaveBeenCalled();
    expect(second.undatedQuotes).toBeUndefined();
  });

  it("asks as a form's about an unknown sender whose mail names somebody's address", async () => {
    const text = "New entry. Name Jo, address ann@example.org. What would a new gate be?";
    mocks.rows = [row("a", text, { from: "Wix <hello@wix.example.com>" })];
    named.address = "ann@example.org";
    await afterReading();
    const system = gates.mock.calls[0]?.[0].messages[0]?.content ?? "";
    expect(system.endsWith(MODEL_READ_FORM_NOTE)).toBe(true);
  });

  it("takes a form tool's summary off the list once the model has said no to it", async () => {
    const summary = "Week: 1 June\nQuote request: can you send me a quote?\nContact: 6 entries";
    mocks.rows = [row("a", summary, { from: "Forms <mailer@forms.example.com>" })];
    const { second } = await afterReading();
    expect(gates).toHaveBeenCalledTimes(1);
    expect(second.undatedQuotes).toBeUndefined();
  });

  it("is closed by a quote sent to the visitor, not by one sent to the form's address", async () => {
    await afterReading();
    const sent = (to: string) => ({
      id: "sent-1",
      threadId: "one-thread",
      labelIds: ["SENT"],
      internalDate: String(+receivedAt + 60_000),
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "To", value: to },
          { name: "In-Reply-To", value: "<a@example.com>" },
        ],
        parts: [
          { mimeType: "text/plain", body: { data: QUOTE_TEXT } },
          {
            filename: "Quote-1042.pdf",
            mimeType: "application/pdf",
            body: { attachmentId: "x", size: 5_000 },
          },
        ],
      },
    });
    for (const [to, open] of [
      ["noreply@other.example.com", 1],
      ["jo@example.com", 0],
    ] as const) {
      resetThreadChecks();
      mocks.sent = [sent(to)];
      mocks.gmailGet.mockResolvedValue({ data: sent(to) });
      expect((await load()).undatedQuotes?.length ?? 0).toBe(open);
    }
  });

  it("is closed by hand alone: another visitor's mail in the thread stays", async () => {
    mocks.rows = [row("a"), row("b")];
    await afterReading();
    expect(await setCustomerReplyDone("user", "a", true)).toBe(true);
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.updateMany.mock.calls[0]?.[0].where).toMatchObject({ id: { in: ["a"] } });
  });

  it("is read in an IMAP mailbox too, where only the text can name the address", async () => {
    mocks.linkedInboxes.mockResolvedValue([{ id: "imap", provider: "NAVER" }]);
    mocks.rows = [row("a", FORM_TEXT, { threadId: null, linkedInboxAccountId: "imap" })];
    const { second } = await afterReading();
    expect(second.undatedQuotes?.[0]?.websiteForm?.replyTo).toBe("jo@example.com");
    expect(mocks.gmailGet).not.toHaveBeenCalled();
  });

  it("says nothing of still reading when nothing is going to be read", async () => {
    mocks.rows = [];
    const { second } = await afterReading();
    expect(second.stillReading).toBeUndefined();
  });
});

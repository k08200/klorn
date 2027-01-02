import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real-Postgres proof that the search for quote requests (findUnreadForModel in
// mail/today-customer-replies.ts) looks at a mail once, not once after every start
// of the server: what it found out is stored (mail/quote-search-verdict.ts).
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../mail/quote-request-read-room.js", () => ({ moneyForRead: async () => true }));

import { prisma } from "../db.js";
import { PRICE_REQUEST_WORDS_FLAG } from "../mail/price-request-read.js";
import { resetQuoteBodyScans } from "../mail/quote-body-scan.js";
import {
  MODEL_READ_EVENT,
  resetQuoteRequestModelReads,
} from "../mail/quote-request-model-queue.js";
import { QUOTE_REQUEST_MODEL_READ_FLAG } from "../mail/quote-request-model-read.js";
import { resetPersonalMailScans } from "../mail/quote-request-unread.js";
import { resetThreadChecks, todayCustomerReplies } from "../mail/today-customer-replies.js";

const describePg = url ? describe : describe.skip;
const created: string[] = [];
const sayNo = vi.fn(async () => ({
  choices: [{ message: { content: '{"sender": "other", "request": false, "sentence": ""}' } }],
}));

/** As after a start of the server: nothing is in memory. */
function restart() {
  resetQuoteBodyScans();
  resetPersonalMailScans();
  resetThreadChecks();
  resetQuoteRequestModelReads(sayNo as never);
}

async function newMailbox() {
  const user = await prisma.user.create({ data: { email: `search-${randomUUID()}@example.test` } });
  created.push(user.id);
  // IMAP: no Gmail thread is looked up.
  const inbox = await prisma.linkedInboxAccount.create({
    data: { userId: user.id, provider: "NAVER", email: `box-${user.id}@example.test` },
  });
  const mail = async (subject: string, body: string, labels: string[] = ["INBOX"]) =>
    (
      await prisma.emailMessage.create({
        data: {
          userId: user.id,
          linkedInboxAccountId: inbox.id,
          gmailId: `m-${randomUUID()}`,
          from: `Pat <pat-${randomUUID().slice(0, 8)}@customer.test>`,
          to: "me@example.test",
          subject,
          body,
          receivedAt: new Date(Date.now() - 3_600_000),
          labels,
        },
      })
    ).id;
  return { userId: user.id, mail };
}

const answers = (userId: string) =>
  prisma.analyticsEvent.count({ where: { userId, event: MODEL_READ_EVENT } });
const verdicts = async (userId: string) =>
  Object.fromEntries(
    (await prisma.quoteSearchVerdict.findMany({ where: { userId } })).map((row) => [
      row.emailId,
      row.request,
    ]),
  );

/** One load of Today and the search after it; the ids whose sender the search read. */
async function load(userId: string) {
  const read = vi.spyOn(prisma.emailMessage, "findMany");
  try {
    const page = await todayCustomerReplies(userId);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const looked = read.mock.calls.flatMap(([args]) => {
      const { select, where } = args as {
        select: Record<string, unknown>;
        where: { id?: { in?: string[] } };
      };
      const bySender = "listUnsubscribeUrl" in select && !("gmailId" in select);
      return bySender ? (where.id?.in ?? []) : [];
    });
    return { listed: (page.undatedQuotes ?? []).map(({ emailId }) => emailId), looked };
  } finally {
    read.mockRestore();
  }
}

beforeEach(() => {
  vi.stubEnv(QUOTE_REQUEST_MODEL_READ_FLAG, "true");
  vi.stubEnv(PRICE_REQUEST_WORDS_FLAG, "true");
  sayNo.mockClear();
  restart();
});
afterEach(() => {
  resetQuoteRequestModelReads();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describePg("the search for quote requests after a start of the server", () => {
  it("looks at no mail twice, asks nothing twice and still lists what it found", async () => {
    const { userId, mail } = await newMailbox();
    const other = await newMailbox();
    const promo = await mail("News", "Hello there.", ["INBOX", "CATEGORY_PROMOTIONS"]);
    const price = await mail("Chairs", "What would it cost to print 50 mugs with our logo?");
    const plain = await mail("Fence", "The fence blew over last night.");
    const theirs = await other.mail("News", "Hello.", ["INBOX", "CATEGORY_PROMOTIONS"]);

    const first = await load(userId);
    expect(first.looked.sort()).toEqual([promo, price, plain].sort());
    await vi.waitFor(async () => expect(await answers(userId)).toBe(1));
    expect(await verdicts(userId)).toEqual({ [promo]: false, [price]: true });
    expect(sayNo).toHaveBeenCalledTimes(1);

    restart();
    expect((await load(userId)).looked).toEqual([]);
    expect(sayNo).toHaveBeenCalledTimes(1);
    expect((await load(userId)).listed).toEqual([price]);

    // Another user's mail was never looked at, and is now.
    expect((await load(other.userId)).looked).toEqual([theirs]);
  });

  it("looks again at a mail written since, at a new one, and at all when a label changes", async () => {
    const { userId, mail } = await newMailbox();
    const promo = await mail("News", "Hello there.", ["INBOX", "CATEGORY_PROMOTIONS"]);
    const second = await mail("More", "Hello again.", ["INBOX", "CATEGORY_PROMOTIONS"]);
    await load(userId);
    expect(await verdicts(userId)).toEqual({ [promo]: false, [second]: false });

    await prisma.emailMessage.update({ where: { id: promo }, data: { labels: ["INBOX"] } });
    const fresh = await mail("Hi", "Lunch?", ["INBOX", "CATEGORY_PROMOTIONS"]);
    restart();
    expect((await load(userId)).looked.sort()).toEqual([promo, fresh].sort());
    await vi.waitFor(async () => expect(await answers(userId)).toBe(1));

    await prisma.senderLabel.create({
      data: { userId, scope: "domain", value: "elsewhere.test", category: "billing" },
    });
    restart();
    expect((await load(userId)).looked.sort()).toEqual([second, fresh].sort());
  });

  it("goes with the mail", async () => {
    const { userId, mail } = await newMailbox();
    const promo = await mail("News", "Hello there.", ["INBOX", "CATEGORY_PROMOTIONS"]);
    await load(userId);
    expect(await verdicts(userId)).toEqual({ [promo]: false });
    await prisma.emailMessage.delete({ where: { id: promo } });
    expect(await verdicts(userId)).toEqual({});
  });
});

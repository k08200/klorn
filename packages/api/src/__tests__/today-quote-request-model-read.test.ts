import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { escapeLikePattern } from "../db-like.js";
import { resetQuoteBodyScans } from "../mail/quote-body-scan.js";
import {
  MAX_READS_PER_DAY,
  READS_KEPT_FOR_NEW,
  resetQuoteRequestModelReads,
} from "../mail/quote-request-model-queue.js";
import { QUOTE_REQUEST_MODEL_READ_FLAG } from "../mail/quote-request-model-read.js";
import { resetPersonalMailScans } from "../mail/quote-request-unread.js";
import { listSenderLabels } from "../mail/sender-labels.js";
import * as main from "./fixtures/quote-request/main-567a464.js";

/**
 * Today's "Customers to reply" with QUOTE_REQUEST_MODEL_READ_ENABLED. The page
 * query and its body scan carry main's terms (567a464) whether it is open or
 * not; open to a user, the model's finds come in a query of their own.
 */

type Args = {
  where: {
    AND?: Array<Record<string, unknown>>;
    id?: { in?: string[]; notIn?: string[] };
    OR?: unknown;
  };
  select?: object;
  take?: number;
  cursor?: object;
};
const mocks = vi.hoisted(() => ({
  findRows: vi.fn(),
  scanBodies: vi.fn(),
  scanPeople: vi.fn(),
  gmailThread: vi.fn(),
  resolveMailClient: vi.fn(),
  linkedInboxes: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  facts: vi.fn(),
}));

vi.mock("../mail/quote-request-read-room.js", () => ({ moneyForRead: async () => true }));
vi.mock("../pim/coattendance/coattendance-store.js", () => ({
  loadOwnAddresses: vi.fn(async () => new Set(["me@example.com"])),
}));
vi.mock("../privacy/account-write-check.js", () => ({
  accountAllowsWork: vi.fn(async () => true),
  writeUnlessWiped: vi.fn(async () => true),
}));
vi.mock("../db.js", async () => {
  const { servesMailTexts } = await import("./helpers/mail-texts.js");
  return {
    prisma: {
      userToken: { findFirst: vi.fn(async () => ({ id: "primary-token" })) },
      linkedInboxAccount: { findMany: mocks.linkedInboxes },
      sentMessage: { findMany: vi.fn(async () => []) },
      analyticsEvent: {
        findMany: vi.fn(async () => []),
        create: vi.fn(async () => ({})),
        deleteMany: vi.fn(async () => ({ count: 0 })),
      },
      attentionFacts: { findMany: mocks.facts },
      emailMessage: {
        findMany: servesMailTexts(async (args: Args) =>
          // The body scan (quote-body-scan.ts) asks for ids alone, unordered.
          Object.keys(args.select ?? {}).join() === "id" && !("orderBy" in args)
            ? mocks.scanBodies(args)
            : // The search for unread mail (quote-request-unread.ts).
              Object.keys(args.select ?? {}).join() === "id,from,receivedAt,updatedAt"
              ? mocks.scanPeople(args)
              : mocks.findRows(args),
        ),
        findFirst: mocks.findFirst,
        updateMany: mocks.updateMany,
      },
    },
  };
});
vi.mock("../user-timezone.js", () => ({
  getUserTimeZone: vi.fn(async () => "America/Los_Angeles"),
}));
vi.mock("../mail/sender-labels.js", () => ({ listSenderLabels: vi.fn() }));
vi.mock("../mail/gmail.js", () => ({ resolveMailClient: mocks.resolveMailClient }));
vi.mock("../mail/sent-errors.js", () => ({ reportSentError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("googleapis", () => ({
  google: { gmail: () => ({ users: { threads: { get: mocks.gmailThread } } }) },
}));

import {
  MAX_MODEL_FINDS,
  resetThreadChecks,
  setCustomerReplyDone,
  todayCustomerReplies,
} from "../mail/today-customer-replies.js";

// A thread's last check is remembered; each test starts with none.
beforeEach(resetThreadChecks);

const receivedAt = new Date("2026-12-07T17:00:00Z");
const today = new Date("2026-12-07T22:00:00Z");
const row = (id: string, body: string, subject = "Aprons") => ({
  id,
  gmailId: `gmail-${id}`,
  threadId: `thread-${id}`,
  linkedInboxAccountId: null,
  from: "New Customer <new@example.com>",
  subject,
  body,
  snippet: null,
  receivedAt,
  category: null,
  listUnsubscribeMailto: null,
  listUnsubscribeUrl: null,
  labels: ["INBOX"],
  gmailQuoteManualDueAt: null,
});
type Row = ReturnType<typeof row>;
const MAIN_READS = row("main", "Could you send a quote for new signs?", "Signs");
const NO_RULE_READS = row("model", "The fence blew over. What would sensible look like to you?");

const contains = (field: string, term: string) => ({
  [field]: { contains: escapeLikePattern(term), mode: "insensitive" },
});
const MAIN_BODY_MATCH = { OR: main.QUOTE_BODY_SEARCH_TERMS.map((term) => contains("body", term)) };
const MAIN_SHORT_MATCHES = ["snippet", "subject"].map((field) => ({
  OR: main.QUOTE_SHORT_SEARCH_TERMS.map((term) => contains(field, term)),
}));

/** The page query: 25 rows and one to see whether there are more. */
const isPage = ({ take }: Args) => take === 26;
const pageCalls = () => mocks.findRows.mock.calls.map(([args]) => args as Args).filter(isPage);
/** The shortlist branch of the page query: [body ids or match, snippet, subject]. */
function pageShortlist() {
  const branch = (pageCalls().at(-1)?.where.AND?.at(-1)?.OR as Array<Record<string, unknown>>).at(
    -1,
  );
  expect(branch?.NOT).toEqual({ labels: { has: "CATEGORY_PROMOTIONS" } });
  return branch?.OR as object[];
}
const scans = () => mocks.scanBodies.mock.calls.map(([args]) => args.where.AND.at(-1));
const loadToday = (userId: string, cursor?: string, options?: object) =>
  todayCustomerReplies(userId, today, cursor, options);
const listed = async (userId: string, cursor?: string) =>
  ((await loadToday(userId, cursor)).undatedQuotes ?? []).map(({ emailId }) => emailId);
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** `page`: what the page query names; `all`: every open mail in the window. */
function mailbox(page: Row[], all: Row[]) {
  mocks.findRows.mockImplementation(async (args: Args) => {
    if (isPage(args)) return page.slice(0, 26);
    const ids = args.where.id?.in;
    // By id: the model's finds and the search for unread mail, newest first.
    // The lookup of scheduled quotes finds none.
    return all.filter(({ id }) => ids?.includes(id)).slice(0, args.take);
  });
  mocks.scanPeople.mockResolvedValue(all);
}

beforeEach(() => {
  vi.resetAllMocks();
  resetQuoteBodyScans();
  resetPersonalMailScans();
  resetQuoteRequestModelReads();
  mocks.linkedInboxes.mockResolvedValue([]);
  vi.mocked(listSenderLabels).mockResolvedValue([]);
  mocks.resolveMailClient.mockResolvedValue({});
  mocks.gmailThread.mockImplementation(async ({ id }: { id: string }) => ({
    data: {
      messages: [
        {
          id: id.replace("thread-", "gmail-"),
          labelIds: ["INBOX"],
          internalDate: String(+receivedAt),
          payload: { headers: [{ name: "Message-ID", value: `<${id}@example.com>` }] },
        },
      ],
    },
  }));
  mocks.scanBodies.mockResolvedValue([{ id: "scanned" }]);
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mailbox([MAIN_READS], [MAIN_READS, NO_RULE_READS]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetQuoteRequestModelReads();
});

const FLAG = QUOTE_REQUEST_MODEL_READ_FLAG;
/** A model that says yes to the fence mail and no to everything else. */
const fenceOnly = () =>
  vi.fn(async (params: { messages: Array<{ content: unknown }> }) => {
    const asks = String(params.messages[1]?.content).includes("sensible");
    const answer = asks
      ? { sender: "customer", request: true, sentence: "What would sensible look like to you?" }
      : { sender: "other", request: false, sentence: "" };
    return { choices: [{ message: { content: JSON.stringify(answer) } }] };
  });

/** Loads Today, lets the model read what it was handed, and loads it again. */
async function afterReading(userId: string) {
  await listed(userId);
  await settle();
  return listed(userId);
}

describe("Customers to reply with QUOTE_REQUEST_MODEL_READ_ENABLED unset", () => {
  it("queries with main's terms, lists what main lists and never asks the model", async () => {
    const complete = fenceOnly();
    resetQuoteRequestModelReads(complete as never);
    expect(await afterReading("user")).toEqual(["main"]);
    expect(complete).not.toHaveBeenCalled();
    expect(mocks.scanPeople).not.toHaveBeenCalled();
    for (const scan of scans()) expect(scan).toEqual(MAIN_BODY_MATCH);
    expect(pageShortlist()).toEqual([{ id: { in: ["scanned"] } }, ...MAIN_SHORT_MATCHES]);
    // The page query and nothing else, but for the lookup of scheduled quotes.
    expect(mocks.findRows.mock.calls.filter(([args]) => !isPage(args) && args.where.AND)).toEqual(
      [],
    );
  });

  it("matches bodies with main's terms when the scan gives none", async () => {
    mocks.scanBodies.mockResolvedValue(Array.from({ length: 2_001 }, (_, i) => ({ id: `m${i}` })));
    await listed("user");
    expect(pageShortlist()).toEqual([MAIN_BODY_MATCH, ...MAIN_SHORT_MATCHES]);
  });
});

describe("Customers to reply with PRICE_REQUEST_WORDS_ENABLED and stored facts", () => {
  const WORDS_READ = row("words", "How much would two window decals be?", "Decals");
  const nothingAsked = {
    sourceId: "words",
    factsVersion: 1,
    factsSource: "llm",
    facts: {
      asks: [],
      addressedTo: "me_direct",
      threadTurn: "none",
      event: null,
      transaction: null,
      risk: [],
      kind: "personal",
      ambiguous: false,
    },
    certainFields: [],
    signals: null,
    relationship: null,
    escalate: false,
  };
  beforeEach(() => {
    vi.stubEnv("PRICE_REQUEST_WORDS_ENABLED", "true");
    mocks.facts.mockResolvedValue([]);
    mailbox([MAIN_READS, WORDS_READ], [MAIN_READS, WORDS_READ]);
  });

  it("lists what the words find, but not where the facts say nothing is asked", async () => {
    expect((await listed("user")).sort()).toEqual(["main", "words"]);
    mocks.facts.mockResolvedValue([nothingAsked]);
    expect(await listed("user")).toEqual(["main"]);
    // One query for the page, not one for each mail.
    expect(mocks.facts).toHaveBeenCalledTimes(2);
  });

  it("neither remembers such a mail nor sends it to the model", async () => {
    vi.stubEnv(FLAG, "true");
    const complete = fenceOnly();
    resetQuoteRequestModelReads(complete as never);
    mocks.facts.mockResolvedValue([nothingAsked]);
    expect(await afterReading("user")).toEqual(["main"]);
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("Customers to reply with QUOTE_REQUEST_MODEL_READ_ENABLED", () => {
  const open = (complete: unknown = fenceOnly()) => {
    vi.stubEnv(FLAG, "true");
    resetQuoteRequestModelReads(complete as never);
    return complete as ReturnType<typeof fenceOnly>;
  };

  it("sends the very page query it sends with the flag closed", async () => {
    await listed("user");
    const [closed] = pageCalls();
    open();
    await afterReading("user");
    for (const call of pageCalls()) expect(call).toEqual(closed);
    // Unread mail is searched apart, in the background, with no word in the query.
    expect(mocks.scanPeople).toHaveBeenCalled();
    expect(JSON.stringify(mocks.scanPeople.mock.calls)).not.toContain("contains");
    for (const scan of scans()) expect(scan).toEqual(MAIN_BODY_MATCH);
  });

  it("never waits for the model, lists its yes from the next load, and asks once", async () => {
    const complete = open();
    expect(await listed("user")).toEqual(["main"]);
    await settle();
    expect((await listed("user")).sort()).toEqual(["main", "model"]);
    await settle();
    await listed("user");
    // MAIN_READS was never sent: classifyCustomerRequest reads it.
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("never pushes a request main reads off the first page", async () => {
    const page = Array.from({ length: 30 }, (_, i) =>
      row(`main-${i}`, "Could you send a quote for new signs?", "Signs"),
    );
    const finds = Array.from({ length: 15 }, (_, i) =>
      row(`model-${i}`, "The fence blew over. What would sensible look like to you?"),
    );
    mailbox(page, [...finds, ...page]);
    const before = await loadToday("user");
    open();
    await loadToday("user");
    await vi.waitFor(async () => {
      await settle();
      expect(await listed("user")).toHaveLength(25 + MAX_MODEL_FINDS);
    });
    const after = await loadToday("user");
    const ids = (after.undatedQuotes ?? []).map(({ emailId }) => emailId);
    for (const { emailId } of before.undatedQuotes ?? []) expect(ids).toContain(emailId);
    expect(after.nextCursor).toBe(before.nextCursor);
  });

  it("adds the model's finds to the first page only", async () => {
    open();
    await afterReading("user");
    expect(await listed("user", "main")).toEqual(["main"]);
  });

  it("keeps main's request as the thread's request", async () => {
    const newer = { ...NO_RULE_READS, threadId: MAIN_READS.threadId };
    newer.receivedAt = new Date(+receivedAt + 60_000);
    mailbox([MAIN_READS], [newer, MAIN_READS]);
    open();
    expect(await afterReading("user")).toEqual(["main"]);
  });

  it("lists a mail main reads but its search does not name, at no call", async () => {
    const unnamed = row("unnamed", "I need a cost for 20 safety vests with our name.", "Vests");
    const complete = open();
    mailbox([MAIN_READS], [MAIN_READS, unnamed]);
    expect(main.classifyCustomerRequest(unnamed.body, receivedAt, "UTC", true)).not.toBeNull();
    expect((await afterReading("user")).sort()).toEqual(["main", "unnamed"]);
    expect(complete).not.toHaveBeenCalled();
  });

  it("does not send bulk or automated mail, the user's own or a known non-customer's", async () => {
    const ask = NO_RULE_READS.body;
    vi.mocked(listSenderLabels).mockResolvedValue([
      { scope: "sender", value: "seller@example.com", category: "vendor" },
    ] as never);
    mailbox(
      [],
      [
        { ...row("bulk", ask), listUnsubscribeUrl: "https://example.com/u" as never },
        { ...row("auto", ask), from: "Shop <noreply@example.com>" },
        { ...row("seller", ask), from: "Seller <seller@example.com>" },
        { ...row("self", ask), from: "Me <Me@example.com>" },
        { ...row("promo", ask), labels: ["INBOX", "CATEGORY_PROMOTIONS"] },
      ],
    );
    const complete = open();
    await afterReading("user");
    expect(complete).not.toHaveBeenCalled();
  });

  it("reads the newest mail first", async () => {
    const at = (id: string, minutes: number) => ({
      ...row(id, `Mail ${id}`),
      receivedAt: new Date(+receivedAt + minutes * 60_000),
    });
    const rows = [at("newest", 3), at("middle", 2), at("oldest", 1)];
    mailbox([], rows);
    mocks.scanPeople.mockResolvedValue(rows.toReversed());
    const complete = open();
    await afterReading("user");
    expect(
      complete.mock.calls.map(([{ messages }]) => /Mail \w+/.exec(`${messages[1]?.content}`)?.[0]),
    ).toEqual(["Mail newest", "Mail middle", "Mail oldest"]);
  });

  it("reads a new request within minutes in a mailbox with 2,000 old mails", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: today });
    try {
      const old = Array.from({ length: 2_000 }, (_, i) => ({
        ...row(`old-${i}`, `Mail ${i}`),
        receivedAt: new Date(+today - (48 * 60 + i) * 60_000),
      }));
      const complete = open();
      mailbox([], old);
      await listed("user");
      const forOld = MAX_READS_PER_DAY - READS_KEPT_FOR_NEW;
      await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(forOld));

      vi.setSystemTime(Date.now() + 120_000);
      const asked = { ...NO_RULE_READS, receivedAt: new Date() };
      mailbox([], [asked, ...old]);
      expect(await afterReading("user")).toEqual(["model"]);
      expect(complete).toHaveBeenCalledTimes(forOld + 1);

      // With only old mail left and its part used, a search asks for no mail at all.
      vi.setSystemTime(Date.now() + 120_000);
      const before = mocks.findRows.mock.calls.filter(([args]) => !isPage(args)).length;
      await listed("user");
      await settle();
      const later = mocks.findRows.mock.calls.filter(([args]) => !isPage(args)).slice(before);
      expect(later.filter(([args]) => args.where.id?.in?.some((id) => id !== "model"))).toEqual([]);
      expect(complete).toHaveBeenCalledTimes(forOld + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("scans only rows written since the last search", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      open();
      await afterReading("user");
      vi.setSystemTime(Date.now() + 120_000);
      await listed("user");
      await settle();
      const since = mocks.scanPeople.mock.calls.map(([{ where }]) => where.updatedAt?.gte);
      expect(since).toEqual([undefined, expect.any(Date)]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reaches a request behind any number of mails that cannot be asked about", async () => {
    const noreply = Array.from({ length: 450 }, (_, i) => ({
      ...row(`auto-${i}`, NO_RULE_READS.body),
      from: "Shop <noreply@example.com>",
    }));
    const complete = open();
    mailbox([], [...noreply, NO_RULE_READS]);
    expect(await afterReading("user")).toEqual(["model"]);
    expect(complete).toHaveBeenCalledTimes(1);
    // No automated sender's body was fetched.
    const bodies = mocks.findRows.mock.calls
      .map(([args]) => args as Args)
      .filter(({ select, take }) => select && "body" in select && take === undefined);
    expect(bodies.map(({ where }) => where.id?.in)).toEqual([["model"]]);
  });

  it("fetches a body once, and sends no search with nothing new", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const seen = row("seen", "Could you send a quote for new signs?", "Signs");
      open();
      mailbox([], [seen, NO_RULE_READS]);
      expect((await afterReading("user")).includes("model")).toBe(true);
      const byId = () =>
        mocks.findRows.mock.calls.filter(([args]) => args.where.id?.in?.includes("seen")).length;
      const before = byId();
      expect(before).toBeGreaterThan(0);
      vi.setSystemTime(Date.now() + 120_000);
      await listed("user");
      await settle();
      expect(byId()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts nothing from a read-only load", async () => {
    const complete = open();
    await loadToday("user", undefined, { persistVerified: false });
    await settle();
    expect(complete).not.toHaveBeenCalled();
  });

  it("lets the user mark an IMAP mail only the model read as done", async () => {
    mocks.linkedInboxes.mockResolvedValue([{ id: "imap-1", provider: "NAVER" }]);
    const imap = {
      ...NO_RULE_READS,
      threadId: null as never,
      linkedInboxAccountId: "imap-1" as never,
    };
    mailbox([], [imap]);
    mocks.findFirst.mockResolvedValue({ ...imap, gmailCustomerReplyVerifiedAt: null });
    expect(await setCustomerReplyDone("user", "model", true)).toBe(false);
    open();
    expect(await afterReading("user")).toEqual(["model"]);
    expect(await setCustomerReplyDone("user", "model", true)).toBe(true);
  });

  it("in cohort mode leaves every other user on main", async () => {
    vi.stubEnv(FLAG, "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "pilot");
    const complete = fenceOnly();
    resetQuoteRequestModelReads(complete as never);
    expect((await afterReading("pilot")).sort()).toEqual(["main", "model"]);
    const calls = complete.mock.calls.length;
    mocks.scanPeople.mockClear();
    expect(await afterReading("user")).toEqual(["main"]);
    expect(complete).toHaveBeenCalledTimes(calls);
    expect(mocks.scanPeople).not.toHaveBeenCalled();
    for (const scan of scans()) expect(scan).toEqual(MAIN_BODY_MATCH);
  });
});

describe("Chinese mail (CUSTOMER_REPLY_CHINESE_ENABLED)", () => {
  // `today` is Monday 7 December, 14:00 in Los Angeles.
  const ASK = "请报个价给我。";
  const zh = (body: string, category: string | null = null) => ({ ...row("zh", body), category });
  /** What Today shows for one mail, once the model has said yes to a mail that holds ASK. */
  const show = async (mail: object, chinese = "cohort") => {
    vi.stubEnv(FLAG, "true");
    vi.stubEnv("CUSTOMER_REPLY_CHINESE_ENABLED", chinese);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user");
    const complete = vi.fn(async (params: { messages: Array<{ content: unknown }> }) => {
      const request = String(params.messages[1]?.content).includes(ASK);
      const answer = { sender: "customer", request, sentence: request ? ASK : "" };
      return { choices: [{ message: { content: JSON.stringify(answer) } }] };
    });
    resetQuoteRequestModelReads(complete as never);
    mailbox("category" in mail && mail.category ? [mail as Row] : [], [mail as Row]);
    await listed("user");
    await settle();
    const { replies, undatedQuotes = [] } = await loadToday("user");
    return { replies, undatedQuotes, asked: complete.mock.calls.length };
  };

  it("gives a request the model found the hour it states", async () => {
    const { replies, undatedQuotes } = await show(
      zh(`两盒名片，双面覆膜。${ASK}今天下午五点前回我。`),
    );
    expect(replies).toMatchObject([
      { dueAt: "2026-12-08T01:00:00.000Z", overdue: false, reason: ASK },
    ]);
    expect(undatedQuotes).toEqual([]);
  });

  it("leaves it undated when the only date is for something else, or with the flag closed", async () => {
    const other = await show(zh(`${ASK}另外今天下午五点前告诉我您那天来几个人。`));
    expect(other.replies).toEqual([]);
    expect(other.undatedQuotes).toMatchObject([{ reason: ASK }]);
    const closed = await show(zh(`${ASK}今天下午五点前回我。`), "false");
    expect(closed.replies).toEqual([]);
    expect(closed.undatedQuotes).toHaveLength(1);
  });

  it("lists an answer wanted by a stated time from a known customer only", async () => {
    const body = "样布拍照发您了。请今天下班前回复要哪个颜色。";
    const known = await show(zh(body, "customer"));
    expect(known.replies).toMatchObject([{ dueTimeKnown: false }]);
    // Listed for its answer, and still put to the model: it may ask for a quote too.
    expect(known.asked).toBe(1);
    expect((await show(zh(body))).replies).toEqual([]);
    expect((await show(zh(body, "customer"), "false")).replies).toEqual([]);
  });
});

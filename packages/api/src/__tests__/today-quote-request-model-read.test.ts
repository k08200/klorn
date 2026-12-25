import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { escapeLikePattern } from "../db-like.js";
import { resetQuoteBodyScans } from "../mail/quote-body-scan.js";
import {
  QUOTE_REQUEST_MODEL_READ_FLAG,
  resetQuoteRequestModelReads,
} from "../mail/quote-request-model-read.js";
import { wideQuoteBodyMatch, wideQuoteMatches } from "../mail/quote-request-shortlist.js";
import { listSenderLabels } from "../mail/sender-labels.js";
import * as main from "./fixtures/quote-request/main-567a464.js";

/**
 * Today's "Customers to reply" with QUOTE_REQUEST_MODEL_READ_ENABLED: unset,
 * the page and body-scan queries carry main's terms (567a464) and nothing
 * else is listed; open to a user, the wider terms and the model read apply to
 * that user only.
 */

const mocks = vi.hoisted(() => ({
  findRows: vi.fn(),
  scanBodies: vi.fn(),
  gmailThread: vi.fn(),
  resolveMailClient: vi.fn(),
  linkedInboxes: vi.fn(),
}));

vi.mock("../db.js", () => ({
  prisma: {
    userToken: { findFirst: vi.fn(async () => ({ id: "primary-token" })) },
    linkedInboxAccount: { findMany: mocks.linkedInboxes },
    sentMessage: { findMany: vi.fn(async () => []) },
    emailMessage: {
      // The body scan (quote-body-scan.ts) asks for ids alone.
      findMany: async (args: { select?: object }) =>
        Object.keys(args.select ?? {}).join() === "id"
          ? mocks.scanBodies(args)
          : mocks.findRows(args),
      findFirst: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));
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

import { todayCustomerReplies } from "../mail/today-customer-replies.js";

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
const MAIN_READS = row("main", "Could you send a quote for new signs?", "Signs");
const WIDE_READS = row("wide", "Need 30 aprons with embroidered logo. How much and how fast?");
const NO_RULE_READS = row("model", "The fence blew over. What would sensible look like to you?");

const contains = (field: string, term: string) => ({
  [field]: { contains: escapeLikePattern(term), mode: "insensitive" },
});
const MAIN_BODY_MATCH = { OR: main.QUOTE_BODY_SEARCH_TERMS.map((term) => contains("body", term)) };
const MAIN_SHORT_MATCHES = ["snippet", "subject"].map((field) => ({
  OR: main.QUOTE_SHORT_SEARCH_TERMS.map((term) => contains(field, term)),
}));

/** The shortlist branch of the page query: [body ids or match, snippet, subject]. */
function pageShortlist() {
  const where = mocks.findRows.mock.calls.map(([args]) => args.where).findLast((w) => w.AND);
  const branch = where.AND.at(-1).OR.at(-1);
  expect(branch.NOT).toEqual({ labels: { has: "CATEGORY_PROMOTIONS" } });
  return branch.OR as object[];
}
const scanMatch = () => mocks.scanBodies.mock.calls.at(-1)?.[0].where.AND.at(-1);
const listed = async (userId: string) =>
  (await todayCustomerReplies(userId, today)).undatedQuotes.map(({ emailId }) => emailId);
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  vi.resetAllMocks();
  resetQuoteBodyScans();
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
  // The page query; the lookup of quotes scheduled outside it finds none.
  mocks.findRows.mockImplementation(async ({ where }: { where: { AND?: unknown } }) =>
    where.AND ? [MAIN_READS, WIDE_READS, NO_RULE_READS] : [],
  );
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
    return { choices: [{ message: { content: JSON.stringify({ request: asks, sentence: "" }) } }] };
  });

describe("Customers to reply with QUOTE_REQUEST_MODEL_READ_ENABLED unset", () => {
  it("queries with main's terms, lists what main lists and never asks the model", async () => {
    const complete = fenceOnly();
    resetQuoteRequestModelReads(complete as never);
    expect(await listed("user")).toEqual(["main"]);
    await settle();
    expect(await listed("user")).toEqual(["main"]);
    expect(complete).not.toHaveBeenCalled();
    expect(scanMatch()).toEqual(MAIN_BODY_MATCH);
    expect(pageShortlist()).toEqual([{ id: { in: ["scanned"] } }, ...MAIN_SHORT_MATCHES]);
  });

  it("matches bodies with main's terms when the scan gives none", async () => {
    mocks.scanBodies.mockResolvedValue(Array.from({ length: 2_001 }, (_, i) => ({ id: `m${i}` })));
    await listed("user");
    expect(pageShortlist()).toEqual([MAIN_BODY_MATCH, ...MAIN_SHORT_MATCHES]);
  });
});

describe("Customers to reply with QUOTE_REQUEST_MODEL_READ_ENABLED", () => {
  it("queries with the wider terms, never waits for the model, and lists its yes from the next load", async () => {
    vi.stubEnv(FLAG, "true");
    const complete = fenceOnly();
    resetQuoteRequestModelReads(complete as never);
    expect(await listed("user")).toEqual(["main"]);
    expect(scanMatch()).toEqual(wideQuoteBodyMatch);
    expect(pageShortlist()).toEqual([{ id: { in: ["scanned"] } }, ...wideQuoteMatches]);
    await settle();
    const after = await listed("user");
    expect(after).toEqual(expect.arrayContaining(["main", "model"]));
    expect(after).not.toContain("wide");
    // Only the two mails main does not read were sent, once each.
    await listed("user");
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("in cohort mode leaves every other user on main's query and reader", async () => {
    vi.stubEnv(FLAG, "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "pilot");
    const complete = fenceOnly();
    resetQuoteRequestModelReads(complete as never);
    await listed("pilot");
    expect(scanMatch()).toEqual(wideQuoteBodyMatch);
    await settle();
    expect(await listed("pilot")).toEqual(expect.arrayContaining(["main", "model"]));
    const calls = complete.mock.calls.length;
    expect(await listed("user")).toEqual(["main"]);
    await settle();
    expect(await listed("user")).toEqual(["main"]);
    expect(complete).toHaveBeenCalledTimes(calls);
    expect(scanMatch()).toEqual(MAIN_BODY_MATCH);
    expect(pageShortlist()).toEqual([{ id: { in: ["scanned"] } }, ...MAIN_SHORT_MATCHES]);
  });

  it("keeps the two scans apart when a user moves out of the flag", async () => {
    vi.stubEnv(FLAG, "true");
    mocks.scanBodies.mockResolvedValue([{ id: "wide-id" }]);
    await listed("user");
    vi.stubEnv(FLAG, "");
    mocks.scanBodies.mockResolvedValue([{ id: "main-id" }]);
    await listed("user");
    expect(pageShortlist()[0]).toEqual({ id: { in: ["main-id"] } });
    // A first scan of its own: not narrowed to rows written since the wide one.
    expect(mocks.scanBodies.mock.calls.at(-1)?.[0].where.updatedAt).toBeUndefined();
  });
});

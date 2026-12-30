import { beforeEach, describe, expect, it, vi } from "vitest";

/** A model's stored "no" wins over the words of price-request-words.ts. */

const mocks = vi.hoisted(() => ({ facts: vi.fn(), answers: vi.fn() }));
vi.mock("../db.js", () => ({
  db: {},
  prisma: {
    attentionFacts: { findMany: mocks.facts },
    analyticsEvent: { findMany: mocks.answers },
  },
}));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));

import { factsSayNoRequest, priceRequestsRefused } from "../mail/price-request-refused.js";
import {
  loadModelReads,
  MODEL_READ_EVENT,
  readCustomerRequestFor,
  rememberRequest,
  resetQuoteRequestModelReads,
} from "../mail/quote-request-model-queue.js";
import { modelReadModel } from "../mail/quote-request-model-read.js";

const NO_ASK = {
  asks: [],
  addressedTo: "me_direct",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "personal",
  ambiguous: false,
};
const ASK = {
  kind: "reply",
  object: "price",
  due: null,
  evidence: "How much would two window decals be",
};
const facts = (over: object = {}, row: object = {}) => ({
  sourceId: "m1",
  factsVersion: 1,
  factsSource: "llm",
  facts: { ...NO_ASK, ...over },
  certainFields: [],
  signals: null,
  relationship: null,
  escalate: false,
  ...row,
});
const mail = (id: string, gmailQuoteManualDueAt: Date | null = null) => ({
  id,
  gmailQuoteManualDueAt,
});
const read = (
  refused: ReadonlySet<string>,
  body = "How much would two window decals be?",
  userId?: string,
) =>
  readCustomerRequestFor(
    { id: "m1", from: "Pat <pat@example.com>", subject: "Hello", body, snippet: null },
    new Date("2026-12-14T15:00:00Z"),
    "America/New_York",
    true,
    userId,
    false,
    refused.has("m1"),
  );

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("PRICE_REQUEST_WORDS_ENABLED", "true");
  resetQuoteRequestModelReads();
  mocks.facts.mockReset().mockResolvedValue([]);
  mocks.answers.mockReset().mockResolvedValue([]);
});

describe("factsSayNoRequest", () => {
  it("is a no only without any ask, reply or doubt", () => {
    expect(factsSayNoRequest(facts())).toBe(true);
    expect(factsSayNoRequest(facts({ asks: [ASK] }))).toBe(false);
    expect(factsSayNoRequest(facts({ threadTurn: "mine_to_reply" }))).toBe(false);
    expect(factsSayNoRequest(facts({}, { escalate: true }))).toBe(false);
    expect(factsSayNoRequest(facts({}, { factsSource: "none" }))).toBe(false);
    expect(factsSayNoRequest(facts({}, { factsVersion: 0 }))).toBe(false);
  });
});

describe("priceRequestsRefused", () => {
  it("asks nothing while the flag is off", async () => {
    vi.stubEnv("PRICE_REQUEST_WORDS_ENABLED", "");
    expect(await priceRequestsRefused("u1", [mail("m1")])).toEqual(new Set());
    expect(mocks.facts).not.toHaveBeenCalled();
  });

  it("reads the facts of all mails in one query and keeps the words' find of the others", async () => {
    mocks.facts.mockResolvedValue([facts(), facts({ asks: [ASK] }, { sourceId: "m2" })]);
    const refused = await priceRequestsRefused("u1", [mail("m1"), mail("m2"), mail("m3")]);
    expect(refused).toEqual(new Set(["m1"]));
    expect(mocks.facts).toHaveBeenCalledTimes(1);
    expect(read(refused)).toBeNull();
    expect(read(new Set())).toMatchObject({ kind: "undated" });
  });

  it("leaves what classifyCustomerRequest reads", () => {
    expect(read(new Set(["m1"]), "Could you send me a quote for new signs?")).not.toBeNull();
  });

  it("does not look at a mail the user set a deadline for", async () => {
    expect(await priceRequestsRefused("u1", [mail("m1", new Date())])).toEqual(new Set());
    expect(mocks.facts).not.toHaveBeenCalled();
  });

  it("goes by the words when the facts cannot be read", async () => {
    mocks.facts.mockRejectedValue(new Error("down"));
    expect(await priceRequestsRefused("u1", [mail("m1")])).toEqual(new Set());
  });

  it("takes the quote read's no, but not an answer that could not be read", async () => {
    vi.stubEnv("QUOTE_REQUEST_MODEL_READ_ENABLED", "true");
    const answer = (emailId: string, more: object) => ({
      createdAt: new Date(),
      event: MODEL_READ_EVENT,
      meta: { emailId, v: `2:${modelReadModel()}`, ...more },
    });
    mocks.answers.mockResolvedValue([
      answer("m1", { request: false }),
      answer("m2", { request: false, unreadable: true }),
      answer("m3", { request: true, at: 0, length: 4 }),
    ]);
    const mails = ["m1", "m2", "m3", "m4"].map((id) => mail(id));
    expect(await priceRequestsRefused("u1", mails)).toEqual(new Set(["m1"]));
  });

  it("does not list a refused mail for having been remembered by its words", async () => {
    vi.stubEnv("QUOTE_REQUEST_MODEL_READ_ENABLED", "true");
    await loadModelReads("u1");
    rememberRequest("u1", "m1");
    expect(read(new Set(["m1"]), undefined, "u1")).toBeNull();
  });
});

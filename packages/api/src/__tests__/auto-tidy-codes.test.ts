/**
 * Auto-tidy for sign-in codes (mail/auto-tidy-codes.ts): an expired code goes,
 * anything that is not clearly one, or that says more, stays.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const many = () => vi.fn(async (_args?: unknown): Promise<unknown[]> => []);
  return {
    automationConfig: { findMany: many() },
    emailMessage: { findMany: many() },
    attentionFacts: { findMany: many() },
    attentionItem: { findMany: many() },
    emailRule: { findMany: many() },
    learnedRule: { findMany: many() },
    sentMessage: { findMany: many() },
    contactAutonomyGrant: { findMany: many() },
    emailAttachment: { findMany: many() },
    mailActionItem: { findMany: many() },
    mailActionBatch: { count: vi.fn(async () => 0) },
  };
});
const executeMailAction = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: db, db }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/mail-actions.js", () => ({ executeMailAction }));

import { sweepCodeMail, tidyCodes } from "../mail/auto-tidy-codes.js";
import { clearMailTexts } from "../mail/mail-text-cache.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const SINCE = new Date("2026-12-20T00:00:00Z");
const row = (id: string, subject: string, body = "") => ({
  id,
  gmailId: `g-${id}`,
  threadId: `t-${id}`,
  from: "Acme <no-reply@acme.example>",
  subject,
  snippet: null,
  body,
  updatedAt: NOW,
});
const facts = (sourceId: string, over: Record<string, unknown>) => ({
  sourceId,
  factsVersion: 1,
  factsSource: "llm",
  facts: {
    asks: [],
    addressedTo: "me_direct",
    threadTurn: "none",
    event: null,
    transaction: null,
    risk: [],
    kind: "notification",
    ambiguous: false,
    ...over,
  },
  certainFields: [],
  signals: null,
  relationship: null,
});
/** The judged lanes; no mail was moved up by hand. */
const judged = (rows: unknown[]) =>
  db.attentionItem.findMany.mockImplementation(async (args) =>
    (args as { where: { isManualOverride?: boolean } }).where.isManualOverride ? [] : rows,
  );
const trashed = () => executeMailAction.mock.calls.flatMap(([input]) => input.emailIds);

beforeEach(() => {
  clearMailTexts();
  vi.unstubAllEnvs();
  vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "");
  for (const model of Object.values(db)) {
    if ("findMany" in model) model.findMany.mockReset().mockResolvedValue([]);
  }
  executeMailAction.mockReset().mockResolvedValue({ status: "DONE" });
});

describe("code mail", () => {
  it("flag off: no query", async () => {
    await sweepCodeMail(NOW);
    expect(db.automationConfig.findMany).not.toHaveBeenCalled();
  });

  it("looks only at mail older than 10 minutes that is not starred or answered", async () => {
    await tidyCodes("u1", SINCE, NOW);
    expect(db.emailMessage.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        receivedAt: { lte: new Date("2026-12-24T11:50:00Z") },
        createdAt: { lte: new Date("2026-12-24T11:50:00Z") },
        isStarred: false,
        repliedAt: null,
      },
    });
  });

  it("moves mail whose code the matcher reads, in English and Korean", async () => {
    db.emailMessage.findMany.mockResolvedValue([
      row("a", "Your security code: 123456"),
      row("b", "로그인 인증번호", "인증번호는 654321입니다."),
    ]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(2);
    expect(executeMailAction.mock.calls[0]?.[0]).toMatchObject({
      action: "trash",
      source: "AUTOMATION",
      tidied: { reason: "code" },
    });
  });

  it("reads the text of a mail once while it is unchanged, and not of one already moved", async () => {
    const stays = row("stays", "Your verification code", "Open the app.");
    db.emailMessage.findMany.mockResolvedValue([row("moved", "Your code: 123456"), stays]);
    db.mailActionItem.findMany.mockResolvedValue([
      { providerMessageId: "g-moved", restoredMessageId: null },
    ]);
    const textReads = () =>
      db.emailMessage.findMany.mock.calls
        .map(([args]) => args as { where: { id?: { in: string[] } }; select: { body?: boolean } })
        .filter(({ select }) => select.body)
        .map(({ where }) => where.id?.in);
    for (let i = 0; i < 3; i += 1) expect(await tidyCodes("u1", SINCE, NOW)).toBe(0);
    expect(textReads()).toEqual([["stays"]]);

    db.emailMessage.findMany.mockResolvedValue([
      { ...stays, body: "Your code is 654321", updatedAt: new Date(NOW.getTime() + 1) },
    ]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(1);
    expect(trashed()).toEqual(["stays"]);
  });

  it.each([
    ["purchased codes", "Orders are ready: retrieve your codes", "Code 123456"],
    ["a discount code", "Your 20% promo code: 123456", ""],
    ["a verification subject with no code", "Your verification code", "Open the app."],
    ["two different numbers", "Your verification code: 123456", "Your code is 654321"],
  ])("keeps %s", async (_name, subject, body) => {
    db.emailMessage.findMany.mockResolvedValue([row("a", subject, body)]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(0);
    expect(trashed()).toEqual([]);
  });

  it("keeps a code mail that warns about the account or is another transaction", async () => {
    db.emailMessage.findMany.mockResolvedValue([
      row("risk", "Your security code: 123456"),
      row("receipt", "Your security code: 123457"),
      row("plain", "Your security code: 123458"),
    ]);
    db.attentionFacts.findMany.mockResolvedValue([
      facts("risk", { risk: ["account_change"] }),
      facts("receipt", { transaction: { kind: "receipt", actionRequired: false } }),
      facts("plain", { transaction: { kind: "code", actionRequired: false } }),
    ]);
    await tidyCodes("u1", SINCE, NOW);
    expect(trashed()).toEqual(["plain"]);
  });

  it.each([
    ["Push mail without facts", "attentionItem", { sourceId: "a", tier: "PUSH" }],
    ["Meeting mail", "attentionItem", { sourceId: "a", tier: "MEETING" }],
    ["mail with a file", "emailAttachment", { emailId: "a" }],
    ["mail from someone the user wrote to", "sentMessage", { to: "no-reply@acme.example" }],
    ["mail in a thread the user wrote in", "sentMessage", { to: "x@y.example", threadId: "t-a" }],
    [
      "mail from a pinned sender",
      "emailRule",
      { conditions: { from: ["no-reply@acme.example"] }, actionValue: "QUEUE" },
    ],
  ] as const)("keeps %s", async (_name, model, found) => {
    db.emailMessage.findMany.mockResolvedValue([row("a", "Your security code: 123456")]);
    if (model === "attentionItem") judged([found]);
    else db[model].findMany.mockResolvedValue([found]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(0);
  });

  it("moves Push mail only when its facts say it is a code and nothing else", async () => {
    const ids = ["code", "risky", "other", "none"];
    db.emailMessage.findMany.mockResolvedValue(
      ids.map((id) => row(id, "Your security code: 123456")),
    );
    judged(ids.map((sourceId) => ({ sourceId, tier: "PUSH" })));
    const code = { kind: "code", actionRequired: false };
    db.attentionFacts.findMany.mockResolvedValue([
      facts("code", { transaction: code }),
      facts("risky", { transaction: code, risk: ["account_change"] }),
      facts("none", {}),
    ]);
    await tidyCodes("u1", SINCE, NOW);
    expect(trashed()).toEqual(["code"]);
  });

  it("keeps Meeting mail even when its facts say it is a code", async () => {
    db.emailMessage.findMany.mockResolvedValue([row("a", "Your security code: 123456")]);
    judged([{ sourceId: "a", tier: "MEETING" }]);
    db.attentionFacts.findMany.mockResolvedValue([
      facts("a", { transaction: { kind: "code", actionRequired: false } }),
    ]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(0);
  });

  it("moves Queue mail without facts", async () => {
    db.emailMessage.findMany.mockResolvedValue([row("a", "Your security code: 123456")]);
    judged([{ sourceId: "a", tier: "QUEUE" }]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(1);
  });

  it("never moves a restored code mail again", async () => {
    db.emailMessage.findMany.mockResolvedValue([row("a", "Your security code: 123456")]);
    db.mailActionItem.findMany.mockResolvedValue([
      { providerMessageId: "g-a", restoredMessageId: null },
    ]);
    expect(await tidyCodes("u1", SINCE, NOW)).toBe(0);
  });
});

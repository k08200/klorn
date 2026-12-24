/**
 * persistGmailEmail — promotional / marketing mail is auto-marked read in Gmail
 * so it never sits unread. Promotional-ONLY by product decision: QUEUE/PUSH/
 * AUTO and non-promotional SILENT keep their unread state + alerts. The gate is
 * the SAME deterministic signal the judge's fast-path uses (isClearMarketing),
 * so the two can't drift. The Gmail/judge pipeline is mocked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../mail/activity-sync.js", () => ({
  ensureRecentMailSync: vi.fn(async () => {}),
}));

const findUnique = vi.hoisted(() => vi.fn(async () => null));
const create = vi.hoisted(() => vi.fn(async () => ({ id: "e1" })));
const update = vi.hoisted(() => vi.fn(async () => ({})));
const updateMany = vi.hoisted(() => vi.fn(async () => ({ count: 1 })));
const tidyConfig = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
const markAsRead = vi.hoisted(() => vi.fn(async () => ({ success: true })));
const judgeEmail = vi.hoisted(() => vi.fn());
const upsert = vi.hoisted(() => vi.fn(async () => {}));
const scheduleAgent = vi.hoisted(() => vi.fn());
const captureError = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: { findUnique, create, update, updateMany },
    automationConfig: { findUnique: tidyConfig },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/gmail.js", () => ({ markAsRead }));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail }));
vi.mock("../judge/judge-context.js", () => ({ buildJudgeContext: vi.fn(async () => ({})) }));
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForEmailJudgement: upsert }));
vi.mock("../agentcore/email-action-trigger.js", () => ({
  scheduleAgentForActionableEmail: scheduleAgent,
}));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../resolve-user-email.js", () => ({ resolveUserEmail: vi.fn(async () => "me@x.com") }));
vi.mock("../mail/email-priority.js", () => ({
  classifyPriority: vi.fn(() => "NORMAL"),
  classifyNeedsReplyFromSignals: vi.fn(() => ({ needsReply: false, reason: null, confidence: 0 })),
}));
vi.mock("../pim/commitment-ingestion.js", () => ({
  extractAndUpsertCommitmentsFromText: vi.fn(async () => {}),
}));
vi.mock("../mail/email-attachments.js", () => ({
  upsertEmailAttachments: vi.fn(async () => {}),
  analyzePendingEmailAttachments: vi.fn(async () => 0),
}));
vi.mock("../sentry.js", () => ({ captureError }));

import { persistGmailEmail } from "../judge/email-firewall.js";

function rawEmail(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    gmailId: "g-1",
    threadId: "t-1",
    from: "sender@x.com",
    to: "me@x.com",
    cc: null,
    subject: "Hello",
    snippet: "snippet",
    body: "body",
    htmlBody: null,
    labels: [] as string[],
    isRead: false,
    isStarred: false,
    receivedAt: new Date("2026-06-25T00:00:00Z"),
    attachments: [] as unknown[],
    ...overrides,
    // biome-ignore lint/suspicious/noExplicitAny: test fixture shape
  } as any;
}

beforeEach(() => {
  findUnique.mockReset();
  findUnique.mockResolvedValue(null);
  create.mockReset();
  create.mockResolvedValue({ id: "e1" });
  markAsRead.mockReset();
  markAsRead.mockResolvedValue({ success: true });
  judgeEmail.mockReset();
  judgeEmail.mockResolvedValue({
    tier: "SILENT",
    reason: "promo",
    features: {},
    source: "fast-path",
  });
  upsert.mockClear();
  scheduleAgent.mockClear();
  captureError.mockClear();
});

describe("persistGmailEmail — promotional auto mark-read", () => {
  it("marks a CATEGORY_PROMOTIONS email read in Gmail", async () => {
    await persistGmailEmail("u1", rawEmail({ labels: ["CATEGORY_PROMOTIONS"] }));
    await vi.waitFor(() => expect(markAsRead).toHaveBeenCalledTimes(1));
    expect(markAsRead).toHaveBeenCalledWith("u1", "g-1", null);
  });

  it("marks an explicit marketing-subject email read (unsubscribe marker)", async () => {
    await persistGmailEmail("u1", rawEmail({ subject: "Deals — unsubscribe anytime" }));
    await vi.waitFor(() => expect(markAsRead).toHaveBeenCalledTimes(1));
  });

  it("does NOT mark a normal (non-promotional) email read", async () => {
    judgeEmail.mockResolvedValue({ tier: "QUEUE", reason: "r", features: {}, source: "llm" });
    await persistGmailEmail("u1", rawEmail({ subject: "Re: contract", labels: ["INBOX"] }));
    // Let the fire-and-forget judge chain settle, then assert no mark-read.
    await vi.waitFor(() => expect(scheduleAgent).toHaveBeenCalled());
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("does NOT mark a PUSH-tier email read even when its subject looks promotional", async () => {
    // The auto mark-read is promotional-ONLY by product decision and gated on
    // the judge's tier: an email the judge escalates to PUSH must keep its
    // unread state + alert, even if its subject carries a marketing marker like
    // "unsubscribe". Marking it read in Gmail while ALSO firing a PUSH would
    // silently bury a notified email.
    judgeEmail.mockResolvedValue({ tier: "PUSH", reason: "r", features: {}, source: "llm" });
    await persistGmailEmail("u1", rawEmail({ subject: "Deals — unsubscribe anytime" }));
    await vi.waitFor(() => expect(scheduleAgent).toHaveBeenCalled());
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("does NOT mark a QUEUE-tier promotional-labeled email read", async () => {
    // Same gate from the other direction: even a CATEGORY_PROMOTIONS label does
    // not auto-read mail the judge tiered QUEUE — only SILENT promotional mail
    // is silenced.
    judgeEmail.mockResolvedValue({ tier: "QUEUE", reason: "r", features: {}, source: "llm" });
    await persistGmailEmail("u1", rawEmail({ labels: ["CATEGORY_PROMOTIONS"] }));
    await vi.waitFor(() => expect(scheduleAgent).toHaveBeenCalled());
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("logs but does NOT captureError when Gmail is not connected (benign skip, no Sentry spam)", async () => {
    // markAsRead returns { error } (not a throw) when Gmail is disconnected —
    // an expected/keyless state, so it must stay a console signal only.
    markAsRead.mockResolvedValue({ error: "Gmail not connected." });
    await persistGmailEmail("u1", rawEmail({ labels: ["CATEGORY_PROMOTIONS"] }));
    await vi.waitFor(() => expect(markAsRead).toHaveBeenCalledTimes(1));
    expect(captureError).not.toHaveBeenCalled();
  });

  it("never lets a mark-read failure surface (best-effort, logged via captureError)", async () => {
    markAsRead.mockRejectedValueOnce(new Error("Gmail down"));
    const result = await persistGmailEmail("u1", rawEmail({ labels: ["CATEGORY_PROMOTIONS"] }));
    expect(result).toEqual({ emailId: "e1", isNew: true });
    await vi.waitFor(() => expect(captureError).toHaveBeenCalled());
    expect(captureError.mock.calls[0][1]).toMatchObject({
      tags: { scope: "firewall.promo_auto_read" },
    });
  });

  it("does not re-mark an already-persisted email (existing → no judge, no mark-read)", async () => {
    findUnique.mockResolvedValue({ id: "e1" });
    await persistGmailEmail("u1", rawEmail({ labels: ["CATEGORY_PROMOTIONS"] }));
    expect(judgeEmail).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
  });
});

describe("the auto-read stamp auto-tidy needs", () => {
  const promo = (over: Partial<Record<string, unknown>> = {}) =>
    rawEmail({ labels: ["CATEGORY_PROMOTIONS"], ...over });

  beforeEach(() => {
    updateMany.mockClear();
    tidyConfig.mockReset().mockResolvedValue(null);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("stamps the mail Klorn itself marked read, while auto-tidy is open to the user", async () => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "true");
    await persistGmailEmail("u1", promo());
    await vi.waitFor(() => expect(updateMany).toHaveBeenCalledTimes(1));
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "e1", userId: "u1" },
      data: { autoReadAt: expect.any(Date) },
    });
  });

  it("marks nothing read for a user with auto-delete on: a read must be theirs", async () => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "true");
    tidyConfig.mockResolvedValue({ autoTidyPromotions: true });
    await persistGmailEmail("u1", promo());
    await vi.waitFor(() =>
      expect(tidyConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ autoTidyPromotions: true }),
        }),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(markAsRead).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["the flag is off", "", {}, { success: true }],
    ["the user is not in the cohort", "cohort", {}, { success: true }],
    ["the user had read it already", "true", { isRead: true }, { success: true }],
    ["the mark-read failed", "true", {}, { error: "Gmail not connected." }],
  ])("stamps nothing when %s", async (_name, flag, over, result) => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", flag);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    markAsRead.mockResolvedValue(result as { success: boolean });
    await persistGmailEmail("u1", promo(over));
    await vi.waitFor(() => expect(markAsRead).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect(updateMany).not.toHaveBeenCalled();
  });
});

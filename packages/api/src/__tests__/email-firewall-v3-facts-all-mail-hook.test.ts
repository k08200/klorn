/**
 * The V3_FACTS_ALL_MAIL hook in persistGmailEmail: off by default (the sampled
 * shadow keeps running as before), and when on it queues every new mail for
 * extraction after the v2 judge instead of the shadow. Never under policy v3,
 * never on a re-sync.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
const create = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => ({
  prisma: { emailMessage: { findUnique, create, update } },
  db: {},
}));
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForEmailJudgement: vi.fn() }));
vi.mock("../pim/commitment-ingestion.js", () => ({
  extractAndUpsertCommitmentsFromText: vi.fn(() => Promise.resolve()),
}));
vi.mock("../agentcore/email-action-trigger.js", () => ({
  scheduleAgentForActionableEmail: vi.fn(() => Promise.resolve()),
}));
vi.mock("../mail/email-attachments.js", () => ({
  analyzePendingEmailAttachments: vi.fn(() => Promise.resolve()),
  upsertEmailAttachments: vi.fn(() => Promise.resolve()),
}));
vi.mock("../mail/email-priority.js", () => ({
  classifyNeedsReplyFromSignals: vi.fn(() => ({ needsReply: false, reason: null, confidence: 0 })),
  classifyPriority: vi.fn(() => "NORMAL"),
}));
vi.mock("../mail/gmail.js", () => ({ markAsRead: vi.fn(() => Promise.resolve()) }));
vi.mock("../judge/judge-context.js", () => ({
  buildJudgeContext: vi.fn(() => Promise.resolve({})),
}));
vi.mock("../judge/judge-health.js", () => ({ recordJudgeSource: vi.fn() }));
vi.mock("../judge/keyword-policy.js", () => ({ isClearMarketing: vi.fn(() => false) }));
vi.mock("../llm/llm-credentials.js", () => ({
  getUserLlmCredentials: vi.fn(() => Promise.resolve(null)),
}));
const judgedTier = "QUEUE";
vi.mock("../judge/poc-judge.js", () => ({
  judgeEmail: vi.fn(() =>
    Promise.resolve({ tier: "QUEUE", reason: "", features: {}, source: "llm" }),
  ),
}));
vi.mock("../resolve-user-email.js", () => ({
  resolveUserEmail: vi.fn(() => Promise.resolve("me@example.com")),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
const shadowEnabled = vi.hoisted(() => vi.fn(() => false));
const runFactsShadow = vi.hoisted(() => vi.fn(() => Promise.resolve("stored")));
const policyEnabled = vi.hoisted(() => vi.fn(() => false));
const planV3Write = vi.hoisted(() =>
  vi.fn(async () => ({ tier: "QUEUE", reason: "", v3: {}, push: { kind: "none" } })),
);
vi.mock("../judge/v3/flags.js", () => ({
  isJudgeV3ShadowEnabled: shadowEnabled,
  isJudgeV3PolicyEnabled: policyEnabled,
}));
vi.mock("../judge/v3/live-judge.js", () => ({
  planV3Write,
  judgementUnderPlan: (judgement: object, plan: { tier: string; reason: string }) => ({
    ...judgement,
    tier: plan.tier,
    reason: plan.reason,
  }),
}));
vi.mock("../judge/v3/shadow.js", () => ({
  runFactsShadow,
  shadowMailFromRaw: (emailId: string) => ({ emailId }),
}));

const allMailEnabled = vi.hoisted(() => vi.fn(() => false));
const enqueueFactsForNewMail = vi.hoisted(() => vi.fn(() => "queued"));
vi.mock("../judge/v3/facts-all-mail-flag.js", () => ({
  isV3FactsAllMailEnabled: allMailEnabled,
}));
vi.mock("../judge/v3/facts-all-mail.js", () => ({ enqueueFactsForNewMail }));

import { persistGmailEmail } from "../judge/email-firewall.js";
import type { GmailRawEmail } from "../mail/gmail-fetch.js";

function rawEmail(overrides: Partial<GmailRawEmail> = {}): GmailRawEmail {
  return {
    gmailId: "klorn:jane@klorn.ai:e1",
    threadId: null,
    from: "Sam <sam@example.com>",
    to: "jane@klorn.ai",
    cc: "",
    subject: "hello",
    snippet: "hi there",
    body: "hi there",
    htmlBody: "",
    labels: ["INBOX", "UNREAD"],
    isRead: false,
    isStarred: false,
    receivedAt: new Date("2026-10-22T10:00:00Z"),
    attachments: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  policyEnabled.mockReturnValue(false);
  shadowEnabled.mockReturnValue(false);
  allMailEnabled.mockReturnValue(false);
  findUnique.mockResolvedValue(null);
  create.mockResolvedValue({ id: "e-new" });
  update.mockResolvedValue({ id: "e-existing" });
});

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("persistGmailEmail — V3_FACTS_ALL_MAIL hook", () => {
  it("is off by default: the shadow keeps its old behaviour", async () => {
    shadowEnabled.mockReturnValue(true);
    await persistGmailEmail("u1", rawEmail());
    await vi.waitFor(() => expect(runFactsShadow).toHaveBeenCalledTimes(1));
    await settle();
    expect(enqueueFactsForNewMail).not.toHaveBeenCalled();
  });

  it("queues every new mail after the v2 judge, in place of the sampled shadow", async () => {
    shadowEnabled.mockReturnValue(true);
    allMailEnabled.mockReturnValue(true);
    const raw = rawEmail();
    await persistGmailEmail("u1", raw);
    await vi.waitFor(() => expect(enqueueFactsForNewMail).toHaveBeenCalledTimes(1));
    expect(enqueueFactsForNewMail).toHaveBeenCalledWith("u1", "e-new", raw, judgedTier);
    await settle();
    expect(runFactsShadow).not.toHaveBeenCalled();
  });

  it("does not need JUDGE_V3_SHADOW", async () => {
    allMailEnabled.mockReturnValue(true);
    await persistGmailEmail("u1", rawEmail());
    await vi.waitFor(() => expect(enqueueFactsForNewMail).toHaveBeenCalledTimes(1));
  });

  it("is skipped for a user under policy v3 (live facts already stored)", async () => {
    allMailEnabled.mockReturnValue(true);
    policyEnabled.mockReturnValue(true);
    await persistGmailEmail("u1", rawEmail());
    await vi.waitFor(() => expect(planV3Write).toHaveBeenCalledTimes(1));
    await settle();
    expect(enqueueFactsForNewMail).not.toHaveBeenCalled();
  });

  it("never runs on a re-sync of an existing row", async () => {
    allMailEnabled.mockReturnValue(true);
    findUnique.mockResolvedValue({ id: "e-existing", body: "hi there", snippet: "hi there" });
    await persistGmailEmail("u1", rawEmail());
    await settle();
    expect(enqueueFactsForNewMail).not.toHaveBeenCalled();
  });

  it("a throwing enqueue never touches sync", async () => {
    allMailEnabled.mockReturnValue(true);
    enqueueFactsForNewMail.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    await expect(persistGmailEmail("u1", rawEmail())).resolves.toBeDefined();
    await vi.waitFor(() => expect(enqueueFactsForNewMail).toHaveBeenCalled());
  });
});

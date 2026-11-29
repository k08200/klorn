/**
 * persistGmailEmail stores the receiving server's DMARC verdict for the From
 * domain in EmailMessage.dmarcPass: Gmail's own verdict (gmailDmarcPass), or the
 * Klorn mailbox's `authentication.dmarc`. Every other producer leaves it null.
 * The auto-mode sweep reads it to refuse unattended replies to mail whose sender
 * is not authenticated (#678 residual, epic #1844).
 *
 * Prisma is mocked at the db.js boundary (repo convention), and every
 * fire-and-forget collaborator is stubbed, as in email-firewall-from-address.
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
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail: vi.fn(() => Promise.resolve("QUEUE")) }));
vi.mock("../resolve-user-email.js", () => ({
  resolveUserEmail: vi.fn(() => Promise.resolve("me@example.com")),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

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
  findUnique.mockResolvedValue(null);
  create.mockResolvedValue({ id: "e-new" });
  update.mockResolvedValue({ id: "e-existing" });
});

describe("persistGmailEmail — dmarcPass", () => {
  it("stores Gmail's own DMARC verdict on create", async () => {
    await persistGmailEmail("u1", rawEmail({ dmarcPass: true }));
    await persistGmailEmail("u1", rawEmail({ dmarcPass: false }));
    expect(create.mock.calls[0][0].data.dmarcPass).toBe(true);
    expect(create.mock.calls[1][0].data.dmarcPass).toBe(false);
  });

  it("derives it from the Klorn mailbox verdicts when there is no Gmail verdict", async () => {
    const auth = (dmarc: string) => ({ spf: "pass", dkim: "pass", dmarc });
    await persistGmailEmail("u1", rawEmail({ authentication: auth("pass") }));
    await persistGmailEmail("u1", rawEmail({ authentication: auth("fail") }));
    await persistGmailEmail("u1", rawEmail({ authentication: auth("unknown") }));
    expect(create.mock.calls[0][0].data.dmarcPass).toBe(true);
    expect(create.mock.calls[1][0].data.dmarcPass).toBe(false);
    expect("dmarcPass" in create.mock.calls[2][0].data).toBe(false);
  });

  it("prefers Gmail's verdict over any authentication field", async () => {
    const auth = (dmarc: string) => ({ spf: "pass", dkim: "pass", dmarc });
    await persistGmailEmail("u1", rawEmail({ dmarcPass: false, authentication: auth("pass") }));
    await persistGmailEmail("u1", rawEmail({ dmarcPass: true, authentication: auth("fail") }));
    expect(create.mock.calls[0][0].data.dmarcPass).toBe(false);
    expect(create.mock.calls[1][0].data.dmarcPass).toBe(true);
  });

  it("leaves the column out (null) when the producer has no verdict", async () => {
    await persistGmailEmail("u1", rawEmail());
    await persistGmailEmail("u1", rawEmail({ dmarcPass: null, authentication: null }));
    for (const call of create.mock.calls) {
      expect("dmarcPass" in call[0].data).toBe(false);
    }
  });

  it("never touches the column when an existing row is re-synced", async () => {
    findUnique.mockResolvedValue({ id: "e-existing", body: "hi there", snippet: "hi there" });
    await persistGmailEmail("u1", rawEmail({ dmarcPass: true }));
    expect(update).toHaveBeenCalledTimes(1);
    expect("dmarcPass" in update.mock.calls[0][0].data).toBe(false);
  });
});

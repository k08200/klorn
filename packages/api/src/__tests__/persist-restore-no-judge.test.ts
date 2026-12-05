/**
 * docs/design/mail-cleanup-actions.md (PR2, design §7): the undo of a clean-up
 * re-creates the row under its OLD id and runs no fresh judge, commitment
 * mining or attachment analysis (persistGmailEmail `restoreEmailId`). Without the
 * option nothing changes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../mail/activity-sync.js", () => ({ ensureRecentMailSync: vi.fn(async () => {}) }));

const m = vi.hoisted(() => ({
  findUnique: vi.fn(async () => null as unknown),
  create: vi.fn(async (args: { data: { id?: string } }) => ({ id: args.data.id ?? "new-id" })),
  judgeEmail: vi.fn(),
  mine: vi.fn(async () => {}),
  upsertAttachments: vi.fn(async () => {}),
  analyze: vi.fn(async () => 0),
}));

vi.mock("../db.js", () => {
  const prisma = { emailMessage: { findUnique: m.findUnique, create: m.create, update: vi.fn() } };
  return { prisma, db: prisma };
});
vi.mock("../mail/gmail.js", () => ({ markAsRead: vi.fn(async () => ({ success: true })) }));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail: m.judgeEmail }));
vi.mock("../judge/judge-context.js", () => ({ buildJudgeContext: vi.fn(async () => ({})) }));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForEmailJudgement: vi.fn(async () => {}),
}));
vi.mock("../agentcore/email-action-trigger.js", () => ({
  scheduleAgentForActionableEmail: vi.fn(),
}));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../resolve-user-email.js", () => ({ resolveUserEmail: vi.fn(async () => "me@x.com") }));
vi.mock("../mail/email-priority.js", () => ({
  classifyPriority: vi.fn(() => "NORMAL"),
  classifyNeedsReplyFromSignals: vi.fn(() => ({ needsReply: false, reason: null, confidence: 0 })),
}));
vi.mock("../pim/commitment-ingestion.js", () => ({ extractAndUpsertCommitmentsFromText: m.mine }));
vi.mock("../mail/email-attachments.js", () => ({
  upsertEmailAttachments: m.upsertAttachments,
  analyzePendingEmailAttachments: m.analyze,
}));
vi.mock("../judge/label-correction.js", () => ({
  reconcileLabelCorrection: vi.fn(async () => {}),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { persistGmailEmail } = await import("../judge/email-firewall.js");

const raw = {
  gmailId: "g-1",
  threadId: "t-1",
  from: "Kim <kim@example.com>",
  to: "me@x.com",
  cc: null,
  subject: "Contract",
  snippet: "snippet",
  body: "We will send the contract by Friday.",
  htmlBody: null,
  labels: ["INBOX"],
  isRead: true,
  isStarred: false,
  receivedAt: new Date("2026-11-20T00:00:00Z"),
  attachments: [{ filename: "a.pdf", mimeType: "application/pdf", size: 10 }],
  // biome-ignore lint/suspicious/noExplicitAny: test fixture shape
} as any;

beforeEach(() => {
  vi.clearAllMocks();
  m.findUnique.mockResolvedValue(null);
  m.judgeEmail.mockResolvedValue({ tier: "QUEUE", reason: "x" });
});

describe("persistGmailEmail restoreEmailId", () => {
  it("re-creates the row under its old id with no judge, mining or attachment analysis", async () => {
    const out = await persistGmailEmail("u1", raw, { restoreEmailId: "old-email-id" });
    expect(out).toEqual({ emailId: "old-email-id", isNew: true });
    expect(m.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ id: "old-email-id", userId: "u1" }),
      }),
    );
    expect(m.upsertAttachments).toHaveBeenCalled();
    expect(m.analyze).not.toHaveBeenCalled();
    expect(m.mine).not.toHaveBeenCalled();
    expect(m.judgeEmail).not.toHaveBeenCalled();
  });

  it("without the option, a new mail is created with a fresh id and judged as before", async () => {
    const out = await persistGmailEmail("u1", raw, {});
    expect(out.emailId).toBe("new-id");
    const createArgs = m.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect("id" in createArgs.data).toBe(false);
    expect(m.analyze).toHaveBeenCalled();
    await vi.waitFor(() => expect(m.judgeEmail).toHaveBeenCalled());
  });
});

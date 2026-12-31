/**
 * Sending mail from chat: propose_send_email is validated against the user's
 * OWN data, stored as a PENDING send_email PendingAction with exactly the
 * contract's toolArgs, and gated by CHAT_MAIL_SEND_ENABLED (OFF by default,
 * independent of CHAT_MAIL_ACTIONS_ENABLED).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emailFindFirst = vi.fn();
const messageCreate = vi.fn((a: unknown) => ({ op: "message.create", a }));
const pendingActionCreate = vi.fn((a: unknown) => ({ op: "pendingAction.create", a }));
const pendingActionFindMany = vi.fn();
const pendingActionUpdateMany = vi.fn((a: unknown) => ({ op: "pendingAction.updateMany", a }));
const transaction = vi.fn();
const bulkResolve = vi.fn(async () => {});
const upsertAttentionForPendingAction = vi.fn(async () => {});

vi.mock("../db.js", () => {
  const prisma = {
    // Google is connected.
    userToken: { findFirst: async () => ({ id: "google" }) },
    emailMessage: { findFirst: emailFindFirst },
    message: { create: messageCreate },
    pendingAction: {
      create: pendingActionCreate,
      findMany: pendingActionFindMany,
      updateMany: pendingActionUpdateMany,
    },
    $transaction: transaction,
  };
  return { prisma, db: prisma };
});
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForPendingAction: (...a: unknown[]) =>
    upsertAttentionForPendingAction(...(a as [])),
  bulkResolveAttentionForPendingActions: (...a: unknown[]) => bulkResolve(...(a as [])),
}));

const { chatMailSendOpenTo, persistSendProposals, validateSendProposal } = await import(
  "../agentcore/chat-mail-send.js"
);

beforeEach(() => {
  vi.clearAllMocks();
  emailFindFirst.mockResolvedValue(null);
  pendingActionFindMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CHAT_MAIL_SEND_ENABLED", () => {
  it("is OFF by default and takes the rollout cohort", () => {
    vi.stubEnv("CHAT_MAIL_SEND_ENABLED", "");
    expect(chatMailSendOpenTo("u1")).toBe(false);
    vi.stubEnv("CHAT_MAIL_SEND_ENABLED", "true");
    expect(chatMailSendOpenTo("u1")).toBe(true);
    vi.stubEnv("CHAT_MAIL_SEND_ENABLED", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u2");
    expect(chatMailSendOpenTo("u1")).toBe(false);
    expect(chatMailSendOpenTo("u2")).toBe(true);
  });

  it("does not follow CHAT_MAIL_ACTIONS_ENABLED", () => {
    vi.stubEnv("CHAT_MAIL_SEND_ENABLED", "");
    vi.stubEnv("CHAT_MAIL_ACTIONS_ENABLED", "true");
    vi.stubEnv("MAIL_CLEANUP_ENABLED", "true");
    expect(chatMailSendOpenTo("u1")).toBe(false);
  });
});

describe("validateSendProposal", () => {
  const base = { to: "kim@acme.com", subject: "Re: Contract", body: "Thanks — signed today." };

  it("builds the contract's send_email args", async () => {
    const v = await validateSendProposal("u1", base);
    expect(v).toMatchObject({
      ok: true,
      proposal: { toolName: "send_email", toolArgs: base },
    });
  });

  it("resolves in_reply_to_email_id to the user's own row id", async () => {
    emailFindFirst.mockResolvedValue({ id: "row-7" });
    const v = await validateSendProposal("u1", { ...base, in_reply_to_email_id: "gmail-abc" });
    expect(v.ok && v.proposal.toolArgs).toEqual({ ...base, in_reply_to_email_id: "row-7" });
    expect(v.ok && v.proposal.description).toContain("Reply to kim@acme.com");
    const where = (emailFindFirst.mock.calls[0][0] as { where: { userId: string } }).where;
    expect(where.userId).toBe("u1");
  });

  it("refuses a reply to mail that is not the user's", async () => {
    const v = await validateSendProposal("u1", { ...base, in_reply_to_email_id: "someone-elses" });
    expect(v.ok).toBe(false);
  });

  it("refuses header injection, bad addresses and empty bodies", async () => {
    for (const bad of [
      { ...base, subject: "Hi\r\nBcc: evil@x.com" },
      { ...base, subject: "" },
      { ...base, to: "Kim <kim@acme.com>" },
      { ...base, to: "not-an-address" },
      { ...base, to: "" },
      { ...base, body: "   " },
      { ...base, body: "x".repeat(20_001) },
      { ...base, to: Array.from({ length: 11 }, (_, i) => `a${i}@x.com`).join(",") },
    ]) {
      const v = await validateSendProposal("u1", bad);
      expect(v.ok, JSON.stringify(bad).slice(0, 120)).toBe(false);
    }
  });

  it("normalizes a recipient list", async () => {
    const v = await validateSendProposal("u1", { ...base, to: " a@x.com ; b@y.org ," });
    expect(v.ok && v.proposal.toolArgs.to).toBe("a@x.com, b@y.org");
  });
});

describe("persistSendProposals", () => {
  const proposal = {
    toolName: "send_email" as const,
    toolArgs: { to: "a@b.co", subject: "s", body: "b" },
    description: "Send email to a@b.co: s",
  };

  it("creates an anchor message + PENDING action per proposal, atomically", async () => {
    let n = 0;
    transaction.mockImplementation((ops: unknown[]) => {
      expect(ops).toHaveLength(2); // anchor + action in ONE transaction
      n++;
      return Promise.resolve([
        { id: `m-${n}` },
        { id: `pa-${n}`, userId: "u1", toolName: "send_email", status: "PENDING" },
      ]);
    });
    const ids = await persistSendProposals({
      userId: "u1",
      conversationId: "conv-1",
      proposals: [proposal, { ...proposal, toolArgs: { ...proposal.toolArgs, to: "c@d.co" } }],
    });

    expect(ids).toEqual(["pa-1", "pa-2"]);
    expect(transaction).toHaveBeenCalledTimes(2);
    const anchor = messageCreate.mock.calls[0][0] as {
      data: { id: string; role: string; metadata: Record<string, unknown> };
    };
    expect(anchor.data.role).toBe("SYSTEM");
    expect(anchor.data.metadata).toEqual({ source: "chat", chatProposalAnchor: true });
    const action = pendingActionCreate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(action.data).toMatchObject({
      conversationId: "conv-1",
      messageId: anchor.data.id,
      userId: "u1",
      toolName: "send_email",
      toolArgs: { to: "a@b.co", subject: "s", body: "b" },
    });
    expect(action.data).not.toHaveProperty("status"); // schema default: PENDING
    expect(upsertAttentionForPendingAction).toHaveBeenCalledTimes(2);
  });

  it("leaves out a proposal that fails to persist instead of throwing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    transaction.mockRejectedValueOnce(new Error("db down"));
    const ids = await persistSendProposals({
      userId: "u1",
      conversationId: "conv-1",
      proposals: [proposal],
    });
    expect(ids).toEqual([]);
  });

  it("keeps the action when only the Approvals mirror fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    transaction.mockResolvedValueOnce([{ id: "m-1" }, { id: "pa-1" }]);
    upsertAttentionForPendingAction.mockRejectedValueOnce(new Error("mirror down"));
    const ids = await persistSendProposals({
      userId: "u1",
      conversationId: "conv-1",
      proposals: [proposal],
    });
    expect(ids).toEqual(["pa-1"]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type TableMock = {
  findMany: ReturnType<typeof vi.fn>;
  deleteMany: ReturnType<typeof vi.fn>;
};

const TABLES = [
  "agentLog",
  "emailProcessingLog",
  "pushDeliveryLog",
  "pushRingEvent",
  "webhookEvent",
  "attentionFacts",
  "llmUsageLog",
  "mcpWriteAudit",
  "dataExportAudit",
  "ruleChangeAudit",
  "aiLimitAudit",
  "imapMovedMessage",
  "mailActionItem",
  "mailActionBatch",
  "mailActionPlan",
  "mailTidyShadow",
  "mailTidySender",
  "keptCoupon",
  "keptBill",
  "analyticsEvent",
  "mcpOAuthToken",
  "notification",
] as const;

const prismaMock = vi.hoisted(() => {
  const make = () => ({
    findMany: vi.fn(async () => [] as Array<{ id: string }>),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  });
  return {
    agentLog: make(),
    emailProcessingLog: make(),
    pushDeliveryLog: make(),
    pushRingEvent: make(),
    webhookEvent: make(),
    attentionFacts: make(),
    llmUsageLog: make(),
    mcpWriteAudit: make(),
    dataExportAudit: make(),
    ruleChangeAudit: make(),
    aiLimitAudit: make(),
    imapMovedMessage: make(),
    mailActionItem: make(),
    mailActionBatch: make(),
    mailActionPlan: make(),
    mailTidyShadow: make(),
    mailTidySender: make(),
    keptCoupon: make(),
    keptBill: make(),
    analyticsEvent: make(),
    mcpOAuthToken: make(),
    notification: make(),
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));

import {
  isLogRetentionEnabled,
  LOG_RETENTION_POLICIES,
  MCP_OAUTH_TOKEN_RETENTION_DAYS,
  MCP_WRITE_AUDIT_RETENTION_DAYS,
  retentionCutoff,
  runLogRetentionSweep,
} from "../log-retention.js";
import { MOVED_MESSAGE_RETENTION_DAYS } from "../mail/providers/imap-moved.js";

const NOW = new Date("2026-07-14T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function tableMock(name: string): TableMock {
  return prismaMock[name as (typeof TABLES)[number]] as TableMock;
}

describe("log-retention", () => {
  beforeEach(() => {
    for (const t of TABLES) {
      const m = tableMock(t);
      m.findMany.mockReset();
      m.findMany.mockResolvedValue([]);
      m.deleteMany.mockReset();
      m.deleteMany.mockResolvedValue({ count: 0 });
    }
    delete process.env.LOG_RETENTION_ENABLED;
  });

  afterEach(() => {
    delete process.env.LOG_RETENTION_ENABLED;
  });

  it("is disabled by default (OFF-by-default flag doctrine)", () => {
    expect(isLogRetentionEnabled()).toBe(false);
    process.env.LOG_RETENTION_ENABLED = "true";
    expect(isLogRetentionEnabled()).toBe(true);
    process.env.LOG_RETENTION_ENABLED = "1";
    expect(isLogRetentionEnabled()).toBe(true);
    process.env.LOG_RETENTION_ENABLED = "false";
    expect(isLogRetentionEnabled()).toBe(false);
  });

  it("computes the cutoff as exactly N days before now", () => {
    expect(retentionCutoff(90, NOW).getTime()).toBe(NOW.getTime() - 90 * DAY_MS);
    expect(retentionCutoff(30, NOW).getTime()).toBe(NOW.getTime() - 30 * DAY_MS);
  });

  it("covers every operational log table with a sane window", () => {
    const names = LOG_RETENTION_POLICIES.map((p) => p.name).sort();
    expect(names).toEqual([...TABLES].sort());
    for (const policy of LOG_RETENTION_POLICIES) {
      expect(policy.days).toBeGreaterThanOrEqual(30);
      expect(policy.days).toBeLessThanOrEqual(365);
    }
  });

  it("takes only the value question's own rows from the analytics table", async () => {
    await runLogRetentionSweep();
    expect(prismaMock.analyticsEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ event: { in: ["value_ask", "mail_total"] } }),
      }),
    );
  });

  it("queries each table's expired rows with a strictly-older-than cutoff", async () => {
    await runLogRetentionSweep(NOW);
    for (const policy of LOG_RETENTION_POLICIES) {
      const m = tableMock(policy.name);
      expect(m.findMany).toHaveBeenCalledTimes(1);
      const arg = m.findMany.mock.calls[0]?.[0] as {
        where: Record<string, { lt: Date }>;
        select: { id: true };
        take: number;
      };
      const cutoff = retentionCutoff(policy.days, NOW);
      expect(arg.where[policy.column]?.lt.getTime()).toBe(cutoff.getTime());
      expect(arg.select).toEqual({ id: true });
      expect(arg.take).toBeGreaterThan(0);
    }
  });

  it("deletes only notifications the user cleared, never a row still in the bell", async () => {
    const notifications = tableMock("notification");
    notifications.findMany.mockResolvedValueOnce([{ id: "n1" }]);

    await runLogRetentionSweep(NOW);

    const find = notifications.findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> };
    expect(find.where.clearedAt).toEqual({ not: null });
    expect(notifications.deleteMany.mock.calls[0]?.[0]).toEqual({
      where: { id: { in: ["n1"] }, clearedAt: { not: null } },
    });
  });

  it("deletes auto-tidy senders 180 days after their last mail, never an answered one", async () => {
    const senders = tableMock("mailTidySender");
    senders.findMany.mockResolvedValueOnce([{ id: "s1" }]);

    await runLogRetentionSweep(NOW);

    expect(senders.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { lastMailAt: { lt: retentionCutoff(180, NOW) }, choice: null },
    });
    // Asked again at the delete: the user may have answered in between.
    expect(senders.deleteMany.mock.calls[0]?.[0]).toEqual({
      where: { id: { in: ["s1"] }, choice: null },
    });
  });

  it("pages deletes in bounded batches until a short page ends the loop", async () => {
    // agentLog returns a full batch, then a short page → two rounds, then stop.
    const agent = tableMock("agentLog");
    const full = Array.from({ length: 3 }, (_, i) => ({ id: `a${i}` }));
    agent.findMany.mockResolvedValueOnce(full).mockResolvedValueOnce([{ id: "a-last" }]);
    agent.deleteMany.mockResolvedValueOnce({ count: 3 }).mockResolvedValueOnce({ count: 1 });

    const result = await runLogRetentionSweep(NOW, 3);

    expect(agent.findMany).toHaveBeenCalledTimes(2);
    expect(agent.deleteMany).toHaveBeenCalledTimes(2);
    expect(agent.deleteMany.mock.calls[0]?.[0]).toEqual({
      where: { id: { in: ["a0", "a1", "a2"] } },
    });
    expect(result.agentLog).toBe(4);
  });

  it("sweeps the MCP write audit after 90 days by createdAt, in id-paged batches", async () => {
    expect(MCP_WRITE_AUDIT_RETENTION_DAYS).toBe(90);
    const policy = LOG_RETENTION_POLICIES.find((p) => p.name === "mcpWriteAudit");
    expect(policy).toMatchObject({ column: "createdAt", days: MCP_WRITE_AUDIT_RETENTION_DAYS });

    const audit = tableMock("mcpWriteAudit");
    audit.findMany.mockResolvedValueOnce([{ id: "m0" }, { id: "m1" }]);
    audit.deleteMany.mockResolvedValueOnce({ count: 2 });
    const result = await runLogRetentionSweep(NOW, 3);

    expect(audit.findMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: retentionCutoff(MCP_WRITE_AUDIT_RETENTION_DAYS, NOW) } },
      select: { id: true },
      take: 3,
    });
    expect(audit.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["m0", "m1"] } } });
    expect(result.mcpWriteAudit).toBe(2);
  });

  it("sweeps IMAP move records after their 30-day window by createdAt, in id-paged batches (step B2)", async () => {
    expect(MOVED_MESSAGE_RETENTION_DAYS).toBe(30);
    const policy = LOG_RETENTION_POLICIES.find((p) => p.name === "imapMovedMessage");
    expect(policy).toMatchObject({ column: "createdAt", days: MOVED_MESSAGE_RETENTION_DAYS });

    const moved = tableMock("imapMovedMessage");
    moved.findMany.mockResolvedValueOnce([{ id: "r0" }, { id: "r1" }]);
    moved.deleteMany.mockResolvedValueOnce({ count: 2 });
    const result = await runLogRetentionSweep(NOW, 3);

    expect(moved.findMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: retentionCutoff(MOVED_MESSAGE_RETENTION_DAYS, NOW) } },
      select: { id: true },
      take: 3,
    });
    expect(moved.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["r0", "r1"] } } });
    expect(result.imapMovedMessage).toBe(2);
  });

  it("sweeps MCP OAuth tokens 30 days after they expire, never a live one (step A7)", async () => {
    const policy = LOG_RETENTION_POLICIES.find((p) => p.name === "mcpOAuthToken");
    expect(policy).toMatchObject({
      column: "expiresAt",
      days: MCP_OAUTH_TOKEN_RETENTION_DAYS,
    });
    const tokens = tableMock("mcpOAuthToken");
    tokens.findMany.mockResolvedValueOnce([{ id: "t1" }]);
    await runLogRetentionSweep(NOW);
    expect(tokens.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: { expiresAt: { lt: retentionCutoff(30, NOW) } },
    });
    expect(tokens.deleteMany.mock.calls[0]?.[0]).toEqual({ where: { id: { in: ["t1"] } } });
  });

  it("skips the delete entirely when a table has nothing expired", async () => {
    await runLogRetentionSweep(NOW, 3);
    const web = tableMock("webhookEvent");
    expect(web.findMany).toHaveBeenCalledTimes(1);
    expect(web.deleteMany).not.toHaveBeenCalled();
  });

  it("one failing table does not stop the others", async () => {
    tableMock("pushDeliveryLog").findMany.mockRejectedValueOnce(new Error("deadlock"));

    const result = await runLogRetentionSweep(NOW, 3);

    expect(tableMock("agentLog").findMany).toHaveBeenCalledTimes(1);
    expect(tableMock("llmUsageLog").findMany).toHaveBeenCalledTimes(1);
    expect(result.pushDeliveryLog).toBe(-1);
    expect(result.agentLog).toBe(0);
  });
});

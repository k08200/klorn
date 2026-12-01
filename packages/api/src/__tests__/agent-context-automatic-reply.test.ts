/**
 * Klorn's unattended replies go out from the user's own address. In a live
 * test the agent took one for the user's words ("You told X you would send
 * ..."). The stored copy is no longer ingested (outgoing-mail.ts), but the
 * other side's answer still quotes it, so the agent is told which
 * conversations Klorn answered.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const emptyMany = vi.hoisted(() => vi.fn(async () => []));
const emailFindMany = vi.hoisted(() => vi.fn());
const sentFindMany = vi.hoisted(() => vi.fn());
const notificationFindMany = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => {
  const prisma = {
    task: { findMany: emptyMany },
    calendarEvent: { findMany: emptyMany },
    reminder: { findMany: emptyMany },
    note: { findMany: emptyMany },
    notification: { count: vi.fn(async () => 0), findMany: notificationFindMany },
    emailMessage: { findMany: emailFindMany },
    sentMessage: { findMany: sentFindMany },
    contact: { findMany: emptyMany },
    agentLog: { findMany: emptyMany },
    message: { findMany: emptyMany },
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: null })) },
  };
  return { prisma, db: prisma };
});
vi.mock("../agentcore/agent-proposal-dedup.js", () => ({
  getRecentProposalSuppressions: vi.fn(async () => []),
  formatRecentProposalSuppressions: vi.fn(() => ""),
  filterSuppressedContextItems: vi.fn((items: unknown[]) => ({ visible: items, hidden: 0 })),
}));
vi.mock("../mail/gmail.js", () => ({ isNoReplyAddress: vi.fn(() => false) }));

import { gatherAgentContext } from "../agentcore/agent-context.js";

const now = new Date();
const MARK = "KLORN AUTO-REPLIED IN THIS CONVERSATION";
const RULE = "Never say the user wrote, said or promised";
const UNKNOWN = "could not check which conversations it answered";

function mail(id: string, threadId: string | null) {
  return {
    id,
    gmailId: `g-${id}`,
    threadId,
    from: `${id}@example.com`,
    subject: id,
    snippet: id,
    body: null,
    summary: null,
    category: null,
    priority: "NORMAL",
    actionItems: null,
    isRead: false,
    receivedAt: now,
    createdAt: now,
  };
}

/** The slot lookup is told apart from the urgent-ring lookup by its key filter. */
function slotRows(rows: { dedupeKey: string }[]) {
  notificationFindMany.mockImplementation(async (args: { where?: { dedupeKey?: unknown } }) =>
    args?.where?.dedupeKey ? rows : [],
  );
}

const headings = (text: string) => text.split("\n").filter((l) => l.startsWith("### Email #"));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  emailFindMany.mockResolvedValue([mail("terry", "t1"), mail("kim", "t2"), mail("none", null)]);
  sentFindMany.mockResolvedValue([]);
  slotRows([]);
});

describe("gatherAgentContext — who wrote the earlier messages", () => {
  it("marks only the conversation Klorn answered", async () => {
    sentFindMany.mockResolvedValue([{ threadId: "t1" }]);

    const lines = headings((await gatherAgentContext("u1")).text);

    expect(lines[0]).toContain(MARK);
    expect(lines[1]).not.toContain(MARK);
    expect(lines[2]).not.toContain(MARK);
  });

  it("asks only for this user's automatic replies in the shown conversations", async () => {
    await gatherAgentContext("u1");

    expect(sentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1", origin: "auto_reply", threadId: { in: ["t1", "t2"] } },
      }),
    );
  });

  it("knows a reply whose sent record is missing: the slot is claimed before it leaves", async () => {
    slotRows([{ dedupeKey: "auto-reply-thread:t2" }]);

    const lines = headings((await gatherAgentContext("u1")).text);

    expect(lines[0]).not.toContain(MARK);
    expect(lines[1]).toContain(MARK);
  });

  it("always says that an automatic reply is not the user's words", async () => {
    const { text } = await gatherAgentContext("u1");

    expect(text).toContain(RULE);
    expect(text).not.toContain(UNKNOWN);
  });

  it("never credits a quote in a marked conversation to either of them", async () => {
    const { text } = await gatherAgentContext("u1");

    expect(text).toContain("either the user or Klorn may have written it");
    expect(text).toContain("no mark is not proof");
    expect(text).not.toContain("say that Klorn's automatic reply said it");
  });

  it("gives the rule without any mail too, and covers the agent's own earlier claims", async () => {
    emailFindMany.mockResolvedValue([]);

    const { text } = await gatherAgentContext("u1");

    expect(text).toContain(RULE);
    expect(text).toContain("Your previous decisions and notes may have got this wrong");
  });

  it("says it could not check when the lookup fails, and keeps the mail", async () => {
    sentFindMany.mockRejectedValue(new Error("db down"));

    const { text } = await gatherAgentContext("u1");

    expect(headings(text)).toHaveLength(3);
    expect(text).toContain(UNKNOWN);
    expect(text).not.toContain(MARK);
  });
});

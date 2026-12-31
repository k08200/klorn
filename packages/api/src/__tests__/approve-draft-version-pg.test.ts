/**
 * Real-Postgres proof that approving another draft than the confirmed one rolls
 * the claim back: an edit commits between the approve route's read and its
 * claim, the route answers 409, and the row is still PENDING with nothing
 * queued. A mock cannot show this, because it has no rollback.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

const state = vi.hoisted(() => ({
  userId: "",
  /** Runs once after the route has read the draft and before it claims the row. */
  beforeClaim: null as (() => Promise<unknown>) | null,
}));

vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async () => {},
  getUserId: () => state.userId,
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: async () => {},
  requireEntitled: async () => {},
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
const executeToolCall = vi.hoisted(() => vi.fn(async () => '{"success":true}'));
vi.mock("../agentcore/tool-executor.js", () => ({ executeToolCall }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../learning/pattern-learner.js", () => ({
  learnFromApproval: async () => {},
  learnFromRejection: async () => {},
}));
vi.mock("../mail/send-queue.js", () => ({
  scheduleHeldChatSend: vi.fn(),
  chatSendHoldUntil: async () => {
    const edit = state.beforeClaim;
    state.beforeClaim = null;
    await edit?.();
    return null;
  },
}));

import { draftVersion } from "../agentcore/approval-outcome.js";
import { prisma } from "../db.js";
import { chatRoutes } from "../routes/chat-pending-actions.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");
const DRAFT = { to: "ana@x.example", subject: "Invoice", body: "Paying Friday." };

describePg("approve with the confirmed draft version (Postgres)", () => {
  const app = Fastify();

  beforeAll(async () => {
    state.userId = randomUUID();
    await prisma.user.create({
      data: { id: state.userId, email: `${state.userId}@test.example`, name: "Test" },
    });
    await app.register(chatRoutes, { prefix: "/api/chat" });
  });

  afterAll(async () => {
    await app.close();
    await prisma.user.deleteMany({ where: { id: state.userId } });
    await prisma.$disconnect();
  });

  async function draft(): Promise<string> {
    const { userId } = state;
    const conversation = await prisma.conversation.create({ data: { userId } });
    const message = await prisma.message.create({
      data: { conversationId: conversation.id, role: "SYSTEM", content: "Prepared" },
    });
    const action = await prisma.pendingAction.create({
      data: {
        userId,
        conversationId: conversation.id,
        messageId: message.id,
        toolName: "send_email",
        toolArgs: DRAFT,
      },
    });
    return action.id;
  }

  const approve = (id: string) =>
    app.inject({
      method: "POST",
      url: `/api/chat/pending-actions/${id}/approve`,
      payload: { draftVersion: draftVersion("send_email", DRAFT) },
    });

  it("leaves the approval PENDING and queues nothing when an edit lands before the claim", async () => {
    const id = await draft();
    const edited = { ...DRAFT, body: "Paying next month." };
    state.beforeClaim = () =>
      prisma.pendingAction.update({ where: { id }, data: { toolArgs: edited } });

    const res = await approve(id);

    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("DRAFT_CHANGED");
    const row = await prisma.pendingAction.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "PENDING", toolArgs: edited, actionReceipt: null });
    expect(await prisma.actionOutbox.count({ where: { pendingActionId: id } })).toBe(0);
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it("runs the confirmed draft once when nothing changed", async () => {
    const id = await draft();
    const res = await approve(id);
    expect(res.statusCode).toBe(200);
    const row = await prisma.pendingAction.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("EXECUTED");
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });
});

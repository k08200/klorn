/**
 * A mail the old process answered by itself, or was answering when it died, and
 * the new process looks at again after a take-over: never a second reply. On real
 * Postgres; two processes are two copies of the modules on one database, and the
 * provider is a list of what left.
 *
 * Three moments for each path that replies by itself (a rule, the auto mode):
 *   noted     the send is done and written down
 *   sent      the send is done, and the process died before writing that down
 *   claimed   the mail is claimed, and the process died before the send
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoModeSweepDeps } from "../agentcore/auto-mode-sweep.js";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
type Moment = "noted" | "sent" | "claimed";
const provider = vi.hoisted(() => ({
  left: [] as string[],
  dies: null as "sent" | "claimed" | null,
  reached: () => {},
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../agentcore/tool-executor.js", async (original) => ({
  ...(await original<typeof import("../agentcore/tool-executor.js")>()),
  executeToolCall: vi.fn(async (_user: string, _tool: string, args: { to: string }) => {
    if (provider.dies !== "claimed") provider.left.push(args.to);
    if (provider.dies) {
      provider.reached();
      // The process is gone: nothing after this line ever runs in it.
      return new Promise<string>(() => {});
    }
    return JSON.stringify({ success: true, messageId: "sent-1" });
  }),
}));

const describePg = url ? describe : describe.skip;

async function newProcess() {
  vi.resetModules();
  const scheduler = await import("../automation-scheduler.js");
  const sweep = await import("../agentcore/auto-mode-sweep.js");
  const floor = await import("../agentcore/auto-reply-send.js");
  const guards = await import("../agentcore/unattended-reply-guards.js");
  const slot = await import("../agentcore/unattended-thread-slot.js");
  const { prisma } = await import("../db.js");
  return { ...scheduler, ...sweep, ...floor, ...guards, ...slot, prisma };
}
type Process = Awaited<ReturnType<typeof newProcess>>;
type Path = "rule" | "auto-mode";

let old: Process;
let next: Process;
let userId = "";
let ruleId = "";
let emailId = "";
const SENDER = "jane@example.com";

const mail = (p: Process) => p.prisma.emailMessage.findUniqueOrThrow({ where: { id: emailId } });
const ledger = async () => {
  const { gmailId } = await mail(next);
  return next.prisma.notification.findFirst({
    where: { userId, dedupeKey: `auto-reply:${gmailId}` },
  });
};

/** One process's look at the mail, through the path's own code down to the provider. */
async function look(p: Process, path: Path, draft = vi.fn()): Promise<void> {
  const email = await mail(p);
  const consent = { kind: "rule" as const, ruleId };
  const reply = async () => {
    draft();
    return { kind: "reply" as const, body: "Thank you, I have received it." };
  };
  if (path === "rule") {
    return p.runRuleAutoReply(
      userId,
      email,
      { ruleId, ruleName: "thanks", namesSenderExactly: true },
      { draftReply: reply, emailStillExists: async () => true, consent: async () => consent },
    );
  }
  const deps: AutoModeSweepDeps = {
    findCandidates: async () => [{ id: `item-${emailId}`, sourceId: emailId }],
    findEmail: async () => ({ ...email, body: email.body }),
    alreadyReplied: p.hasAutoReplyClaim,
    isSingleRecipient: p.isSingleRecipient,
    replyBlocked: p.unattendedReplyBlock,
    hasAnyConsent: async () => true,
    onNoConsent: async () => {},
    consent: async () => consent,
    draftReply: reply,
    emailStillExists: async () => true,
    writeLedger: p.ensureAutoModeReplyNotification,
    send: p.sendAutoReplyViaFloor,
    markLedgerFailed: p.markAutoModeLedgerFailed,
    saveFollowUp: async () => ({ id: "todo" }),
    dropFollowUp: async () => {},
    resolveItem: async () => {},
    warn: () => {},
    reportError: (err) => {
      throw err;
    },
    now: Date.now,
  };
  return p.runAutoModeSweep(userId, "Say thank you", deps);
}

/** The old process gets as far as `moment`, and no further. */
async function oldOneGetsTo(moment: Moment, path: Path): Promise<void> {
  if (moment === "noted") return look(old, path);
  provider.dies = moment;
  const reached = new Promise<void>((resolve) => {
    provider.reached = resolve;
  });
  const ended = look(old, path).then(() => {
    throw new Error("the old process never reached the send");
  });
  await Promise.race([reached, ended]);
  provider.dies = null;
}

describePg("a mail two processes look at (Postgres)", () => {
  beforeAll(async () => {
    old = await newProcess();
    next = await newProcess();
  });
  afterAll(async () => {
    await next.prisma.user.deleteMany({ where: { id: userId } });
    await old.prisma.$disconnect();
    await next.prisma.$disconnect();
  });
  beforeEach(async () => {
    provider.left.length = 0;
    provider.dies = null;
    if (userId) await next.prisma.user.deleteMany({ where: { id: userId } });
    userId = randomUUID();
    await old.prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
    const rule = await old.prisma.emailRule.create({
      data: {
        userId,
        name: "thanks",
        conditions: { from: [SENDER] },
        actionType: "AUTO_REPLY",
        actionValue: "Say thank you",
      },
    });
    ruleId = rule.id;
    const row = await old.prisma.emailMessage.create({
      data: {
        userId,
        gmailId: randomUUID(),
        threadId: randomUUID(),
        from: `Jane <${SENDER}>`,
        to: "me@example.com",
        subject: "The papers",
        body: "Here are the papers.",
        receivedAt: new Date(),
        dmarcPass: true,
        autoResponseHeaders: {
          autoSubmitted: null,
          precedence: null,
          listId: null,
          xAutoreply: null,
          xAutorespond: null,
          xAutoResponseSuppress: null,
        },
      },
    });
    emailId = row.id;
  });

  it("is answered once when nothing answered it before", async () => {
    for (const path of ["rule", "auto-mode"] as const) {
      await look(next, path);
      expect(provider.left).toEqual([SENDER]);
    }
  });

  const paths = ["rule", "auto-mode"] as const;
  for (const first of paths) {
    for (const second of paths) {
      for (const moment of ["noted", "sent", "claimed"] as const) {
        it(`${first}, ${moment}: the new process's ${second} sends nothing`, async () => {
          await oldOneGetsTo(moment, first);
          const leftBefore = moment === "claimed" ? 0 : 1;
          expect(provider.left).toHaveLength(leftBefore);
          // What the sweeps ask first: the mail is claimed.
          const { gmailId, threadId } = await mail(next);
          expect(await next.hasAutoReplyClaim(userId, gmailId)).toBe(true);

          const draft = vi.fn();
          await look(next, second, draft);
          expect(draft).not.toHaveBeenCalled();
          expect(provider.left).toHaveLength(leftBefore);

          // Each of the two locks holds alone, were the questions before it wrong.
          expect(await next.claimAutoReplyLedger(userId, gmailId, SENDER, "thanks")).toBeNull();
          expect(
            await next.ensureAutoModeReplyNotification(userId, gmailId, SENDER, {
              kind: "rule",
              ruleId,
            }),
          ).toBeNull();
          expect(await next.claimThreadSlot(userId, { threadId })).toBe("held");
          expect(await ledger()).not.toBeNull();
        });
      }
    }
  }

  it("both at the same moment: one reply", async () => {
    await Promise.allSettled([look(old, "rule"), look(next, "auto-mode"), look(next, "rule")]);
    expect(provider.left).toEqual([SENDER]);
  });

  it("claimed only, before the conversation's slot was taken: still no reply", async () => {
    const { gmailId } = await mail(old);
    await old.claimAutoReplyLedger(userId, gmailId, SENDER, "thanks");
    for (const path of paths) await look(next, path);
    expect(provider.left).toEqual([]);
  });
});

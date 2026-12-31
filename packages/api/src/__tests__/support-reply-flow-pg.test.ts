/**
 * Support replies from the new mail to the send, on a real Postgres with only Google and the model
 * faked: what leaves alone, what lies ready, what is held, and what a person's send does. The mails
 * and the readings are the made-up ones of the benchmark (sets 30 and 31).
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

interface GmailMessage {
  id: string;
  labelIds: string[];
  internalDate: string;
  payload: unknown;
}

const state = vi.hoisted(() => ({
  userId: "",
  /** The live conversation as Gmail gives it, or null when Gmail does not answer. */
  thread: [] as unknown[] | null,
  /** Each account Gmail was asked as. */
  readAs: [] as (string | null)[],
  /** Runs when a mail is about to be sent alone, after the last reading. */
  answer: { success: true, messageId: "sent-1", threadId: "th" } as Record<string, unknown>,
}));

vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async () => {},
  getUserId: () => state.userId,
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: async () => {},
  requireEntitled: async () => {},
  ENTITLEMENT_REQUIRED_BODY: {},
}));
vi.mock("../mail/gmail.js", async (original) => ({
  ...(await original<typeof import("../mail/gmail.js")>()),
  resolveMailClient: async (_user: string, linked?: string | null) => {
    state.readAs.push(linked ?? null);
    return {};
  },
}));
vi.mock("googleapis", async (original) => {
  const real = await original<typeof import("googleapis")>();
  const get = async () => {
    if (!state.thread) throw Object.assign(new Error("down"), { status: 503 });
    return { data: { messages: state.thread } };
  };
  return {
    ...real,
    google: Object.assign(Object.create(real.google), {
      gmail: () => ({ users: { threads: { get } } }),
    }),
  };
});
const sendEmail = vi.hoisted(() => vi.fn());
const actionsFor = vi.hoisted(() => vi.fn());
vi.mock("../mail/providers/dispatch.js", async (original) => ({
  ...(await original<typeof import("../mail/providers/dispatch.js")>()),
  mailActionsFor: actionsFor,
  canSendFrom: async () => true,
}));
const push = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({})));
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn(), broadcastToUser: vi.fn() }));
vi.mock("../learning/pattern-learner.js", () => ({
  learnFromApproval: async () => {},
  learnFromRejection: async () => {},
}));

import { drainActionOutbox } from "../agentcore/action-outbox.js";
import { prisma } from "../db.js";
import { type ActionReceipt, sendEmailPayloadHash } from "../judge/attention-floor.js";
import { readGmailAutoResponseHeaders } from "../mail/auto-response-headers.js";
import { automationRoutes } from "../routes/automations.js";
import { chatRoutes } from "../routes/chat-pending-actions.js";
import type { Ask } from "../support-reply/answer.js";
import type { Reading, ThreadMail } from "../support-reply/rules.js";
import { resetSupportRepliesForTests, runSupportReplies } from "../support-reply/sweep.js";
import { lockHeldSends } from "./helpers/held-sends-lock.js";

const describePg = url ? describe : describe.skip;
lockHeldSends(url, "shared");

interface Row {
  id: string;
  lang: string;
  now: string;
  owner: string;
  mails: ThreadMail[];
  mail: { from: string; subject: string; body: string };
  plan: Reading | null;
  second: Reading | null;
  last: Reading | null;
  expected: { as: string; text?: string; notice: string | null; sent?: { text: string } };
}

const rows = (): Row[] =>
  readFileSync(new URL("./fixtures/support-reply-sets-30-31.jsonl", import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Row);
const caseOf = (as: string, kind: string): Row => {
  const found = rows().find((r) => r.expected.as === as && r.plan?.kind === kind);
  if (!found) throw new Error(`no case: ${as} ${kind}`);
  return found;
};

/** As the sync stores a mail that has none of the RFC 3834 headers. */
const NO_HEADERS = readGmailAutoResponseHeaders([]) as object;
const KINDS = ["ask_again", "send_by_mail", "refund_late", "handover", "thanks"];

const gmailMessage = (
  id: string,
  dir: "in" | "out",
  at: Date,
  from: string,
  text: string,
): GmailMessage => ({
  id,
  labelIds: dir === "out" ? ["SENT"] : ["INBOX"],
  internalDate: String(at.getTime()),
  payload: {
    mimeType: "text/plain",
    headers: [
      { name: "From", value: from },
      { name: "To", value: dir === "out" ? "desk@elsewhere.example" : "me@home.example" },
    ],
    body: { size: text.length, data: Buffer.from(text).toString("base64url") },
  },
});

describePg("support replies, end to end (Postgres)", () => {
  const app = Fastify();
  let asked = 0;

  beforeAll(async () => {
    await app.register(chatRoutes, { prefix: "/api/chat" });
    await app.register(automationRoutes, { prefix: "/api/automations" });
  });
  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    vi.stubEnv("SUPPORT_REPLY", "true");
    vi.stubEnv("SUPPORT_REPLY_SEND", "true");
    resetSupportRepliesForTests();
    asked = 0;
    state.readAs = [];
    state.answer = { success: true, messageId: `sent-${randomUUID()}`, threadId: "th" };
    push.mockClear();
    sendEmail.mockReset().mockImplementation(async () => state.answer);
    actionsFor.mockReset().mockImplementation(async () => ({
      sendEmail,
      getReplyHeaders: async () => ({ messageId: "<m@desk.example>" }),
    }));
    state.userId = randomUUID();
    await prisma.user.create({
      data: {
        id: state.userId,
        email: `${state.userId}@test.example`,
        name: "Ada Quill",
        plan: "PRO",
        automationConfig: { create: { attentionMode: "AUTO", notificationLanguage: "en" } },
        tokens: {
          create: {
            provider: "google",
            accessToken: "x",
            refreshToken: "x",
            googleEmail: "me@home.example",
          },
        },
      },
    });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: state.userId } });
  });

  /** The new mail in the database and its conversation at Gmail. */
  async function arrive(
    row: Row,
    x: { linked?: string; dmarcPass?: boolean | null; grant?: boolean; headers?: object } = {},
  ) {
    const { userId } = state;
    const now = new Date(row.now.replace(/ \(.*/, ""));
    const receivedAt = new Date(now.getTime() - 5 * 60_000);
    const gmailId = `new-${randomUUID()}`;
    const threadId = `th-${randomUUID()}`;
    await prisma.user.update({
      where: { id: userId },
      data: { name: row.owner.split(/[,，]/)[0] },
    });
    const email = await prisma.emailMessage.create({
      data: {
        userId,
        gmailId,
        threadId,
        linkedInboxAccountId: x.linked ?? null,
        from: row.mail.from,
        to: "me@home.example",
        subject: row.mail.subject,
        body: row.mail.body,
        labels: ["INBOX"],
        receivedAt,
        dmarcPass: x.dmarcPass === undefined ? true : x.dmarcPass,
        autoResponseHeaders: x.headers ?? NO_HEADERS,
      },
    });
    await prisma.attentionItem.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: email.id,
        type: "DECISION",
        title: "Desk",
        status: "OPEN",
      },
    });
    const at = (m: ThreadMail, i: number) => new Date(Date.parse(`${m.at}T03:00:00Z`) + i * 60_000);
    // Receipts and the like: in the mailbox, outside this conversation.
    await prisma.emailMessage.createMany({
      data: row.mails.flatMap((m, i) =>
        m.dir === "other"
          ? [
              {
                userId,
                gmailId: randomUUID(),
                threadId: randomUUID(),
                from: m.from,
                to: "me@home.example",
                subject: "",
                body: m.text,
                labels: [],
                receivedAt: at(m, i),
              },
            ]
          : [],
      ),
    });
    state.thread = [
      ...row.mails.flatMap((m, i) =>
        m.dir === "other" ? [] : [gmailMessage(`old-${i}`, m.dir, at(m, i), m.from, m.text)],
      ),
      gmailMessage(gmailId, "in", receivedAt, row.mail.from, row.mail.body),
    ];
    if (x.grant !== false) {
      const address = /<(.+)>/.exec(row.mail.from)?.[1] ?? "";
      const linked = x.linked
        ? await prisma.linkedInboxAccount.findUniqueOrThrow({ where: { id: x.linked } })
        : null;
      await prisma.contactAutonomyGrant.create({
        data: {
          userId,
          grantedBy: userId,
          inbox: x.linked ?? "primary",
          inboxAddress: linked?.email ?? "me@home.example",
          address,
          action: "REPLY",
          grantedVia: "SETTINGS",
        },
      });
    }
    return { email, now };
  }

  const reader =
    (row: Row, before?: (step: string) => void): ((id: string) => Ask) =>
    () =>
    async (step) => {
      asked += 1;
      before?.(step);
      return { first: row.plan, second: row.second, last: row.last }[step];
    };

  async function sweep(row: Row, now: Date, before?: (step: string) => void) {
    const run = await runSupportReplies(
      { userId: state.userId, entitled: true },
      now,
      reader(row, before),
    );
    await run.done;
    return run.taken;
  }

  const notices = () =>
    prisma.notification.findMany({ where: { userId: state.userId, type: "support_reply" } });
  const waiting = () =>
    prisma.pendingAction.findMany({ where: { userId: state.userId, status: "PENDING" } });
  const listed = async () =>
    (await app.inject({ method: "GET", url: "/api/chat/pending-actions" })).json().actions;
  const approve = (id: string, draftVersion?: string) =>
    app.inject({
      method: "POST",
      url: `/api/chat/pending-actions/${id}/approve`,
      payload: draftVersion ? { draftVersion } : {},
    });
  const edit = (id: string, payload: object) =>
    app.inject({ method: "PATCH", url: `/api/chat/pending-actions/${id}`, payload });

  it("does nothing at all while the feature is off", async () => {
    vi.stubEnv("SUPPORT_REPLY", "");
    const row = caseOf("alone", "thanks");
    const { now } = await arrive(row);
    expect(await sweep(row, now)).toBe(0);
    expect(asked).toBe(0);
    expect(state.readAs).toEqual([]);
    expect(await prisma.notification.count({ where: { userId: state.userId } })).toBe(0);
    expect(await waiting()).toEqual([]);
    const settings = await app.inject({ method: "GET", url: "/api/automations" });
    expect(settings.json()).not.toHaveProperty("supportReplies");
  });

  it("does nothing for an account that switched it off for itself", async () => {
    const row = caseOf("alone", "thanks");
    const { now } = await arrive(row);
    const bad = await app.inject({
      method: "PATCH",
      url: "/api/automations",
      payload: { supportReplies: "no" },
    });
    expect(bad.statusCode).toBe(400);
    const off = await app.inject({
      method: "PATCH",
      url: "/api/automations",
      payload: { supportReplies: false },
    });
    expect(off.json().supportReplies).toBe(false);
    expect(await sweep(row, now)).toBe(0);
    expect(asked).toBe(0);
    expect(await notices()).toEqual([]);
  });

  for (const kind of KINDS) {
    it(`sends ${kind} alone, once, and then tells the owner with the text`, async () => {
      const row = caseOf("alone", kind);
      const { email, now } = await arrive(row);
      let told = -1;
      sendEmail.mockImplementation(async () => {
        told = (await notices()).length;
        return state.answer;
      });
      expect(await sweep(row, now)).toBe(1);

      expect(sendEmail).toHaveBeenCalledTimes(1);
      const [, to, subject, body, , options] = sendEmail.mock.calls[0] ?? [];
      expect(row.mail.from).toContain(`<${to}>`);
      expect(subject).toMatch(/^Re:/i);
      expect(body).toBe(row.expected.text);
      expect(options).toMatchObject({ threadId: email.threadId, autoSubmitted: "auto-replied" });
      // Told only after the provider had it, in the owner's language, with the text that left.
      expect(told).toBe(0);
      const [notice, ...more] = await notices();
      expect(more).toEqual([]);
      expect(notice?.message).toContain(body);
      expect(notice?.message).toMatch(
        kind === "thanks" ? /This matter is done\./ : /waiting for their answer/,
      );
      // No words of the mail or the reply on the way to the phone.
      expect(JSON.stringify(push.mock.calls)).not.toContain(String(body).slice(20, 60));
      expect(await waiting()).toEqual([]);
      const item = await prisma.attentionItem.findFirst({ where: { sourceId: email.id } });
      expect(item?.status).toBe("RESOLVED");

      // The next ticks neither send nor tell again.
      expect(await sweep(row, now)).toBe(0);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(await notices()).toHaveLength(1);
    });
  }

  for (const [language, done] of [
    ["ko", "이 일은 완료되었습니다."],
    ["en", "This matter is done."],
    ["zh", "这件事已完成。"],
  ] as const) {
    it(`says in ${language} that the matter is done, whatever the language of the mail`, async () => {
      await prisma.automationConfig.update({
        where: { userId: state.userId },
        data: { notificationLanguage: language },
      });
      const row = caseOf("alone", "thanks");
      const { now } = await arrive(row);
      await sweep(row, now);
      expect((await notices())[0]?.message).toContain(done);
      expect(sendEmail.mock.calls[0]?.[3]).toBe(row.expected.text);
    });
  }

  it("closes the whole conversation after a thanks, and a new mail is open again", async () => {
    const row = caseOf("alone", "thanks");
    const { email, now } = await arrive(row);
    const { userId } = state;
    const mailIn = async (receivedAt: Date) => {
      const mail = await prisma.emailMessage.create({
        data: {
          userId,
          gmailId: randomUUID(),
          threadId: email.threadId,
          from: row.mail.from,
          to: "me@home.example",
          subject: "x",
          labels: [],
          receivedAt,
        },
      });
      return prisma.attentionItem.create({
        data: { userId, source: "EMAIL", sourceId: mail.id, type: "DECISION", title: "x" },
      });
    };
    const before = await mailIn(new Date(now.getTime() - 9 * 3_600_000));
    await sweep(row, now);
    const after = await mailIn(new Date(now.getTime() + 60_000));
    const status = async (id: string) =>
      (await prisma.attentionItem.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(before.id)).toBe("RESOLVED");
    expect(await status(after.id)).toBe("OPEN");
  });

  it("lays ready what it would have sent, while only the feature is on", async () => {
    vi.stubEnv("SUPPORT_REPLY_SEND", "");
    const row = caseOf("alone", "refund_late");
    const { now } = await arrive(row);
    await sweep(row, now);
    expect(sendEmail).not.toHaveBeenCalled();
    const [action] = await listed();
    // The owner's own mail: the same letter without the line about the AI.
    expect(action.toolArgs.body).not.toMatch(/AI/);
    expect(row.expected.text?.startsWith(action.toolArgs.body)).toBe(true);
    expect(action.supportReply).toEqual({ points: [] });
    expect((await notices())[0]?.link).toBe("/assistant/approvals");
  });

  it.each([
    ["the contact has no consent", { grant: false }, null],
    ["the headers forbid nothing but were never read", { headers: null }, null],
    ["the account's mode is BASIC", {}, { attentionMode: "BASIC" }],
  ])("lays ready instead of sending when %s", async (_why, x, config) => {
    if (config) {
      await prisma.automationConfig.update({ where: { userId: state.userId }, data: config });
    }
    const row = caseOf("alone", "ask_again");
    const { email, now } = await arrive(row, "headers" in x ? {} : x);
    if ("headers" in x) {
      await prisma.$executeRaw`UPDATE "EmailMessage" SET "autoResponseHeaders" = NULL WHERE id = ${email.id}`;
    }
    await sweep(row, now);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await waiting()).toHaveLength(1);
    expect(await notices()).toHaveLength(1);
  });

  it("holds a mail whose sender is not verified, without a reading, and warns", async () => {
    const row = caseOf("alone", "ask_again");
    const { now } = await arrive(row, { dmarcPass: null });
    await sweep(row, now);
    expect(asked).toBe(0);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await waiting()).toEqual([]);
    expect((await notices())[0]?.message).toMatch(/could not be verified/);
  });

  it("never sends a last confirmation or personal data, however much is allowed", async () => {
    const desk = "Shop Help <help@shop.example>";
    const next = { step: "receives_fact", words: "Which order is it", risks: [] };
    const asks = [
      {
        asked: "order number",
        value: "SD-41877",
        mail: "t1",
        words: "The lamp SD-41877 flickers.",
      },
    ];
    const give: Row = {
      ...caseOf("ready", "same_yes"),
      owner: "Ada Quill",
      now: "2027-03-20T10:00:00+09:00",
      mails: [
        {
          id: "t1",
          at: "2027-03-05",
          dir: "out",
          from: "me@home.example",
          text: "The lamp SD-41877 flickers.",
        },
      ],
      mail: {
        from: desk,
        subject: "Your lamp",
        body: "Hello, thank you for your mail. Which order is it about? Please tell us the number.",
      },
      plan: { kind: "give", asks, next },
      second: { kind: "give", needs: ["order number"], asks, contradicts: false, next },
    };
    for (const row of [caseOf("ready", "same_yes"), give]) {
      const { now } = await arrive(row);
      await sweep(row, now);
      expect(sendEmail).not.toHaveBeenCalled();
    }
    const told = (await notices()).map((n) => n.message).sort();
    expect(told).toEqual([
      expect.stringMatching(/^Shop Help asks for order number\. This is personal.*ready/),
      expect.stringMatching(/asks for a last confirmation|A reply to .* is written/),
    ]);
    const bodies = (await waiting()).map((a) => (a.toolArgs as { body: string }).body);
    expect(bodies).toHaveLength(2);
    expect(bodies.some((b) => b.includes("SD-41877"))).toBe(true);
  });

  it("holds and tells when a reading is broken", async () => {
    const row = { ...caseOf("alone", "ask_again"), second: null };
    const { now } = await arrive(row);
    await sweep(row, now);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await waiting()).toEqual([]);
    expect(await notices()).toHaveLength(1);
  });

  it("asks nothing a third time", async () => {
    const row = caseOf("alone", "ask_again");
    const own = row.mails.find((m) => m.dir === "out") as ThreadMail;
    row.mails.push(own, own, own);
    const { now } = await arrive(row);
    await sweep(row, now);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await waiting()).toEqual([]);
    expect(await notices()).toHaveLength(1);
  });

  it("sends nothing and says nothing when the owner answers while it reads", async () => {
    const row = caseOf("alone", "ask_again");
    const { now } = await arrive(row);
    await sweep(row, now, (step) => {
      if (step === "last") {
        state.thread?.push(gmailMessage("mine", "out", now, "me@home.example", "Never mind."));
      }
    });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await waiting()).toEqual([]);
    expect(await notices()).toEqual([]);
  });

  it("tells of an unknown send as unknown: no text, no second try", async () => {
    state.answer = { error: "socket hang up" };
    const row = caseOf("alone", "thanks");
    const { email, now } = await arrive(row);
    await sweep(row, now);
    await sweep(row, now);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [notice, ...more] = await notices();
    expect(more).toEqual([]);
    expect(notice?.message).toMatch(/could not be confirmed/);
    expect(notice?.message).not.toMatch(/is done|waiting for/);
    expect(await waiting()).toEqual([]);
    const item = await prisma.attentionItem.findFirst({ where: { sourceId: email.id } });
    expect(item?.status).toBe("OPEN");
  });

  it("lays the reply ready when the send was refused before it left", async () => {
    state.answer = { unsupported: true, error: "no" };
    const row = caseOf("alone", "thanks");
    const { now } = await arrive(row);
    await sweep(row, now);
    expect(await waiting()).toHaveLength(1);
    const [notice, ...more] = await notices();
    expect(more).toEqual([]);
    expect(notice?.message).not.toMatch(/is done|waiting for/);
  });

  it("reads and sends on the linked inbox the mail came to", async () => {
    const linked = await prisma.linkedInboxAccount.create({
      data: { userId: state.userId, email: "work@firm.example", provider: "GOOGLE" },
    });
    const row = caseOf("alone", "ask_again");
    const { now } = await arrive(row, { linked: linked.id });
    await sweep(row, now);
    expect(new Set(state.readAs)).toEqual(new Set([linked.id]));
    expect(actionsFor).toHaveBeenCalledWith(state.userId, linked.id);
    expect(sendEmail.mock.calls[0]?.[5]).toMatchObject({ linkedInboxAccountId: linked.id });
  });

  describe("a reply that lies ready", () => {
    async function lieReady(x: Parameters<typeof arrive>[1] = {}) {
      vi.stubEnv("SUPPORT_REPLY_SEND", "");
      const row = caseOf("alone", "ask_again");
      const { email, now } = await arrive(row, x);
      await sweep(row, now);
      const [action] = await listed();
      return { row, email, now, action };
    }

    it("goes out exactly as edited, in its conversation, with a receipt over that text", async () => {
      const { action, email } = await lieReady();
      const words = "They called me. It is settled, thank you.";
      expect((await edit(action.id, { body: words })).statusCode).toBe(200);
      // The version shown before the edit no longer sends anything.
      expect((await approve(action.id, action.draftVersion)).json().code).toBe("DRAFT_CHANGED");
      expect(sendEmail).not.toHaveBeenCalled();

      const [edited] = await listed();
      expect(edited.supportReply).toEqual({ points: [] });
      const res = await approve(action.id, edited.draftVersion);
      expect(res.statusCode).toBe(200);
      const [, to, subject, body, , options] = sendEmail.mock.calls[0] ?? [];
      expect(body).toBe(words);
      expect(options).toMatchObject({ threadId: email.threadId });
      // A person sent it: no automatic mark.
      expect(options).not.toHaveProperty("autoSubmitted");
      const row = await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } });
      const receipt = row.actionReceipt as unknown as ActionReceipt;
      expect(receipt.payloadHash).toBe(sendEmailPayloadHash({ to, subject, body: words }));
      const sent = await prisma.sentMessage.findFirst({ where: { userId: state.userId } });
      expect(sent?.origin).toBe("approved");
    });

    it("cannot be turned to another address", async () => {
      const { action } = await lieReady();
      expect((await edit(action.id, { to: "other@evil.example" })).statusCode).toBe(400);
    });

    it("is closed, not sent, once the desk wrote again", async () => {
      const { action, now, row } = await lieReady();
      state.thread?.push(gmailMessage("newer", "in", now, row.mail.from, "One more thing."));
      const res = await approve(action.id);
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe("REPLY_OUTDATED");
      expect(sendEmail).not.toHaveBeenCalled();
      const [closed] = (
        await app.inject({ method: "GET", url: "/api/chat/pending-actions?status=all" })
      ).json().actions;
      expect(closed.outcome).toBe("SUPERSEDED");
    });

    it("is looked at once more when it really leaves", async () => {
      const { action, now } = await lieReady();
      // Gmail does not answer at the approval: queued, not sent.
      const thread = state.thread;
      state.thread = null;
      expect((await approve(action.id)).json().queued).toBe(true);
      expect(sendEmail).not.toHaveBeenCalled();
      // Then the owner answers on the phone.
      state.thread = [...(thread ?? []), gmailMessage("mine", "out", now, "me@x.example", "Done.")];
      await prisma.actionOutbox.updateMany({
        where: { pendingActionId: action.id },
        data: { nextAttemptAt: new Date(0) },
      });
      await drainActionOutbox();
      expect(sendEmail).not.toHaveBeenCalled();
      const row = await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } });
      expect(row.status).toBe("FAILED");
      expect(row.result).toMatch(/^Not sent:/);
    });

    it("leaves Approvals by itself when a newer mail is stored", async () => {
      const { action, email, now, row } = await lieReady();
      await prisma.emailMessage.create({
        data: {
          userId: state.userId,
          gmailId: randomUUID(),
          threadId: email.threadId,
          from: row.mail.from,
          to: "me@home.example",
          subject: "x",
          labels: [],
          receivedAt: now,
        },
      });
      state.thread = null;
      await sweep(row, now);
      const closed = await prisma.pendingAction.findUniqueOrThrow({ where: { id: action.id } });
      expect(closed.status).toBe("REJECTED");
    });

    it("leaves from the linked inbox its mail came to", async () => {
      const linked = await prisma.linkedInboxAccount.create({
        data: { userId: state.userId, email: "work@firm.example", provider: "GOOGLE" },
      });
      const { action } = await lieReady({ linked: linked.id });
      expect(action.fromInbox).toBe(linked.id);
      state.readAs = [];
      expect((await approve(action.id)).statusCode).toBe(200);
      expect(new Set(state.readAs)).toEqual(new Set([linked.id]));
      expect(sendEmail.mock.calls[0]?.[5]).toMatchObject({ linkedInboxAccountId: linked.id });
    });
  });
});

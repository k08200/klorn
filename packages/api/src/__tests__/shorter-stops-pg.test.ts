/**
 * Shorter stops, on real Postgres: a background round reads a stand-in mailbox and
 * asks a stand-in model, is told to stop in the middle, and starts again. Every
 * mail is there exactly once afterwards, and each has its lane from the model.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { google } from "googleapis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { lockHeldSends } from "./helpers/held-sends-lock.js";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  for (const key of ["ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"]) {
    delete process.env[key];
  }
  // Calls need not be spread out for a stand-in.
  process.env.LLM_BACKGROUND_MIN_INTERVAL_MS = "50";
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
const sends = vi.hoisted(() => ({ newMessage: vi.fn() }));
vi.mock("../mail/manual-send.js", () => ({
  sendNewMessage: sends.newMessage,
  sendComposedMessage: vi.fn(),
  reloadAnsweredEmail: vi.fn(async () => null),
}));
// No sweep of other files' held mail: they share the database.
vi.mock("../mail/send-queue.js", async (original) => ({
  ...(await original<typeof import("../mail/send-queue.js")>()),
  startSendQueue: vi.fn(),
}));
// A round over this file's user alone, started as the schedulers start theirs.
const pass = vi.hoisted(() => ({ userId: "" }));
vi.mock("../handover/schedulers.js", async () => {
  const { newWork } = await import("../work-context.js");
  const { track } = await import("../handover/running-work.js");
  const { syncEmails } = await import("../mail/email-sync.js");
  const { backfillEmailAttentionItems } = await import("../judge/email-firewall.js");
  const round = async () => {
    await syncEmails(pass.userId, 20);
    await backfillEmailAttentionItems(pass.userId);
  };
  return {
    startSchedulers: async () => {
      newWork(() => void track("mail-pass", round()).catch(() => {}))();
    },
    stopSchedulers: () => {},
  };
});

lockHeldSends(url, "shared");
const describePg = url ? describe : describe.skip;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** What a stop may take at most here, on a busy machine too. */
const SOON_MS = 10_000;

/** How long the mailbox and the model take for one answer. */
const slow = { mailboxMs: 0, modelMs: 0 };
const asked = { mailbox: 0, model: 0 };
let mailIds: string[] = [];

function message(id: string) {
  const at = Date.now() - 60_000;
  const text = Buffer.from(`Could you look at item ${id} today?`).toString("base64url");
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ["INBOX", "UNREAD"],
    snippet: "Could you look at it?",
    internalDate: String(at),
    historyId: "100",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: `Someone <${id}@example.com>` },
        { name: "To", value: "me@example.com" },
        { name: "Subject", value: `Question ${id}` },
        { name: "Date", value: new Date(at).toUTCString() },
      ],
      body: { size: text.length, data: text },
    },
  };
}

/** Gmail's answers; only a mail's own read is slow. */
async function gmailAnswer(options: { url?: string | URL }) {
  const path = new URL(String(options.url)).pathname;
  const id = /\/messages\/([^/]+)$/.exec(path)?.[1];
  if (id) {
    asked.mailbox += 1;
    await wait(slow.mailboxMs);
    return { data: message(id) };
  }
  if (path.endsWith("/messages")) return { data: { messages: mailIds.map((m) => ({ id: m })) } };
  if (path.endsWith("/history")) return { data: { historyId: "100", history: [] } };
  return { data: { historyId: "100", emailAddress: "me@example.com" } };
}

const model = createServer((_req, res) => {
  asked.model += 1;
  setTimeout(() => {
    const content = JSON.stringify({
      confidence: 0.9,
      senderTrust: 0.6,
      reversibility: 0.9,
      urgency: 0.4,
      reason: "asks a question",
      summary: "asks a question",
    });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "c",
        object: "chat.completion",
        created: 1,
        model: "stand-in",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );
  }, slow.modelMs);
});

async function load() {
  const { createHandOver } = await import("../handover/hand-over.js");
  const { prisma } = await import("../db.js");
  const { encryptToken } = await import("../crypto-tokens.js");
  const { runningWork } = await import("../handover/running-work.js");
  const lease = {
    claim: async () => true,
    release: async () => {},
    leaveSoon: async () => {},
    wasOurs: async () => false,
    heldBySomeone: async () => true,
  };
  return {
    handOver: createHandOver({ lease: () => lease, brake: false }),
    prisma,
    encryptToken,
    runningWork,
  };
}

let proc: Awaited<ReturnType<typeof load>>;
let userId = "";

const mails = () => proc.prisma.emailMessage.findMany({ where: { userId } });
const lanes = () => proc.prisma.attentionItem.findMany({ where: { userId, source: "EMAIL" } });

async function until(what: () => boolean | Promise<boolean>, ms = 60_000) {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("waited in vain");
    await wait(50);
  }
}

const stop = () => proc.handOver.stopBackground(300_000);

/** The work goes on with a quick mailbox and model: nothing lost, nothing twice. */
async function goesOnAndFinishes() {
  slow.mailboxMs = 0;
  slow.modelMs = 0;
  expect(await proc.handOver.takeOver()).toMatchObject({ live: true });
  await until(async () => (await lanes()).length >= mailIds.length);
  const stored = await mails();
  expect(stored.map((m) => m.gmailId).sort()).toEqual([...mailIds].sort());
  const judged = await lanes();
  expect(judged.map((l) => l.sourceId).sort()).toEqual(stored.map((m) => m.id).sort());
  for (const lane of judged) {
    const { facts } = lane.evidence as { facts: { label: string; value: string }[] };
    expect(facts.find((fact) => fact.label === "Judged by")?.value).toBe("llm");
  }
}

describePg("a stop while mail is read and sorted (Postgres)", () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    process.env.OPENAI_COMPAT_BASE_URL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
    vi.spyOn(google.auth.OAuth2.prototype, "request").mockImplementation(gmailAnswer as never);
    proc = await load();
    await proc.handOver.boot("standby");
  });
  beforeEach(async () => {
    Object.assign(asked, { mailbox: 0, model: 0 });
    userId = randomUUID();
    pass.userId = userId;
    // New texts each time: an answer about a known one is not asked for again.
    mailIds = Array.from({ length: 4 }, (_, i) => `mail-${i}-${randomUUID()}`);
    await proc.prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
    await proc.prisma.userToken.create({
      data: {
        userId,
        provider: "google",
        accessToken: proc.encryptToken("a"),
        refreshToken: proc.encryptToken("r"),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
  });
  afterEach(async () => {
    Object.assign(slow, { mailboxMs: 0, modelMs: 0 });
    await proc.handOver.stopBackground(60_000);
    await proc.prisma.user.deleteMany({ where: { id: userId } });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    model.closeAllConnections();
    model.close();
    await proc?.prisma.$disconnect();
  });

  it("ends soon while the mailbox answers slowly, and the mail comes once", async () => {
    slow.mailboxMs = 30_000;
    await proc.handOver.takeOver();
    await until(() => asked.mailbox > 0);
    await wait(500);
    const answer = await stop();
    expect(answer).toMatchObject({ stopped: true });
    expect(answer.stopped && answer.tookMs).toBeLessThan(SOON_MS);
    expect(await mails()).toEqual([]);
    await goesOnAndFinishes();
  }, 400_000);

  it("ends soon during a model call, and no second-best lane is kept", async () => {
    slow.modelMs = 30_000;
    await proc.handOver.takeOver();
    await until(() => asked.model > 0);
    await wait(500);
    const answer = await stop();
    expect(answer).toMatchObject({ stopped: true });
    expect(answer.stopped && answer.tookMs).toBeLessThan(SOON_MS);
    expect(await mails()).not.toEqual([]);
    expect(await lanes()).toEqual([]);
    await goesOnAndFinishes();
  }, 400_000);

  it("finishes and notes a send that has begun, and sends it once", async () => {
    const { holdSend } = await import("../mail/send-queue.js");
    let done = false;
    sends.newMessage.mockImplementation(async () => {
      await wait(5_000);
      done = true;
      return { kind: "sent", response: { success: true, messageId: "m-1" } };
    });
    slow.mailboxMs = 30_000;
    await proc.handOver.takeOver();
    const held = await holdSend({
      userId,
      kind: "send",
      linkedInboxAccountId: null,
      payload: { to: "a@example.com", subject: "Hello", body: "Hi" } as never,
      delaySeconds: 0,
    });
    await until(() => sends.newMessage.mock.calls.length > 0);
    expect(await stop()).toMatchObject({ stopped: true });
    expect(done).toBe(true);
    const row = await proc.prisma.heldSend.findUnique({ where: { id: held.outboxId } });
    expect(row?.status).toBe("SENT");
    await goesOnAndFinishes();
    expect(sends.newMessage).toHaveBeenCalledTimes(1);
  }, 400_000);

  it("can be stopped twice in a row", async () => {
    slow.mailboxMs = 30_000;
    await proc.handOver.takeOver();
    await until(() => asked.mailbox > 0);
    await stop();
    const before = asked.mailbox;
    await proc.handOver.takeOver();
    await until(() => asked.mailbox > before);
    const first = proc.handOver.stopBackground(60_000);
    const second = await proc.handOver.stopBackground(60_000);
    expect(second).toMatchObject({ stopped: true });
    expect(second.stopped && second.tookMs).toBeLessThan(SOON_MS);
    await first;
    expect(proc.runningWork("background")).toEqual([]);
    await goesOnAndFinishes();
  }, 400_000);
});

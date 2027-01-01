/**
 * Real-Postgres proof of auto-tidy (mail/auto-tidy.ts, auto-tidy-codes.ts): the
 * queries find the mail and what protects it, a moved mail leaves its row and
 * keeps its ledger note, and nothing is moved twice. The provider and the model
 * call are faked.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => null }));
vi.mock("../llm/openai.js", async (original) => ({
  ...(await original<typeof import("../llm/openai.js")>()),
  createCompletion: async () => ({
    choices: [{ message: { content: '{"topic":"shopping","sure":true}' } }],
  }),
}));
const provider = vi.hoisted(() => ({
  steps: [] as Array<{ step: string; providerMessageId: string; account: string | null }>,
  /** The next outcomes, by step; a step without one succeeds. */
  outcome: {} as Record<string, { ok: boolean; code?: string; restoredMessageId?: string }>,
  resynced: [] as unknown[][],
  /** Set: the process dies in the move, after it landed or before it was sent. */
  dies: null as { landed: boolean; now: () => void } | null,
  inTrash: new Set<string>(),
}));
vi.mock("../mail/gmail-label-actions.js", async (original) => ({
  ...(await original<typeof import("../mail/gmail-label-actions.js")>()),
  readGmailLabels: async (_userId: string, id: string) =>
    provider.inTrash.has(id) ? ["TRASH"] : ["INBOX"],
}));
vi.mock("../mail/mail-action-runners.js", async (original) => ({
  ...(await original<typeof import("../mail/mail-action-runners.js")>()),
  runProviderStep: async (
    _userId: string,
    step: string,
    targets: { emailId: string; providerMessageId: string; linkedInboxAccountId: string | null }[],
  ) => {
    const outcomes = new Map(
      targets.map((target) => {
        provider.steps.push({
          step,
          providerMessageId: target.providerMessageId,
          account: target.linkedInboxAccountId,
        });
        return [target.emailId, provider.outcome[step] ?? { ok: true }];
      }),
    );
    const death = provider.dies;
    if (!death) return outcomes;
    provider.dies = null;
    if (death.landed) for (const target of targets) provider.inTrash.add(target.providerMessageId);
    death.now();
    // Nothing after this line ever runs in that process.
    return new Promise<typeof outcomes>(() => {});
  },
}));
vi.mock("../mail/email-sync.js", async (original) => ({
  ...(await original<typeof import("../mail/email-sync.js")>()),
  syncEmailByGmailId: async (...args: unknown[]) => void provider.resynced.push(args),
}));
vi.mock("../mail/outlook-accounts.js", async (original) => ({
  ...(await original<typeof import("../mail/outlook-accounts.js")>()),
  syncOutlookMessageForUser: async (...args: unknown[]) => {
    provider.resynced.push(args);
    return { emailId: "x", isNew: true };
  },
}));

import { prisma } from "../db.js";
import { LOG_RETENTION_POLICIES, retentionCutoff } from "../log-retention.js";
import { tidyPromotions } from "../mail/auto-tidy.js";
import { tidyCodes } from "../mail/auto-tidy-codes.js";
import { restoreTidied, tidyOverview } from "../mail/auto-tidy-review.js";
import { setTidySettings, tidySettings } from "../mail/auto-tidy-settings.js";
import { recoverStaleMailActions, STALE_CLAIM_MS } from "../mail/mail-action-drain.js";
import { purgeAllUserData } from "../user-deletion.js";

beforeEach(() => {
  provider.steps.length = 0;
  provider.resynced.length = 0;
  provider.outcome = {};
});

const describePg = url ? describe : describe.skip;
const createdUsers: string[] = [];
const HOUR = 3_600_000;
const SINCE = new Date(0);
const sweep = (userId: string) => tidyPromotions(userId, SINCE, new Date());
const left = async (userId: string) =>
  (await prisma.emailMessage.findMany({ where: { userId } })).map((mail) => mail.id).sort();

const FACTS = {
  asks: [],
  addressedTo: "bulk",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "promotion",
  ambiguous: false,
};

async function newUser(): Promise<string> {
  const user = await prisma.user.create({ data: { email: `tidy-${randomUUID()}@test.local` } });
  createdUsers.push(user.id);
  return user.id;
}

async function promotion(
  userId: string,
  sender: string,
  over: {
    subject?: string;
    labels?: string[];
    ageHours?: number;
    tier?: string;
    gmailId?: string;
    account?: string;
  } = {},
): Promise<string> {
  const at = new Date(Date.now() - (over.ageHours ?? 2) * HOUR);
  const { id } = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: over.gmailId ?? `gm-${randomUUID()}`,
      linkedInboxAccountId: over.account ?? null,
      hasListHeader: true,
      threadId: `t-${randomUUID()}`,
      from: `Shop <${sender}>`,
      to: "me@test.local",
      subject: over.subject ?? "Winter sale",
      labels: over.labels ?? ["INBOX", "CATEGORY_PROMOTIONS"],
      receivedAt: at,
      createdAt: at,
    },
  });
  await prisma.attentionItem.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      type: "REPLY_NEEDED",
      title: "x",
      tier: over.tier ?? "SILENT",
    },
  });
  await prisma.attentionFacts.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      factsVersion: 1,
      factsSource: "llm",
      extractedAt: at,
      facts: FACTS,
      certainFields: [],
      evidenceCheck: { checked: 0, dropped: [] },
      issues: [],
      escalateReasons: [],
    },
  });
  return id;
}

afterAll(async () => {
  if (url) await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
});

describePg("auto-tidy shadow on Postgres", () => {
  it("records each match once and leaves the mail where it is", async () => {
    const userId = await newUser();
    await promotion(userId, "deals@a.example");
    await promotion(userId, "ad@b.example", { subject: "(광고) 겨울 세일", labels: ["INBOX"] });
    const stays = [
      await promotion(userId, "deals@c.example", { ageHours: 0.5 }),
      await promotion(userId, "deals@d.example", { ageHours: 30 }),
      await promotion(userId, "deals@e.example", { tier: "QUEUE" }),
    ].sort();

    expect(await sweep(userId)).toBe(2);
    expect(await sweep(userId)).toBe(0);
    expect(await left(userId)).toEqual(stays);

    const items = await prisma.mailActionItem.findMany({
      where: { userId },
      include: { batch: true },
      orderBy: { senderAddress: "asc" },
    });
    expect(items.map((item) => [item.senderAddress, item.reason, item.status])).toEqual([
      ["ad@b.example", "promotion", "DONE"],
      ["deals@a.example", "promotion", "DONE"],
    ]);
    expect(items[1]).toMatchObject({
      senderName: "Shop",
      subject: "Winter sale",
      batch: { source: "AUTOMATION", action: "trash", status: "DONE", requested: 1 },
    });
    const overview = await tidyOverview(userId);
    expect(overview.moved).toHaveLength(2);
    expect(overview.movedLastDay).toBe(2);
    expect(overview.senders).toHaveLength(2);
  });

  it("an answer applies from the next mail, and a question carries the sender's count", async () => {
    const userId = await newUser();
    await setTidySettings(userId, { promotions: true });
    await promotion(userId, "research@a.example");
    const { id } = await prisma.mailTidySender.create({
      data: { userId, address: "research@a.example", topic: "finance" },
    });
    expect(await sweep(userId)).toBe(0);
    expect((await tidyOverview(userId)).questions).toMatchObject([
      { id, count: 1, subjects: ["Winter sale"] },
    ]);
    const choose = (hoursAgo: number) =>
      prisma.mailTidySender.update({
        where: { id },
        data: { choice: "DELETE", choiceAt: new Date(Date.now() - hoursAgo * HOUR) },
      });
    await choose(1);
    expect(await sweep(userId)).toBe(0);
    await choose(3);
    expect(await sweep(userId)).toBe(1);
  });

  it("an expired code goes, and a newer one waits", async () => {
    const userId = await newUser();
    const subject = "Your verification code: 123456";
    await promotion(userId, "login@a.example", { subject, labels: ["INBOX"], ageHours: 0.5 });
    const fresh = await promotion(userId, "login@a.example", {
      subject,
      labels: ["INBOX"],
      ageHours: 0.1,
    });
    expect(await tidyCodes(userId, SINCE, new Date())).toBe(1);
    expect(await left(userId)).toEqual([fresh]);
  });

  it("a sender the user wrote to stays, a mailto unsubscribe is not writing to it", async () => {
    const userId = await newUser();
    const friend = await promotion(userId, "friend_shop@a.example");
    await promotion(userId, "deals@b.example");
    const sent = { userId, subject: "x", sentAt: new Date(), inbox: "primary" };
    await prisma.sentMessage.createMany({
      data: [
        { ...sent, gmailId: randomUUID(), to: "Shop <Friend_Shop@A.example>", origin: "user" },
        { ...sent, gmailId: randomUUID(), to: "deals@b.example", origin: "unsubscribe" },
      ],
    });
    expect(await sweep(userId)).toBe(1);
    expect(await left(userId)).toEqual([friend]);
  });

  it("a sender whose mail the user moved up by hand stays", async () => {
    const userId = await newUser();
    const old = await promotion(userId, "deals@a.example", { ageHours: 100, tier: "QUEUE" });
    await prisma.attentionItem.updateMany({
      where: { userId, sourceId: old },
      data: { isManualOverride: true },
    });
    await promotion(userId, "deals@a.example");
    expect(await sweep(userId)).toBe(0);
  });

  it.each([
    ["promotions", "landed", true],
    ["promotions", "not sent yet", false],
    ["codes", "landed", true],
    ["codes", "not sent yet", false],
  ] as const)("%s: a move cut in the middle (%s) is never sent again, and its note ends true", async (rule, _moment, landed) => {
    const userId = await newUser();
    const code = { subject: "Your verification code: 123456", labels: ["INBOX"] };
    const id = await promotion(userId, "deals@a.example", rule === "codes" ? code : {});
    const run = () =>
      rule === "codes"
        ? tidyCodes(userId, SINCE, new Date())
        : tidyPromotions(userId, SINCE, new Date());
    await new Promise<void>((now, failed) => {
      provider.dies = { landed, now };
      run().then(() => failed(new Error("the sweep never reached the move")), failed);
    });

    // The next process sweeps at once, and again after the dead one's claim ran out.
    expect(await run()).toBe(0);
    await recoverStaleMailActions(new Date(Date.now() + STALE_CLAIM_MS + 60_000));
    expect(await run()).toBe(0);
    expect(provider.steps).toHaveLength(1);

    // In Trash: noted as moved, so it can be brought back. Not in Trash: it stays in the list.
    const item = await prisma.mailActionItem.findFirstOrThrow({ where: { userId } });
    expect(item.status).toBe(landed ? "DONE" : "FAILED");
    expect(await left(userId)).toEqual(landed ? [] : [id]);
    expect((await tidyOverview(userId)).moved).toHaveLength(landed ? 1 : 0);
  });

  it("a refused move is never tried again, by either sweep", async () => {
    const userId = await newUser();
    const promo = await promotion(userId, "deals@a.example");
    const code = await promotion(userId, "login@b.example", {
      subject: "Your verification code: 123456",
      labels: ["INBOX"],
    });
    for (const failure of ["UNSUPPORTED", "PROVIDER_UNAVAILABLE"]) {
      provider.outcome.trash = { ok: false, code: failure };
      expect(await sweep(userId)).toBe(0);
      expect(await tidyCodes(userId, SINCE, new Date())).toBe(0);
    }
    expect(provider.steps.filter(({ step }) => step === "trash")).toHaveLength(2);
    expect(await left(userId)).toEqual([promo, code].sort());
    const items = await prisma.mailActionItem.findMany({ where: { userId } });
    expect(items.map((item) => [item.status, item.failureCode])).toEqual([
      ["FAILED", "UNSUPPORTED"],
      ["FAILED", "UNSUPPORTED"],
    ]);
    expect((await tidyOverview(userId)).moved).toEqual([]);
  });

  it.each([
    ["GOOGLE", "gm-linked", "Winter sale", ["INBOX", "CATEGORY_PROMOTIONS"]],
    ["OUTLOOK", "outlook:me@b.example:AAA", "(광고) 겨울 세일", ["INBOX"]],
    ["NAVER", "naver:me@c.example:41", "(광고) 겨울 세일", ["INBOX"]],
    ["ICLOUD", "icloud:me@d.example:41", "(광고) 겨울 세일", ["INBOX"]],
  ] as const)("%s: a linked account's mail goes and comes back through that account", async (kind, prefix, subject, labels) => {
    const userId = await newUser();
    await setTidySettings(userId, { promotions: true });
    const account = await prisma.linkedInboxAccount.create({
      data: { userId, provider: kind, email: `me-${randomUUID()}@linked.example` },
    });
    const gmailId = `${prefix}-${randomUUID()}`;
    const mail = { subject, labels: [...labels], account: account.id };
    const id = await promotion(userId, "deals@a.example", { ...mail, gmailId });
    expect(await sweep(userId)).toBe(1);
    expect(provider.steps).toEqual([
      { step: "trash", providerMessageId: gmailId, account: account.id },
    ]);

    const [moved] = (await tidyOverview(userId)).moved;
    // An IMAP mail comes back under a new id, through the next poll.
    const imap = kind === "NAVER" || kind === "ICLOUD";
    const backId = imap ? `${gmailId}-new` : gmailId;
    provider.outcome.untrash = { ok: true, ...(imap ? { restoredMessageId: backId } : {}) };
    expect(await restoreTidied(userId, moved?.batchId ?? "")).toEqual({
      kind: "restored",
      keptSender: true,
      stopped: false,
    });
    expect(provider.steps[1]).toEqual({
      step: "untrash",
      providerMessageId: gmailId,
      account: account.id,
    });
    expect(provider.resynced).toHaveLength(imap ? 0 : 1);
    if (!imap) {
      expect(provider.resynced[0]).toEqual(expect.arrayContaining([gmailId, account.id]));
      expect(provider.resynced[0]?.at(-1)).toEqual({ restoreEmailId: id });
    }

    // Back in the mailbox, it stays, even if the user later chooses "delete".
    const back = await promotion(userId, "deals@a.example", { ...mail, gmailId: backId });
    await prisma.mailTidySender.updateMany({
      where: { userId },
      data: { choice: "DELETE", choiceAt: new Date(0) },
    });
    expect(await sweep(userId)).toBe(0);
    expect(await left(userId)).toEqual([back]);
  });

  it("three restores stop it, for code mail too, until the user turns it on", async () => {
    const userId = await newUser();
    await setTidySettings(userId, { promotions: true, codes: true });
    for (const sender of ["a", "b", "c"]) {
      await promotion(userId, `login@${sender}.example`, {
        subject: "Your verification code: 123456",
        labels: ["INBOX"],
      });
    }
    expect(await tidyCodes(userId, SINCE, new Date())).toBe(3);
    const stopped: boolean[] = [];
    for (const { batchId } of (await tidyOverview(userId)).moved) {
      const result = await restoreTidied(userId, batchId);
      stopped.push(result.kind === "restored" && result.stopped);
    }
    expect(stopped).toEqual([false, false, true]);
    // Read back from the database, as after a restart.
    const state = await tidySettings(userId);
    expect(state).toEqual({ promotions: false, codes: false, stoppedAt: expect.any(Date) });
    expect((await tidyOverview(userId)).stoppedAt).toBe(state.stoppedAt?.toISOString());
    await setTidySettings(userId, { promotions: true });
    expect(await tidySettings(userId)).toEqual({ promotions: true, codes: false, stoppedAt: null });
  });

  it("the retention sweep drops only silent, unanswered senders", async () => {
    const userId = await newUser();
    const DAY = 24 * HOUR;
    const old = new Date(Date.now() - 181 * DAY);
    const add = (name: string, choice: string | null, lastMailAt: Date) =>
      prisma.mailTidySender.create({
        data: { userId, address: `deals@${name}.example`, topic: "shopping", choice, lastMailAt },
      });
    await add("silent", null, old);
    await add("recent", null, new Date(Date.now() - 179 * DAY));
    await add("kept", "KEEP", old);
    await add("deleted", "DELETE", old);
    // Its mail goes to Trash and leaves EmailMessage, yet the sender still writes.
    await add("writing", null, old);
    await promotion(userId, "deals@writing.example");
    expect(await sweep(userId)).toBe(1);

    const policy = LOG_RETENTION_POLICIES.find(({ name }) => name === "mailTidySender");
    const expired = (await policy?.findExpiredIds(retentionCutoff(policy.days), 5000)) ?? [];
    await policy?.deleteByIds(expired);
    const rows = await prisma.mailTidySender.findMany({ where: { userId } });
    expect(rows.map((row) => row.address).sort()).toEqual([
      "deals@deleted.example",
      "deals@kept.example",
      "deals@recent.example",
      "deals@writing.example",
    ]);
  });

  it("deleting the account's data takes the senders and the ledger's names and subjects", async () => {
    const userId = await newUser();
    await promotion(userId, "deals@a.example");
    expect(await sweep(userId)).toBe(1);
    expect(await prisma.mailTidySender.count({ where: { userId } })).toBe(1);
    await purgeAllUserData(userId);
    expect(await prisma.mailTidySender.count({ where: { userId } })).toBe(0);
    expect(await prisma.mailActionItem.count({ where: { userId } })).toBe(0);
    expect(await prisma.mailActionBatch.count({ where: { userId } })).toBe(0);
  });
});

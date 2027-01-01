/**
 * The checklist's items on a real Postgres: mail and promises are on it once, ticking
 * one off settles the other, a sent mail only asks, the morning line, work or
 * personal, and what is left after a data wipe.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const push = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ status: "sent", dispatchedAt: null })),
);
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));

import { prisma } from "../db.js";
import { areaOfAddress } from "../pim/checklist/area.js";
import {
  addFromMail,
  addItem,
  changeItem,
  deleteItem,
  listChecklist,
} from "../pim/checklist/items.js";
import {
  briefingStillToCome,
  type MorningConfig,
  notInBriefing,
  resetMorningMemoryForTests,
  sendChecklistMornings,
} from "../pim/checklist/morning.js";
import { syncPromiseItems } from "../pim/checklist/promises.js";
import { ringUser } from "../pim/checklist/ring.js";
import { extractAndUpsertCommitmentsFromText } from "../pim/commitment-ingestion.js";
import { deleteCommitment, updateCommitment } from "../pim/commitments.js";
import { maybeSendDueDigest } from "../pim/due-digest.js";
import { resolveHandledInKlorn } from "../pim/due-soon.js";
import { purgeUserData } from "../purge-user-data.js";

const NOW = new Date("2027-01-05T00:30:00Z"); // 09:30 in Seoul
const DAY = 86_400_000;

describe.skipIf(!PG_URL)("checklist items", () => {
  const users: string[] = [];
  async function user(domain = "gmail.com", config: Record<string, unknown> = {}) {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@${domain}` } });
    const row = await prisma.automationConfig.create({
      data: { userId: id, notificationLanguage: "en", dailyBriefing: false, ...config },
    });
    return { id, config: row };
  }
  const mail = (userId: string, over: Record<string, unknown> = {}) =>
    prisma.emailMessage.create({
      data: {
        userId,
        gmailId: randomUUID(),
        threadId: randomUUID(),
        from: "Dana Park <dana@northwind.example>",
        to: "me@example.test",
        subject: "Quote for the spring order",
        receivedAt: new Date(NOW.getTime() - DAY),
        ...over,
      },
    });
  const promise = (
    userId: string,
    from: { id: string; threadId: string | null } | null,
    over: Record<string, unknown> = {},
  ) =>
    prisma.commitment.create({
      data: {
        userId,
        title: "Send the quote",
        sourceId: from?.id ?? null,
        threadId: from?.threadId ?? null,
        confidence: 0.55,
        dedupKey: randomUUID(),
        ...over,
      },
    });
  const sent = (userId: string, threadId: string | null, sentAt: Date, over = {}) =>
    prisma.sentMessage.create({
      data: {
        userId,
        gmailId: randomUUID(),
        threadId,
        inbox: "primary",
        to: "dana@northwind.example",
        subject: "Re: Quote",
        sentAt,
        ...over,
      },
    });

  beforeEach(() => {
    vi.stubEnv("CHECKLIST_ENABLED", "on");
    vi.stubEnv("DUE_DIGEST", "off");
    push.mockClear();
    resetMorningMemoryForTests();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("puts a mail on the list once, linked back to it, however often it is tapped", async () => {
    const { id } = await user();
    const m = await mail(id);
    const taps = await Promise.all(
      Array.from({ length: 5 }, () => addFromMail(id, { emailId: m.id }, NOW)),
    );
    expect(taps.filter((t) => t.ok && t.created)).toHaveLength(1);
    const { items } = await listChecklist(id, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: "Quote for the spring order",
      state: "todo",
      mail: { id: m.id, subject: m.subject },
      promise: null,
    });
    const { id: other } = await user();
    expect(await addFromMail(other, { emailId: m.id }, NOW)).toEqual({
      ok: false,
      reason: "no_mail",
    });
  });

  it("keeps what Klorn read a suggestion, whatever its confidence, until it is confirmed", async () => {
    const { id } = await user();
    const m = await mail(id);
    const p = await promise(id, m, { confidence: 0.95 });
    await promise(id, m, { title: "Dana sends the contract", owner: "COUNTERPARTY" });
    let list = await listChecklist(id, NOW);
    expect(list.items).toEqual([]);
    expect(list.suggestions).toMatchObject([{ id: p.id, title: "Send the quote", mailId: m.id }]);

    await updateCommitment(p.id, id, { confirmedAt: NOW });
    list = await listChecklist(id, NOW);
    expect(list.suggestions).toEqual([]);
    expect(list.items).toMatchObject([{ title: "Send the quote", promise: { to: null } }]);
  });

  // Tuesday the 5th in Seoul; still Monday the 4th in New York.
  it.each([
    ["Asia/Seoul", "금요일까지 계약서 초안을 법무팀에 공유하겠습니다.", "2027-01-08"],
    ["Asia/Seoul", "다음 주 금요일까지 계약서 초안을 공유하겠습니다.", "2027-01-15"],
    ["Asia/Seoul", "I will share the draft with legal by Friday.", "2027-01-08"],
    ["America/New_York", "I will share the draft with legal by Friday.", "2027-01-08"],
    // Said on that very weekday it reads two ways: no day rather than a wrong one.
    ["Asia/Seoul", "화요일까지 계약서 초안을 공유하겠습니다.", null],
  ])("puts a promise on the day its words say (%s: %s)", async (timezone, text, date) => {
    const { id } = await user("gmail.com", { timezone });
    const m = await mail(id, { receivedAt: NOW });
    await extractAndUpsertCommitmentsFromText({
      userId: id,
      sourceType: "EMAIL",
      sourceId: m.id,
      threadId: m.threadId,
      text,
      referenceDate: NOW,
      senderIsUser: true,
    });
    const { suggestions } = await listChecklist(id, NOW);
    expect(suggestions.map((one) => one.due)).toEqual([date && { date, time: null }]);
  });

  it("has one item for one promise, with two servers and with Add on its mail", async () => {
    const { id } = await user();
    const m = await mail(id);
    const p = await promise(id, m, { confirmedAt: NOW });
    await Promise.all(Array.from({ length: 6 }, () => syncPromiseItems(id, NOW)));
    expect(await addFromMail(id, { emailId: m.id }, NOW)).toMatchObject({ created: false });
    expect(await prisma.task.count({ where: { userId: id, commitmentId: p.id } })).toBe(1);

    // The other way round: the mail is added while its promise is still a suggestion.
    const m2 = await mail(id, { subject: "Room" });
    const p2 = await promise(id, m2, { title: "Book the room" });
    expect(await addFromMail(id, { emailId: m2.id }, NOW)).toMatchObject({
      created: true,
      item: { title: "Book the room" },
    });
    const list = await listChecklist(id, NOW);
    expect(list.items.map((i) => i.title).sort()).toEqual(["Book the room", "Send the quote"]);
    expect(list.suggestions).toEqual([]);
    expect(
      (await prisma.commitment.findUniqueOrThrow({ where: { id: p2.id } })).confirmedAt,
    ).toEqual(NOW);
  });

  it("settles the promise with the item and the item with the promise, and undoes both", async () => {
    const { id } = await user();
    const p = await promise(id, await mail(id), { confirmedAt: NOW });
    const [item] = (await listChecklist(id, NOW)).items;
    const status = async () =>
      (await prisma.commitment.findUniqueOrThrow({ where: { id: p.id } })).status;

    await changeItem(id, item.id, { state: "done" }, NOW);
    expect(await status()).toBe("DONE");
    await changeItem(id, item.id, { state: "doing" }, NOW);
    expect(await status()).toBe("OPEN");
    expect((await listChecklist(id, NOW)).items[0].state).toBe("doing");
    // "Done" in Approvals or "Already handled".
    await updateCommitment(p.id, id, { status: "DONE" });
    expect(await prisma.task.findUnique({ where: { id: item.id } })).toMatchObject({
      status: "DONE",
    });
    await updateCommitment(p.id, id, { status: "OPEN" });
    expect((await listChecklist(id, NOW)).items[0].state).toBe("todo");
    const receipts = await prisma.commitmentActionReceipt.findMany({ where: { userId: id } });
    expect(receipts.map((r) => r.action).sort()).toEqual([
      "commitment_mark_handled",
      "commitment_undo_handled",
    ]);
  });

  it("does not bring a deleted promise back, and does not ring for a settled one", async () => {
    const { id } = await user();
    const due = new Date("2027-01-05T06:00:00Z");
    const words = { dueAt: due, dueText: "3pm today", evidenceText: "by 3pm today" };
    const p = await promise(id, await mail(id), { confirmedAt: NOW, ...words });
    const [item] = (await listChecklist(id, NOW)).items;
    expect(item).toMatchObject({
      due: { date: "2027-01-05", time: "15:00" },
      remindAt: due.toISOString(),
    });
    // Settled by a writer that knows nothing of the checklist.
    await prisma.commitment.update({ where: { id: p.id }, data: { status: "DONE" } });
    expect(await ringUser(id, due)).toBe(false);
    await updateCommitment(p.id, id, { status: "OPEN" });

    expect(await deleteItem(id, item.id)).toBe(true);
    expect((await listChecklist(id, NOW)).items).toEqual([]);
    expect(await prisma.commitment.findUnique({ where: { id: p.id } })).toMatchObject({
      status: "DISMISSED",
    });
    const p2 = await promise(id, await mail(id), { confirmedAt: NOW });
    expect((await listChecklist(id, NOW)).items).toHaveLength(1);
    await deleteCommitment(p2.id, id);
    expect((await listChecklist(id, NOW)).items).toEqual([]);
  });

  it("shows a promise whose words give no hour as a whole day, which never rings", async () => {
    const { id } = await user();
    const dueAt = new Date("2027-01-08T09:00:00Z");
    await promise(id, await mail(id), {
      confirmedAt: NOW,
      dueAt,
      dueText: "by Friday",
      evidenceText: "I will send it by Friday",
    });
    const [item] = (await listChecklist(id, NOW)).items;
    expect(item).toMatchObject({ due: { date: "2027-01-08", time: null }, remindAt: null });
  });

  it("asks when a later sent mail suggests it is finished, and never ticks it off", async () => {
    const { id } = await user();
    const m = await mail(id, { subject: "견적서 요청" });
    const added = await addFromMail(id, { emailId: m.id }, NOW);
    if (!added.ok) throw new Error("not added");
    const { createdAt } = await prisma.task.findUniqueOrThrow({ where: { id: added.item.id } });
    const after = (min: number) => new Date(createdAt.getTime() + min * 60_000);
    const ask = async () => (await listChecklist(id, after(60))).items[0];

    await sent(id, m.threadId, after(-10));
    await sent(id, randomUUID(), after(1));
    await sent(id, m.threadId, after(2), { inbox: "another-account" });
    await sent(id, m.threadId, after(3), { origin: "auto_reply" });
    expect(await ask()).toMatchObject({ askDone: false, state: "todo" });

    await sent(id, m.threadId, after(5));
    expect(await ask()).toMatchObject({ askDone: true, state: "todo" });
    await changeItem(id, added.item.id, { notYet: true }, after(10));
    expect((await ask()).askDone).toBe(false);
    await sent(id, m.threadId, after(20));
    expect(await ask()).toMatchObject({ askDone: true, state: "todo" });
  });

  it("asks instead of closing when a promise's mail is archived", async () => {
    vi.stubEnv("DUE_DIGEST", "on");
    const { id } = await user();
    const m = await mail(id, { subject: "Invoice 4471" });
    const p = await promise(id, m, { title: "Pay invoice 4471", confirmedAt: NOW });
    await prisma.attentionItem.create({
      data: {
        userId: id,
        source: "EMAIL",
        sourceId: m.id,
        type: "REPLY_NEEDED",
        title: "Invoice 4471",
        status: "DISMISSED",
      },
    });
    expect(await resolveHandledInKlorn(id, NOW)).toBe(0);
    expect(await prisma.commitment.findUnique({ where: { id: p.id } })).toMatchObject({
      status: "OPEN",
    });
    expect((await listChecklist(id, NOW)).items[0]).toMatchObject({ askDone: true, state: "todo" });
    // Without the checklist it closes the row, as before.
    vi.stubEnv("CHECKLIST_ENABLED", "off");
    expect(await resolveHandledInKlorn(id, NOW)).toBe(1);
  });

  it("is work or personal by the mailbox, and by what the person says", async () => {
    const { id } = await user("gmail.com");
    const linked = await prisma.linkedInboxAccount.create({
      data: { userId: id, email: "me@northwind.example" },
    });
    const own = await addFromMail(id, { emailId: (await mail(id)).id }, NOW);
    const work = await addFromMail(
      id,
      { emailId: (await mail(id, { linkedInboxAccountId: linked.id })).id },
      NOW,
    );
    expect(own).toMatchObject({ item: { area: "personal" } });
    expect(work).toMatchObject({ item: { area: "work" } });
    if (!work.ok) throw new Error("not added");
    expect(await changeItem(id, work.item.id, { area: "personal" }, NOW)).toMatchObject({
      area: "personal",
    });
    const company = await user("northwind.example");
    expect(await addItem(company.id, { title: "Hire" }, NOW)).toMatchObject({ area: "work" });
    expect(await addItem(company.id, { title: "Dentist", area: "personal" }, NOW)).toMatchObject({
      area: "personal",
    });
    expect([
      areaOfAddress("a@NAVER.com"),
      areaOfAddress("a@klee.example"),
      areaOfAddress(null),
    ]).toEqual(["PERSONAL", "WORK", "PERSONAL"]);
  });

  describe("the morning line", () => {
    const today = (time: string | null = null) => ({ date: "2027-01-05", time });

    type Config = Omit<MorningConfig, "briefingOnPlan">;
    const morning = async (config: Config, now = NOW) =>
      (await sendChecklistMornings([{ ...config, briefingOnPlan: true }], now)).get(config.userId);

    it("goes out once for today, in the morning, and not for other days or finished items", async () => {
      const { id, config } = await user();
      await addItem(id, { title: "Send the quote", due: today() }, NOW);
      await addItem(id, { title: "Call the bank", due: today("16:00") }, NOW);
      await addItem(id, { title: "Tomorrow", due: { date: "2027-01-06", time: null } }, NOW);
      const done = await addItem(id, { title: "Finished", due: today() }, NOW);
      await changeItem(id, done?.id ?? "", { state: "done" }, NOW);
      const midnight = new Date("2027-01-04T15:01:00Z");
      expect(await morning(config, midnight)).toBeUndefined();
      // A second server at the same moment.
      vi.resetModules();
      const other = await import("../pim/checklist/morning.js");
      const both = await Promise.all([
        morning(config),
        other.sendChecklistMornings([{ ...config, briefingOnPlan: true }], NOW),
      ]);
      expect([both[0], both[1].get(id)].filter((outcome) => outcome === "sent")).toHaveLength(1);
      expect(push).toHaveBeenCalledTimes(1);
      expect(push.mock.calls[0][1]).toMatchObject({
        title: "2 things to do today",
        body: "Call the bank, Send the quote",
        url: "/today/checklist",
      });
      resetMorningMemoryForTests();
      expect(await morning(config)).toBe("nothing");
    });

    it("says only what the briefing does not, and waits for a briefing still to come", async () => {
      const { id, config } = await user("gmail.com", {
        dailyBriefing: true,
        briefingTime: "09:00",
      });
      await addItem(id, { title: "Send the quote", due: today() }, NOW);
      expect(await morning(config)).toBe("waiting");
      await prisma.note.create({
        data: {
          userId: id,
          dayKey: "2027-01-05",
          title: "Daily Briefing",
          content: "Two calls today. **Send the  quote** before noon.",
        },
      });
      expect(await morning(config)).toBe("nothing");
      expect(push).not.toHaveBeenCalled();
      await addItem(id, { title: "Call the bank", due: today() }, NOW);
      resetMorningMemoryForTests();
      expect(await morning(config)).toBe("sent");
      expect(push.mock.calls[0][1]).toMatchObject({ body: "Call the bank" });
    });

    it("does not wait for a briefing that is off, not on the plan, late, or missed", () => {
      const nine = { dailyBriefing: true, briefingOnPlan: true, briefingTime: "09:00" };
      expect(briefingStillToCome(nine, "Asia/Seoul", NOW)).toBe(true);
      expect(briefingStillToCome({ ...nine, dailyBriefing: false }, "Asia/Seoul", NOW)).toBe(false);
      expect(briefingStillToCome({ ...nine, briefingOnPlan: false }, "Asia/Seoul", NOW)).toBe(
        false,
      );
      expect(briefingStillToCome({ ...nine, briefingTime: "18:00" }, "Asia/Seoul", NOW)).toBe(
        false,
      );
      expect(briefingStillToCome({ ...nine, briefingTime: "06:00" }, "Asia/Seoul", NOW)).toBe(
        false,
      );
      expect(notInBriefing(["A task"], null)).toEqual(["A task"]);
    });

    it("takes the place of the due-soon bundle, with what that would list for today", async () => {
      vi.stubEnv("DUE_DIGEST", "on");
      const { id, config } = await user();
      await promise(id, await mail(id), {
        title: "Answer Dana",
        dueAt: new Date("2027-01-05T08:00:00Z"),
        dueText: "5pm",
      });
      expect(await maybeSendDueDigest(id, "Asia/Seoul", NOW)).toBe("off");
      expect(await morning(config)).toBe("sent");
      expect(push.mock.calls[0][1]).toMatchObject({ body: "Answer Dana" });
    });
  });

  it("leaves nothing behind after a data wipe", async () => {
    const { id } = await user();
    const m = await mail(id);
    await promise(id, m, { confirmedAt: NOW });
    await addItem(id, { title: "Mine" }, NOW);
    await listChecklist(id, NOW);
    expect(await prisma.task.count({ where: { userId: id } })).toBe(2);
    await prisma.$transaction((tx) => purgeUserData(tx, id));
    expect(await prisma.task.count({ where: { userId: id } })).toBe(0);
  });
});

/**
 * A reminder about a mail the user sent and still waits on (the People home's
 * "Remind me on Friday" beside someone who has not answered): only for their
 * own sent mail, one at a time, opening Home at that person, and gone without a
 * word when the answer came first.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/fake-db.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => dbHolder.current as FakeDb);
  return { prisma, db: prisma };
});
vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn(async () => undefined) }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { sendPushNotification } from "../notify/push.js";
import {
  mailReminderEmailId,
  mailReminderSentId,
  setSentMailReminder,
} from "../pim/mail-reminder.js";
import { deliverDueReminderById } from "../pim/reminder-scheduler.js";

const PAST = new Date(Date.now() - 1000);
const SENT_AT = new Date(Date.now() - 5 * 86_400_000);
let db: FakeDb;

beforeEach(() => {
  vi.clearAllMocks();
  const sent = { threadId: "t-1", sentAt: SENT_AT, inbox: "primary", origin: "user" };
  db = createFakeDb({
    automationConfig: [],
    user: [{ id: "user-1", email: "me@work.example" }],
    emailMessage: [],
    notification: [],
    reminder: [],
    sentMessage: [
      {
        ...sent,
        id: "s-1",
        userId: "user-1",
        gmailId: "g/1",
        to: "Kim <k@x.io>",
        subject: "Quote",
      },
      {
        ...sent,
        id: "s-2",
        userId: "user-2",
        gmailId: "g-2",
        to: "Eve <e@x.io>",
        subject: "Other",
      },
    ],
  });
  dbHolder.current = db;
});

const reminders = () => db.tables.reminder ?? [];

describe("setSentMailReminder", () => {
  it("writes one reminder that opens Home at that mail, and moves it on a repeat", async () => {
    await setSentMailReminder("user-1", "g/1", PAST);
    const later = new Date(Date.now() + 86_400_000);
    expect(await setSentMailReminder("user-1", "g/1", later)).toMatchObject({
      ok: true,
      created: false,
    });
    expect(reminders()).toHaveLength(1);
    const description = reminders()[0]?.description as string;
    expect(description).toBe("To: Kim <k@x.io>\nOpen: /today?waiting=g%2F1");
    expect(mailReminderSentId(description)).toBe("g/1");
    // It is no received mail's reminder: nothing in the lists is put off by it.
    expect(mailReminderEmailId(description)).toBeNull();
  });

  it("refuses a sent mail without its conversation: no answer to it could be seen", async () => {
    const row = db.tables.sentMessage?.[0];
    if (row) row.threadId = null;
    expect(await setSentMailReminder("user-1", "g/1", PAST)).toEqual({ ok: false });
    expect(reminders()).toHaveLength(0);
  });

  it("refuses another user's sent mail", async () => {
    expect(await setSentMailReminder("user-1", "g-2", PAST)).toEqual({ ok: false });
    expect(reminders()).toHaveLength(0);
  });
});

describe("delivery", () => {
  const deliver = async () => {
    await setSentMailReminder("user-1", "g/1", PAST);
    return deliverDueReminderById(reminders()[0]?.id as string);
  };
  const answer = (from: string) =>
    db.tables.emailMessage?.push({
      id: "e-1",
      userId: "user-1",
      gmailId: "g-9",
      threadId: "t-1",
      from,
      subject: "Re: Quote",
      receivedAt: new Date(),
    });

  it("rings while nobody has answered, and leads to that person", async () => {
    expect(await deliver()).toBe(true);
    expect(db.tables.notification?.[0]).toMatchObject({ link: "/today?waiting=g%2F1" });
    expect(vi.mocked(sendPushNotification).mock.calls[0]?.[1]).toMatchObject({
      url: "/today?waiting=g%2F1",
    });
  });

  it("rings when the sent mail is gone: nothing says it was answered", async () => {
    await setSentMailReminder("user-1", "g/1", PAST);
    db.tables.sentMessage?.splice(0);
    expect(await deliverDueReminderById(reminders()[0]?.id as string)).toBe(true);
  });

  it("stays silent once the answer is there", async () => {
    answer("Kim <k@x.io>");
    expect(await deliver()).toBe(false);
    expect(reminders()[0]?.status).toBe("DISMISSED");
    expect(sendPushNotification).not.toHaveBeenCalled();
  });

  it("does not take the user's own mail for an answer", async () => {
    answer("Me <me@work.example>");
    expect(await deliver()).toBe(true);
  });
});

/**
 * The four states on a real Postgres, through the real routes: one number on every screen,
 * the owner's matter never filed as done by what comes in, old mail without a model call, a
 * hand move with its undo, and each connected account for itself. The model and the phone are
 * faked. Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => null }));
vi.mock("../auth.js", async (original) => ({
  ...(await original<typeof import("../auth.js")>()),
  requireAuth: async () => {},
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: async () => {},
  requireOwnSend: async () => {},
  requireAppAccess: async () => {},
}));
const phone = vi.hoisted(() => ({ rang: [] as string[] }));
vi.mock("../judge/firewall-push.js", async (original) => ({
  ...(await original<typeof import("../judge/firewall-push.js")>()),
  pushForFirewallEmail: async (_userId: string, mail: { id: string }) => {
    phone.rang.push(mail.id);
  },
}));

import type { EmailListResponse, MailState, MailStateCounts } from "@klorn/contract";
import { signToken } from "../auth.js";
import { prisma } from "../db.js";
import { dismissAttentionItem } from "../judge/attention-dismiss.js";
import { recordSentMessage, type SentMessageInput } from "../mail/sent-messages.js";
import { backfillStates, resetBackfill } from "../mail-state/backfill.js";
import { chatStateTools, runListMatters } from "../mail-state/chat-tool.js";
import { resetOwnMails } from "../mail-state/conversation.js";
import { noteNewMail } from "../mail-state/intake.js";
import {
  forgetLearned,
  learnedThings,
  questionsToAsk,
  takeBackLearned,
  withRule,
} from "../mail-state/learned.js";
import { moveMatter, noteOwnReply } from "../mail-state/matters.js";
import { readingsDone, resetReadings, sweepReadings } from "../mail-state/reading-queue.js";
import { emailRoutes } from "../routes/email.js";
import { buildNeedsYou } from "../routes/today-needs-you.js";

const describePg = url ? describe : describe.skip;
const HOUR = 3_600_000;
const created: string[] = [];
let app: FastifyInstance;
let userId: string;
let asked: string[] = [];
let answer: string | Error = "";

const says = (situation: number, state: MailState, send = "none", ring = false) =>
  JSON.stringify({ why: "", situation, matter: null, state, send, ring });
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

async function user() {
  const { id } = await prisma.user.create({
    data: { email: `states-${randomUUID()}@test.local` },
  });
  created.push(id);
  // Without a connected account the list answers that there is none.
  await prisma.userToken.create({
    data: { userId: id, provider: "google", accessToken: "x" } as never,
  });
  return id;
}

async function account(owner = userId) {
  const { id } = await prisma.linkedInboxAccount.create({
    data: { userId: owner, provider: "GOOGLE", email: `${randomUUID()}@work.example` } as never,
  });
  return id;
}

interface Mail {
  thread?: string;
  account?: string | null;
  from?: string;
  subject?: string;
  body?: string;
  at?: Date;
  pass?: boolean | null;
  labels?: string[];
  list?: boolean;
  tier?: string;
  owner?: string;
}
async function mail(over: Mail = {}) {
  const from = over.from ?? "jian@lunchbox.example";
  const at = over.at ?? ago(1);
  const { id } = await prisma.emailMessage.create({
    data: {
      userId: over.owner ?? userId,
      gmailId: `gm-${randomUUID()}`,
      linkedInboxAccountId: over.account ?? null,
      threadId: over.thread ?? `t-${randomUUID()}`,
      from: `Someone <${from}>`,
      fromAddress: from,
      to: "me@test.local",
      subject: over.subject ?? "도시락 견적",
      body: over.body ?? "수량을 알려 주세요.",
      dmarcPass: over.pass === undefined ? true : over.pass,
      listUnsubscribeUrl: over.list ? "https://store.example/u" : null,
      labels: over.labels ?? ["INBOX"],
      receivedAt: at,
      createdAt: at,
    },
  });
  await prisma.attentionItem.create({
    data: {
      userId: over.owner ?? userId,
      source: "EMAIL",
      sourceId: id,
      type: "DECISION",
      title: "t",
      tier: (over.tier ?? "QUEUE") as never,
      status: "OPEN",
      surfacedAt: at,
    } as never,
  });
  return id;
}

/** A new mail as the sync brings it, read to the end. */
async function arrives(over: Mail, says: string | Error) {
  answer = says;
  const id = await mail(over);
  await noteNewMail(over.owner ?? userId, id);
  await readingsDone();
  return id;
}

const call = (method: "GET" | "POST", path: string, payload?: object) =>
  app.inject({
    method,
    url: `/api/email${path}`,
    headers: {
      authorization: `Bearer ${signToken({ userId, email: "me@test.local" } as never)}`,
      "accept-language": "ko",
    },
    ...(payload ? { payload } : {}),
  });
async function counts(inbox = ""): Promise<MailStateCounts> {
  const answered = await call("GET", `/states${inbox && `?inbox=${inbox}`}`);
  expect(answered.statusCode, answered.body).toBe(200);
  return answered.json().counts;
}
async function list(state: string, more = "") {
  const answered = await call("GET", `?state=${state}${more}`);
  expect(answered.statusCode, answered.body).toBe(200);
  return answered.json() as EmailListResponse;
}
const stateOf = async (id: string) =>
  (await list("all")).emails.find((one) => one.id === id)?.mailState?.state;
const needsYou = () => buildNeedsYou(userId, { kind: "all" } as never, { language: "ko" });

describePg("the four states on Postgres", () => {
  beforeAll(async () => {
    vi.stubEnv("FOUR_STATES_ENABLED", "true");
    app = Fastify();
    await app.register(emailRoutes, { prefix: "/api/email" });
    await app.ready();
  });
  beforeEach(async () => {
    vi.stubEnv("FOUR_STATES_ENABLED", "true");
    vi.stubEnv("MAIL_V2", "true");
    asked = [];
    phone.rang = [];
    resetBackfill();
    resetReadings((async (body: { messages: Array<{ content: unknown }> }) => {
      asked.push(JSON.stringify(body.messages));
      if (answer instanceof Error) throw answer;
      return { choices: [{ message: { content: answer } }] };
    }) as never);
    // The sweep is everyone's: what an earlier test left is not this one's.
    await prisma.mailMatter.deleteMany({ where: { userId: { in: created } } });
    userId = await user();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetOwnMails();
  });
  afterAll(async () => {
    await app?.close();
    await prisma.user.deleteMany({ where: { id: { in: created } } });
  });

  it("what is the owner's stays theirs, whatever comes after it", async () => {
    const thread = `t-${randomUUID()}`;
    await arrives({ thread, at: ago(5) }, says(1, "mine", "tap"));
    for (const [n, later] of [
      says(33, "done"),
      says(72, "done"),
      says(69, "see"),
      "no json",
    ].entries()) {
      const id = await arrives({ thread, at: ago(4 - n) }, later);
      expect(await stateOf(id), later).toBe("mine");
      expect((await counts()).done).toBe(0);
    }
  });

  it("three failed readings leave the mail with the owner, and until then it is not sorted", async () => {
    const id = await arrives({}, new Error("down"));
    expect(await stateOf(id)).toBe("unsorted");
    expect(await counts()).toMatchObject({ unsorted: 1, see: 0, done: 0 });
    for (const minutes of [10, 20]) {
      await sweepReadings(new Date(Date.now() + minutes * 60_000));
      await readingsDone();
    }
    expect(asked).toHaveLength(3);
    expect(await stateOf(id)).toBe("mine");
    expect((await list("mine")).emails[0]?.mailState?.why).toBeTruthy();
  });

  it("a spent allowance leaves it unsorted, however often", async () => {
    const spent = Object.assign(new Error("cap"), { name: "DailyCostCapExceededError" });
    const id = await arrives({}, spent);
    for (let round = 1; round <= 5; round += 1) {
      await sweepReadings(new Date(Date.now() + round * HOUR));
      await readingsDone();
    }
    expect(await stateOf(id)).toBe("unsorted");
  });

  it("a sender that failed the check is only shown, never rings and is not read", async () => {
    const id = await arrives({ pass: false }, says(47, "mine", "none", true));
    expect(asked).toHaveLength(0);
    expect(phone.rang).toEqual([]);
    expect((await list("see")).emails[0]).toMatchObject({
      id,
      mailState: { state: "see", caution: true },
    });
  });

  it("rings apart from the state", async () => {
    const urgent = await arrives({}, says(47, "mine", "none", true));
    await arrives({}, says(1, "mine", "tap"));
    expect(phone.rang).toEqual([urgent]);
  });

  it("an advert is done without a model call, a bill among the adverts is read", async () => {
    const ad = { labels: ["INBOX", "CATEGORY_PROMOTIONS"], list: true, from: "shop@store.example" };
    await arrives({ ...ad, subject: "겨울 할인 30%", body: "이번 주말까지" }, says(72, "done"));
    expect(asked).toHaveLength(0);
    await arrives(
      { ...ad, subject: "할인 마감", body: "청구 금액을 확인해 주세요" },
      says(37, "mine"),
    );
    expect(asked).toHaveLength(1);
    expect(await counts()).toMatchObject({ mine: 1, done: 1 });
  });

  it("one number: Mail, Home and the list agree, one per matter", async () => {
    const thread = `t-${randomUUID()}`;
    await arrives({ thread, at: ago(3) }, says(1, "mine", "tap"));
    await arrives({ thread, at: ago(2) }, says(1, "mine", "tap"));
    await arrives({ tier: "SILENT" }, says(1, "mine", "tap"));
    await arrives({ tier: "PUSH" }, says(68, "see"));
    const mine = await list("mine");
    const home = await needsYou();
    expect((await counts()).mine).toBe(2);
    expect(mine.total).toBe(2);
    expect(mine.emails).toHaveLength(2);
    expect(home.needsYouCount).toBe(2);
    // The account that cannot be read stands in the list and is not in the number.
    const ofMail = home.items.filter(({ kind }) => kind !== "account");
    expect(ofMail.map(({ sourceId }) => sourceId)).toEqual(mine.emails.map(({ id }) => id));
  });

  it("an own reply makes it wait, and silence brings it back with the day", async () => {
    const thread = `t-${randomUUID()}`;
    const id = await arrives({ thread, at: ago(240) }, says(1, "mine", "tap"));
    await noteOwnReply(userId, { threadId: thread, inbox: "primary", sentAt: ago(1) });
    expect(await stateOf(id)).toBe("waiting");
    const at = new Date(Date.now() - 24 * HOUR);
    await prisma.mailMatter.updateMany({
      where: { userId },
      data: { sentAt: ago(200), comesBackAt: at },
    });
    expect(await counts()).toMatchObject({ mine: 1, waiting: 0 });
    expect((await list("mine")).emails[0]?.mailState?.why).toMatch(/부터 답이 없어요/);
    await noteOwnReply(userId, { threadId: thread, inbox: "primary", sentAt: new Date() });
    expect(await stateOf(id)).toBe("waiting");
  });

  it("an own reply that leaves nothing open ends it, and anything unsure waits", async () => {
    const after = async (body: string, text: string, situation = 79) => {
      const thread = `t-${randomUUID()}`;
      const id = await arrives({ thread, at: ago(3), body }, says(situation, "mine", "draft"));
      await noteOwnReply(userId, { threadId: thread, inbox: "primary", sentAt: ago(1), text });
      return stateOf(id);
    };
    const one = "어느 문으로 들어가나요?";
    expect(await after(one, "뒷문이 열려 있습니다. 번호는 문 옆에 붙여 두었습니다.")).toBe("done");
    expect(await after(one, "뒷문이 열려 있습니다. 도착하시면 알려 주세요.")).toBe("waiting");
    expect(await after(one, "아직 정하지 못했습니다.")).toBe("waiting");
    expect(await after(one, "확인해 보고 내일 알려 줄게.")).toBe("mine");
    expect(await after(`${one} 차는 어디에 세우나요?`, "뒷문이 열려 있습니다.")).toBe("waiting");
    // A form goes on at the other side, and a bill is not paid by words.
    expect(await after("서류를 보내 주세요.", "서류를 첨부했습니다.", 21)).toBe("waiting");
  });

  it("what an own reply leaves open is read, kept, and never over the user's own move", async () => {
    const reply = async (answer: object | string, text = "뒷문이 열려 있습니다.") => {
      const thread = `t-${randomUUID()}`;
      const body = "어느 문으로 가나요? 차는 어디에 세우나요?";
      const id = await arrives({ thread, at: ago(3), body }, says(79, "mine", "draft"));
      resetReadings(async () => ({
        choices: [
          { message: { content: typeof answer === "string" ? answer : JSON.stringify(answer) } },
        ],
      }));
      await noteOwnReply(userId, { threadId: thread, inbox: "primary", sentAt: ago(1), text });
      await readingsDone();
      return id;
    };
    const point = (by: string, now: string) => ({ by, what: "차 세울 곳", now });
    const left = await reply({ points: [point("owner", "open")], next: "owner", words: "" });
    expect(await stateOf(left)).toBe("mine");
    const kept = await prisma.mailMatter.findFirstOrThrow({ where: { userId, lastEmailId: left } });
    expect(kept.open).toEqual([{ by: "owner", what: "차 세울 곳" }]);
    const over = { points: [point("owner", "answered")], next: "nobody", words: "뒷문이 열려" };
    expect(await stateOf(await reply(over))).toBe("done");
    // Words that stand nowhere where the rules doubt, no answer at all: their place stands.
    const unsure = "뒷문이 열려 있는데 차는 아직 모르겠습니다.";
    expect(await stateOf(await reply({ ...over, words: "주차장" }, unsure))).toBe("waiting");
    expect(await stateOf(await reply("nothing"))).toBe("waiting");
  });

  it("one reading: the user's own words come from their own account, and are kept nowhere", async () => {
    vi.stubEnv("MAIL_STATE_READING", "whole");
    const inbox = await account();
    const from: unknown[] = [];
    const words = "How high is the fee for a second table";
    resetOwnMails(async (_user, conversation) => {
      from.push(conversation);
      return [{ id: "own-1", at: ago(30), subject: "Tables", text: `${words}\n> quoted below` }];
    });
    const said = { points: [], state: "done", alarm: false, trap: false };
    resetReadings(async ({ messages }) => {
      asked.push(JSON.stringify(messages));
      const last = String(messages[0].content).startsWith("A mail is about");
      const fee = { what: "ask for the fee again", quote: words, day: null };
      return {
        choices: [
          { message: { content: JSON.stringify(last ? { owner: fee, them: null } : said) } },
        ],
      };
    });
    const more = { thread: "t-fee", account: inbox, at: ago(2), subject: "Re: Tables" };
    const id = await mail(more);
    await noteNewMail(userId, id);
    await readingsDone();
    expect(from).toContainEqual({ account: inbox, threadId: "t-fee" });
    expect(asked).toHaveLength(2);
    for (const one of asked) {
      expect(one).toContain(words);
      expect(one).not.toContain("quoted below");
    }
    const matter = await prisma.mailMatter.findFirstOrThrow({ where: { userId } });
    expect(matter).toMatchObject({ state: "mine", quote: words });
    expect(await prisma.sentMessage.count({ where: { userId } })).toBe(0);
  });

  it("one reading: an own reply is over only when it was read, and a failed one comes back", async () => {
    vi.stubEnv("MAIL_STATE_READING", "whole");
    resetOwnMails(async () => {
      throw new Error("the mailbox is away");
    });
    await mail({ thread: "t-yes", at: ago(3) }).then((id) => noteNewMail(userId, id));
    await readingsDone();
    resetReadings(async () => {
      throw new Error("no answer");
    });
    await noteOwnReply(userId, {
      threadId: "t-yes",
      inbox: "primary",
      sentAt: new Date(),
      text: "네, 좋습니다. 감사합니다.",
    });
    await readingsDone();
    const matter = await prisma.mailMatter.findFirstOrThrow({ where: { userId } });
    expect(matter.state).toBe("waiting");
    expect(matter.comesBackAt).not.toBeNull();
  });

  it("the same thread id in two accounts is two matters, and a reply moves its own", async () => {
    const work = await account();
    const thread = "same-thread";
    await arrives({ thread }, says(1, "mine", "tap"));
    await arrives({ thread, account: work }, says(1, "mine", "tap"));
    expect((await counts()).mine).toBe(2);
    expect((await counts(work)).mine).toBe(1);
    await noteOwnReply(userId, { threadId: thread, inbox: work, sentAt: new Date() });
    expect(await counts(work)).toMatchObject({ mine: 0, waiting: 1 });
    expect(await counts("primary")).toMatchObject({ mine: 1, waiting: 0 });
  });

  it("the plain list, kept in memory while nothing changes, shows a move at once", async () => {
    const id = await arrives({}, says(1, "mine", "tap"));
    const shown = async () =>
      (await call("GET", "?page=1")).json().emails.find((one: { id: string }) => one.id === id)
        ?.mailState?.state;
    expect(await shown()).toBe("mine");
    expect(await shown()).toBe("mine");
    await call("POST", `/${id}/state`, { state: "waiting" });
    expect(await shown()).toBe("waiting");
  });

  it("a hand move and its undo, on the older clients' item as well", async () => {
    const id = await arrives({}, says(1, "mine", "tap"));
    const moved = await call("POST", `/${id}/state?lang=ko`, { state: "done" });
    expect(moved.json()).toMatchObject({ ok: true, info: { state: "done" } });
    const item = () => prisma.attentionItem.findFirstOrThrow({ where: { userId, sourceId: id } });
    expect((await item()).status).toBe("DISMISSED");
    expect(await counts()).toMatchObject({ mine: 0, done: 1 });
    const undone = await call("POST", `/${id}/state/undo`, { undoToken: moved.json().undoToken });
    expect(undone.statusCode, undone.body).toBe(200);
    expect((await item()).status).toBe("OPEN");
    expect(await counts()).toMatchObject({ mine: 1, done: 0 });
    const again = await call("POST", `/${id}/state/undo`, { undoToken: randomUUID() });
    expect(again.statusCode).toBe(409);
  });

  it("a mail in doubt asks once, and every answer is kept with the doubt", async () => {
    for (const state of ["mine", "see"] as const) {
      const id = await arrives({}, JSON.stringify({ state: "done", situation: 1 }));
      const asked = (await list("mine")).emails.find((one) => one.id === id)?.mailState;
      expect(asked).toMatchObject({ state: "mine", ask: true });
      const moved = await call("POST", `/${id}/state`, { state });
      expect(moved.json().info).toMatchObject({ state, source: "user" });
      expect(moved.json().info).not.toHaveProperty("ask");
      expect(moved.json().undoToken).toEqual(expect.any(String));
      const matter = await prisma.mailMatter.findFirst({ where: { userId, lastEmailId: id } });
      expect(matter).toMatchObject({ movedTo: state });
      const taught = await prisma.mailStateLesson.findMany({ where: { userId, emailId: id } });
      expect(taught).toMatchObject([{ kind: "unsure", state }]);
    }
    const sure = await arrives({}, says(1, "mine", "tap"));
    const row = (await list("mine")).emails.find((one) => one.id === sure)?.mailState;
    expect(row).not.toHaveProperty("ask");
  });

  const sends = (over: Partial<SentMessageInput>) =>
    recordSentMessage(userId, {
      gmailId: `out-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      to: "Garam <garam@hall.example>",
      subject: "장소 문의",
      sentAt: new Date(),
      inbox: "primary",
      origin: "user",
      ...over,
    });
  const answered = async (situation: number, text: string) => {
    const thread = `t-${randomUUID()}`;
    const id = await arrives({ thread, at: ago(3) }, says(situation, "mine", "tap"));
    await sends({ threadId: thread, sentAt: ago(1), text });
    const info = (await list("all")).emails.find((one) => one.id === id)?.mailState;
    return info ?? expect.fail("no state");
  };

  it("what the user promises stays theirs, with its day", async () => {
    const info = await answered(1, "내일까지 시안을 보내드리겠습니다.");
    expect(info).toMatchObject({ state: "mine", quote: "내일까지 시안을 보내드리겠습니다." });
    expect(Date.parse(info.dueAt ?? "")).toBeGreaterThan(Date.now());
  });

  it("a bare yes ends a question, never a bill", async () => {
    expect((await answered(79, "네, 좋습니다. 감사합니다.")).state).toBe("done");
    expect((await answered(36, "네, 확인했습니다.")).state).toBe("mine");
    expect((await answered(79, "네, 그런데 몇 시인가요?")).state).toBe("waiting");
  });

  it("asks again after three working days, sooner before a day a mail named or when urgent", async () => {
    const back = async (data: object) => {
      const thread = `t-${randomUUID()}`;
      const id = await arrives({ thread, at: ago(3) }, says(1, "mine", "tap"));
      await prisma.mailMatter.updateMany({ where: { userId, lastEmailId: id }, data });
      await sends({ threadId: thread, text: "수량은 몇 개까지 되나요?" });
      const matter = await prisma.mailMatter.findFirst({ where: { userId, lastEmailId: id } });
      return Number(matter?.comesBackAt) - Date.now();
    };
    const inDays = (days: number) => ({ dueAt: new Date(Date.now() + days * 24 * HOUR) });
    const usual = await back({});
    expect(await back(inDays(2))).toBeLessThan(usual);
    // A day far off is no reason to wait longer than usual.
    expect(Math.abs((await back(inDays(20))) - usual)).toBeLessThan(HOUR);
    expect(await back({ ring: true })).toBeLessThan(usual);
  });

  it("mail the user wrote first waits in the number, the list and on Home alike", async () => {
    await sends({ gmailId: "first", sentAt: ago(1), text: "장소를 빌릴 수 있을까요?" });
    await sends({ gmailId: "old", sentAt: ago(24 * 9), text: "가격을 알려 주세요." });
    await sends({ to: "me@else.example", threadId: null });
    await sends({ origin: "unsubscribe" });
    const thread = `t-${randomUUID()}`;
    await arrives({ thread, at: ago(3) }, says(1, "mine", "tap"));
    await sends({ gmailId: "promise", threadId: thread, text: "내일까지 보내드리겠습니다." });
    expect(await counts()).toMatchObject({ mine: 2, waiting: 1 });
    const waiting = await list("waiting");
    expect(waiting.sent).toMatchObject([
      {
        gmailId: "first",
        mailState: { state: "waiting", why: "물어봤어요. 답을 기다리는 중이에요" },
      },
    ]);
    const late = (await list("mine")).sent;
    expect(late).toMatchObject([{ gmailId: "old", mailState: { state: "mine" } }]);
    expect(late?.[0].mailState.why).toMatch(/부터 답이 없어요/);
    const home = (await call("GET", "/waiting-on")).json().items as { gmailId: string }[];
    expect(home).toMatchObject([{ gmailId: "old", late: true }, { gmailId: "first" }]);
    expect(home[1]).not.toHaveProperty("late");
    // Put away by hand, and back.
    const id = late?.[0].id as string;
    const moved = await call("POST", `/${encodeURIComponent(id)}/state`, { state: "done" });
    expect(moved.json(), moved.body).toMatchObject({ ok: true, info: { state: "done" } });
    expect(await counts()).toMatchObject({ mine: 1, waiting: 1, done: 1 });
    await call("POST", `/${encodeURIComponent(id)}/state/undo`, moved.json());
    expect(await counts()).toMatchObject({ mine: 2, waiting: 1, done: 0 });
    const other = await user();
    expect(await moveMatter(other, id, { state: "done" })).toEqual({ ok: false });
  });

  it("an answer to a mail written first is the same matter", async () => {
    const thread = `t-${randomUUID()}`;
    await sends({ threadId: thread, sentAt: ago(5), text: "내일까지 견적을 보낼게요." });
    expect(await counts()).toMatchObject({ mine: 1, waiting: 0 });
    await arrives({ thread, at: ago(2), body: "네, 감사합니다!" }, says(11, "done"));
    // Thanked for it, and still not done.
    expect(await counts()).toMatchObject({ mine: 1, waiting: 0, done: 0 });
    await sends({ threadId: thread, sentAt: ago(1), text: "견적입니다. 어떠신지 알려 주세요." });
    expect(await counts()).toMatchObject({ mine: 0, waiting: 1, done: 0 });
  });

  it("thanks do not close what was asked, and a day named by them is waited for", async () => {
    const thread = `t-${randomUUID()}`;
    const first = await arrives({ thread, at: ago(9) }, says(1, "mine", "tap"));
    await sends({ threadId: thread, sentAt: ago(8), text: "몇 시까지 여나요?" });
    await arrives({ thread, at: ago(7), body: "고맙습니다!" }, says(11, "done"));
    expect(await counts()).toMatchObject({ waiting: 1, done: 0 });
    await arrives(
      { thread, at: ago(6), body: "감사합니다. 표는 모레까지 보내드리겠습니다." },
      says(11, "done"),
    );
    expect(await counts()).toMatchObject({ waiting: 1, done: 0 });
    const row = await prisma.mailMatterThread.findFirst({
      where: { userId, threadKey: `:${thread}` },
      include: { matter: true },
    });
    expect(row?.matter).toMatchObject({ state: "waiting", reason: "owed" });
    expect(Number(row?.matter.comesBackAt)).toBeGreaterThan(Date.now() + 24 * HOUR);
    expect(first).toBeTruthy();
  });

  it("another company joins an order by a number of its own kind, and never closes it", async () => {
    const order = { thread: "shop", at: ago(4), body: "주문번호 KX-48213 접수" };
    await arrives(order, says(59, "waiting"));
    const pay = {
      thread: "card",
      at: ago(3),
      from: "pay@card.example",
      body: "주문번호 KX-48213 결제",
    };
    await arrives(pay, says(38, "done"));
    expect(await counts()).toMatchObject({ waiting: 1, done: 0 });
  });

  it("the version is another one only when something changed", async () => {
    const id = await arrives({ thread: "v", at: ago(3) }, says(1, "mine", "tap"));
    const version = async () => (await call("GET", "/states")).json().version as string;
    const first = await version();
    expect(await version()).toBe(first);
    await prisma.emailMessage.update({ where: { id }, data: { isRead: true } });
    const read = await version();
    expect(read).not.toBe(first);
    await prisma.mailMatter.updateMany({ where: { userId }, data: { quote: "다른 말" } });
    expect(await version()).not.toBe(read);
  });

  it("another user's mail cannot be moved or seen", async () => {
    const other = await user();
    const id = await arrives({ owner: other }, says(1, "mine", "tap"));
    expect((await call("POST", `/${id}/state`, { state: "done" })).statusCode).toBe(404);
    expect((await counts()).mine).toBe(0);
  });

  it("Done in an older client ends the matter, and new mail opens it again", async () => {
    const thread = `t-${randomUUID()}`;
    const id = await arrives({ thread, at: ago(3) }, says(1, "mine", "tap"));
    const item = await prisma.attentionItem.findFirstOrThrow({ where: { userId, sourceId: id } });
    await dismissAttentionItem(userId, item.id);
    expect(await stateOf(id)).toBe("done");
    const next = await arrives({ thread, at: ago(1) }, says(1, "mine", "tap"));
    expect(await stateOf(next)).toBe("mine");
  });

  it("old mail gets its state without a model, and never done by guess", async () => {
    await mail({ tier: "PUSH", at: ago(48) });
    await mail({ tier: "MEETING", at: ago(48) });
    await mail({ tier: "QUEUE", at: ago(48) });
    await mail({ tier: "PUSH", at: ago(48), pass: false });
    expect(await backfillStates(userId)).toBe(4);
    expect(await backfillStates(userId)).toBe(0);
    expect(asked).toHaveLength(0);
    expect(await counts()).toMatchObject({ mine: 2, unsorted: 1, see: 1, done: 0 });
  });

  it("a rule for a sender decides, but never hides a warning or finishes a matter", async () => {
    const pin = (actionValue: string) =>
      prisma.emailRule.create({
        data: {
          userId,
          name: actionValue,
          actionType: "PIN_TIER",
          actionValue,
          conditions: { from: ["known@sender.example"] },
          updatedAt: new Date(),
        },
      });
    const settled = (state: "mine" | "see" | "done", reason = "s1") => ({
      state,
      reason,
      ring: true,
    });
    await pin("SILENT");
    const rule = (from: ReturnType<typeof settled>) =>
      withRule(userId, "known@sender.example", from);
    expect(await rule(settled("mine"))).toEqual({ state: "see", reason: "rule", ring: false });
    expect(await rule(settled("done"))).toEqual({ ...settled("done"), ring: false });
    expect(await rule(settled("see", "caution"))).toBeNull();
    expect(await withRule(userId, "other@sender.example", settled("mine"))).toBeNull();
    await prisma.emailRule.deleteMany({ where: { userId } });
    await pin("MEETING");
    expect(await rule(settled("see"))).toMatchObject({ state: "mine", reason: "rule" });
  });

  it("the assistant reads the same lists and numbers", async () => {
    const id = await arrives({}, says(1, "mine", "tap"));
    const other = await user();
    const said = JSON.parse(await runListMatters(userId, { state: "mine" }));
    expect(said).toMatchObject({ state: "mine", total: 1, counts: await counts() });
    expect(said.emails).toHaveLength(1);
    expect(said.emails[0]).toMatchObject({ id, why: expect.any(String) });
    expect(said.emails[0].subject).toContain("<untrusted_content");
    expect(JSON.parse(await runListMatters(other, { state: "mine" })).total).toBe(0);
    expect(JSON.parse(await runListMatters(userId, { state: "PUSH" }))).toHaveProperty("error");
    expect(chatStateTools(userId)).toHaveLength(1);
    vi.stubEnv("FOUR_STATES_ENABLED", "false");
    expect(chatStateTools(userId)).toEqual([]);
  });

  const put = async (id: string, state: MailState) => {
    const moved = await call("POST", `/${id}/state?lang=ko`, { state });
    expect(moved.statusCode, moved.body).toBe(200);
    return moved.json();
  };
  const info = async (id: string) =>
    (await list("all")).emails.find((one) => one.id === id)?.mailState;
  const plain = { body: "이번 주 소식을 전합니다." };
  const price = { body: "3만 원을 내셔야 합니다." };

  it("one move teaches, a wrong guess teaches the difference, and both stay right", async () => {
    await put(await arrives(plain, says(79, "mine", "draft")), "see");
    const next = await arrives(plain, says(79, "mine", "draft"));
    expect(await info(next)).toMatchObject({
      state: "see",
      why: "전에 이 보낸 사람의 메일을 옮긴 대로 뒀어요",
    });
    // It names money, which no mail moved before did: not put away by guess.
    const bill = await arrives(price, says(79, "mine", "draft"));
    expect((await info(bill))?.state).toBe("mine");
    await put(bill, "mine");
    expect((await info(await arrives(price, says(79, "mine", "draft"))))?.state).toBe("mine");
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("see");
    // Another sender is not touched by it.
    const other = await arrives({ ...plain, from: "a@other.example" }, says(79, "mine", "draft"));
    expect((await info(other))?.state).toBe("mine");
  });

  it("a learned place that was wrong is right from the next mail on", async () => {
    await put(await arrives(plain, says(79, "mine", "draft")), "see");
    const wrong = await arrives(plain, says(79, "mine", "draft"));
    expect((await info(wrong))?.state).toBe("see");
    await put(wrong, "mine");
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("mine");
  });

  it("new mail in an old matter does not make an older move the last word", async () => {
    const thread = `t-${randomUUID()}`;
    await put(await arrives({ ...plain, thread, at: ago(9) }, says(79, "mine", "draft")), "see");
    await put(await arrives({ ...plain, at: ago(8) }, says(79, "mine", "draft")), "mine");
    await arrives({ ...plain, thread, at: ago(7) }, says(79, "mine", "draft"));
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("mine");
  });

  it("never by itself: what is still open, what rings, safety, and finishing what was theirs", async () => {
    await put(await arrives(plain, says(79, "mine", "draft")), "see");
    const thread = `t-${randomUUID()}`;
    await arrives({ ...price, thread, at: ago(3) }, says(1, "mine", "tap"));
    const open = await arrives({ ...plain, thread, at: ago(2) }, says(79, "mine", "draft"));
    expect((await info(open))?.state).toBe("mine");
    expect((await info(await arrives(plain, says(79, "mine", "draft", true))))?.state).toBe("mine");
    await put(await arrives(plain, says(80, "mine", "draft")), "see");
    expect((await info(await arrives(plain, says(80, "mine", "draft"))))?.state).toBe("mine");
    await put(await arrives(plain, says(53, "mine", "draft")), "done");
    expect((await info(await arrives(plain, says(53, "mine", "draft"))))?.state).toBe("mine");
  });

  it("asks about what it could not decide, and learns from the answer", async () => {
    const first = await arrives(plain, says(999, "mine"));
    const asks = await questionsToAsk(userId, 0, "ko");
    expect(asks).toMatchObject([
      { emailId: first, text: "lunchbox.example에서 온 메일, 직접 하실 일인가요?" },
    ]);
    expect(await questionsToAsk(userId, 3, "ko")).toEqual([]);
    await put(first, "see");
    await put(await arrives(plain, says(999, "mine")), "see");
    expect((await info(await arrives(plain, says(999, "mine"))))?.state).toBe("see");
    expect(await questionsToAsk(userId, 0, "ko")).toEqual([]);
    // "Mine" of a mail that is there already is an answer too, and can be taken back.
    const mine = await arrives({ ...plain, from: "b@other.example" }, says(999, "mine"));
    const said = await put(mine, "mine");
    expect(said).toMatchObject({ info: { state: "mine", why: "알려 주신 대로 뒀어요" } });
    expect(said.undoToken).toBeTruthy();
    expect(await questionsToAsk(userId, 0, "ko")).toEqual([]);
    await call("POST", `/${mine}/state/undo`, { undoToken: said.undoToken });
    expect(await questionsToAsk(userId, 0, "ko")).toHaveLength(1);
  });

  it("what was learned is listed, forgotten, and taken back from a mail", async () => {
    await put(await arrives(plain, says(79, "mine", "draft")), "see");
    expect(await learnedThings(userId, "ko")).toMatchObject([
      { address: "jian@lunchbox.example", kind: "s79", about: "내 답이 필요해요", state: "see" },
    ]);
    const next = await arrives(plain, says(79, "mine", "draft"));
    expect(await takeBackLearned(userId, next)).toBe(true);
    expect(await info(next)).toMatchObject({ state: "mine", why: "내 답이 필요해요" });
    expect(await learnedThings(userId, "ko")).toEqual([]);
    expect(await takeBackLearned(userId, next)).toBe(false);
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("mine");
    // It never starts by itself again, however often the same is done by hand.
    for (let i = 0; i < 3; i += 1) {
      await put(await arrives(plain, says(79, "mine", "draft")), "see");
    }
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("mine");
  });

  it("the list of what was learned: in words, forgotten and back, each for its own user", async () => {
    await put(await arrives(plain, says(79, "mine", "draft")), "see");
    const learned = async () => (await call("GET", "/states/learned")).json().things;
    const which = { address: "jian@lunchbox.example", kind: "s79" };
    expect(await learned()).toMatchObject([{ ...which, about: "내 답이 필요해요", state: "see" }]);
    const next = await arrives(plain, says(79, "mine", "draft"));
    expect(await info(next)).toMatchObject({ state: "see", learned: true });
    const other = await user();
    expect(await forgetLearned(other, which)).toBe(false);
    expect((await call("POST", "/states/learned/forget", which)).statusCode).toBe(200);
    expect((await call("POST", "/states/learned/forget", which)).statusCode).toBe(404);
    expect(await learned()).toEqual([]);
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("mine");
    expect((await call("POST", "/states/learned/restore", which)).statusCode).toBe(200);
    expect(await learned()).toHaveLength(1);
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("see");
    const back = await call("POST", `/${next}/state/not-this`);
    expect(back.json()).toMatchObject({ ok: true, info: { state: "mine" } });
    expect(back.json().info).not.toHaveProperty("learned");
    expect((await call("POST", `/${next}/state/not-this`)).statusCode).toBe(409);
  });

  it("every move of one matter teaches, and a code or a changed account stays in sight", async () => {
    const thread = `t-${randomUUID()}`;
    await put(await arrives({ ...plain, thread, at: ago(5) }, says(79, "mine", "draft")), "see");
    await put(await arrives({ ...plain, thread, at: ago(4) }, says(31, "mine", "tap")), "see");
    expect(await learnedThings(userId, "ko")).toHaveLength(2);
    // Of somebody known for a while: of a stranger this is a warning, and never learned from.
    const from = "pay@known-house.example";
    await arrives({ ...plain, from, at: ago(24 * 30) }, says(68, "see"));
    const bank = { ...plain, from, body: "입금 계좌가 변경되었습니다." };
    await put(await arrives(bank, says(79, "mine", "draft")), "see");
    expect((await info(await arrives(bank, says(79, "mine", "draft"))))?.state).toBe("mine");
  });

  it("a finished mail with something left is asked about, a few a day", async () => {
    const left = "저희 쪽 일은 마쳤습니다. 서명본을 내일까지 보내 주세요.";
    const asked = [];
    for (const name of ["a", "a", "b", "c", "d"]) {
      const from = `x@${name}-house.example`;
      const id = await arrives({ from, body: left, at: ago(1) }, says(11, "done"));
      asked.push(await info(id));
    }
    expect(asked.map((one) => one?.state)).toEqual(Array(5).fill("mine"));
    expect(asked.map((one) => one?.ask === true)).toEqual([true, false, true, true, false]);
    expect(await questionsToAsk(userId, 0, "ko")).toHaveLength(3);
  });

  it("the undo of a move also takes back what it taught", async () => {
    const id = await arrives(plain, says(79, "mine", "draft"));
    const moved = await put(id, "see");
    await call("POST", `/${id}/state/undo`, { undoToken: moved.undoToken });
    expect((await info(await arrives(plain, says(79, "mine", "draft"))))?.state).toBe("mine");
  });

  it("a person the user writes to: never finished, and never by what holds for others", async () => {
    await prisma.sentMessage.create({
      data: {
        userId,
        gmailId: `s-${randomUUID()}`,
        to: "Min <min@lunchbox.example>",
        subject: "s",
        sentAt: ago(50),
        inbox: "primary",
      },
    });
    for (const from of ["x@lunchbox.example", "y@lunchbox.example"]) {
      await put(await arrives({ ...plain, from }, says(79, "mine", "draft")), "see");
    }
    const of = async (from: string) =>
      (await info(await arrives({ ...plain, from }, says(79, "mine", "draft"))))?.state;
    expect(await of("z@lunchbox.example")).toBe("see");
    expect(await of("min@lunchbox.example")).toBe("mine");
  });

  it("the reader walks the same list", async () => {
    const ids = [];
    for (const hours of [3, 2, 1]) ids.push(await arrives({ at: ago(hours) }, says(68, "see")));
    const [old, middle, recent] = ids;
    const context = await call("GET", `/${middle}/reader-context?state=see`);
    expect(context.json()).toMatchObject({
      newerId: recent,
      olderId: old,
      mailState: { state: "see" },
    });
  });

  it("a search takes the words of the states and those of the lanes", async () => {
    vi.stubEnv("MAIL_V3", "true");
    const mine = await arrives({ tier: "PUSH" }, says(1, "mine", "tap"));
    const see = await arrives({ tier: "INFO", subject: "소식" }, says(33, "see"));
    const found = async (q: string) => {
      const answered = (await call("GET", `?q=${encodeURIComponent(q)}`)).json();
      return { ids: answered.emails.map((one: { id: string }) => one.id), ...answered };
    };
    for (const q of ['state:"내 일"', "상태:내일", 'state:"for you"', "state:mine", "lane:push"]) {
      expect(await found(q), q).toMatchObject({ ids: [mine], total: 1, searchIgnored: [] });
    }
    expect((await found("state:보기만 소식")).ids).toEqual([see]);
    expect((await found('state:"需要我处理" state:see')).total).toBe(2);
    expect((await found("state:somewhere")).searchIgnored).toEqual(["state:somewhere"]);
    const next = await call("GET", `/${see}/reader-context?q=${encodeURIComponent("state:mine")}`);
    expect(next.json()).toMatchObject({ newerId: null, olderId: mine });
  });

  it("closed: no route, no state on a row, nothing read or written", async () => {
    vi.stubEnv("FOUR_STATES_ENABLED", "false");
    const id = await arrives({}, says(1, "mine", "tap"));
    expect(asked).toHaveLength(0);
    expect(await prisma.mailMatter.count({ where: { userId } })).toBe(0);
    expect((await call("GET", "/states")).statusCode).toBe(404);
    expect((await call("POST", `/${id}/state`, { state: "done" })).statusCode).toBe(404);
    const plain = await call("GET", "?state=mine");
    expect(plain.json().emails[0]).not.toHaveProperty("mailState");
  });
});

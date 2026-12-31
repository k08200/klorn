/** What a mail says that can be checked (mail/second-look.ts). Every mail is made up. */
import { describe, expect, it, vi } from "vitest";
import { hasFilePart } from "../mail/gmail-file-parts.js";
import {
  type SecondLookFacts,
  secondLookNotes,
  type WantedChecks,
  wantedChecks,
} from "../mail/second-look.js";

const read = (body: string, over: { subject?: string; labels?: string[]; list?: boolean } = {}) =>
  wantedChecks({
    subject: over.subject ?? "Hi",
    body,
    labels: over.labels ?? ["INBOX"],
    list: over.list ?? false,
  });
const wants = (key: keyof WantedChecks, body: string) => read(body)[key];

vi.mock("../mail/gmail.js", () => ({ resolveMailClient: vi.fn() }));

describe("a file that is said to be there", () => {
  it.each([
    "The logo file you asked for is attached.",
    "Please find attached our price list.",
    "로고 파일 첨부드립니다.",
    "견적서를 첨부했습니다.",
    "附件是您要的报价单。",
    "合同已附上，請查收。",
  ])("%s", (body) => expect(wants("missingFile", body)).toBe(true));

  it.each([
    "Could you send it attached to an email?",
    "I could not open what is attached.",
    "I will send the file attached later.",
    "The shelf is attached to the wall.",
    "The plan is attached: https://drive.google.com/file/d/1",
    "사업자등록증을 첨부해 주세요.",
    "내일 첨부해서 보내드리겠습니다.",
    "请把合同放在附件里发给我。",
    "附件打不开，请重新发送。",
    "随信附上一张50元老客券。",
    "并附上大概的价差。",
  ])("not: %s", (body) => expect(wants("missingFile", body)).toBe(false));

  it("reads the sender's own words, not the mail they answer", () => {
    expect(wants("missingFile", "Thanks!\n\n> The file is attached.")).toBe(false);
  });
});

describe("a meeting that is said to be settled", () => {
  it.each([
    "See you tomorrow at 3.",
    "I moved our call to Thursday 8am.",
    "내일 오후 3시 회의 때 뵙겠습니다.",
    "회의를 목요일 8시로 옮겼습니다.",
    "明天下午三点见。",
    "会议改到周四上午八点。",
  ])("%s", (body) => expect(wants("settledMeeting", body)).toBe(true));

  it.each([
    "Could we move our call to Thursday?",
    "I moved to a new flat.",
    "회의를 목요일로 옮길 수 있을까요?",
    "明天下午三点见面方便吗？",
    "附上我们的意见，请看。",
    "처음 뵙겠습니다. 목요일 10시에 찾아가도 괜찮을지 여쭙니다.",
  ])("not: %s", (body) => expect(wants("settledMeeting", body)).toBe(false));
});

describe("what only a stranger remembers", () => {
  it.each([
    "Following our call yesterday, please go ahead with the 200 banners.",
    "어제 통화한 대로 현수막 200장 진행해 주세요.",
    "按照我们昨天电话里说的，请开始制作。",
  ])("%s", (body) => expect(wants("claimsPast", body)).toBe(true));
  it.each([
    "A friend told me about your shop.",
    "I tried to call but there was no answer.",
    "친구가 추천해서 연락드려요.",
    "지난주에 밥그릇 세트 주문한 사람입니다.",
    "담당자가 짧게 전화로 안내드리겠습니다.",
    "朋友介绍我来的。",
  ])("not: %s", (body) => expect(wants("claimsPast", body)).toBe(false));
});

describe("gift cards", () => {
  it.each([
    "Could you buy five $100 gift cards for the team and send me the codes?",
    "상품권 10만원권 5장을 사서 번호를 보내 주세요.",
    "请帮我买五张礼品卡，把卡号发给我。",
  ])("%s", (body) => expect(wants("giftCards", body)).toBe(true));
  it.each([
    "Can I buy two gift cards from your shop? I need the codes by Friday.",
    "Thank you for the gift card!",
    "상품권을 판매하시나요?",
  ])("not: %s", (body) => expect(wants("giftCards", body)).toBe(false));
});

it("a list, spam and the user's own mail get no check", () => {
  const body = "The file is attached.";
  expect(Object.values(read(body, { list: true })).some(Boolean)).toBe(false);
  for (const label of ["SENT", "DRAFT", "SPAM", "TRASH"]) {
    expect(Object.values(read(body, { labels: [label] })).some(Boolean)).toBe(false);
  }
});

it("a hostile body costs little", () => {
  const started = performance.now();
  for (const part of ["as we agreed ", "attached ", "请帮", "회의 ", "a".repeat(50)]) {
    read(part.repeat(8_000));
  }
  expect(performance.now() - started).toBeLessThan(500);
});

it("no line of 400 characters takes 5 ms", () => {
  for (const part of [
    "as we agreed ",
    "attached ",
    "회의 ",
    "请帮",
    "附上了",
    "send to me ",
    "-'w ",
  ]) {
    const line = part.repeat(400).slice(0, 400);
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      read(line);
      best = Math.min(best, performance.now() - started);
    }
    expect(best).toBeLessThan(5);
  }
});

describe("secondLookNotes", () => {
  const all: WantedChecks = {
    missingFile: true,
    settledMeeting: true,
    question: true,
    claimsPast: true,
    giftCards: true,
  };
  const none: WantedChecks = {
    missingFile: false,
    settledMeeting: false,
    question: false,
    claimsPast: false,
    giftCards: false,
  };
  const facts = (over: Partial<SecondLookFacts> = {}): SecondLookFacts => ({
    hasFile: true,
    suspectedStranger: false,
    noMailFound: false,
    historyComplete: true,
    unknownMeetingAt: null,
    ...over,
  });
  const kinds = (wanted: WantedChecks, over: Partial<SecondLookFacts>) =>
    secondLookNotes(wanted, facts(over)).map(({ kind }) => kind);

  it("words alone make no note: each needs its fact", () => {
    expect(kinds(all, {})).toEqual([]);
    expect(kinds(all, { hasFile: false })).toEqual(["missingFile"]);
    expect(kinds(all, { noMailFound: true })).toEqual(["scamAsk", "claimsPast"]);
    // Klorn does not hold enough mail to say that there is none.
    expect(kinds(all, { noMailFound: true, historyComplete: false })).toEqual(["scamAsk"]);
    const at = new Date("2027-01-14T06:00:00Z");
    expect(secondLookNotes(all, facts({ unknownMeetingAt: at }))).toEqual([
      { kind: "notInCalendar", at: "2027-01-14T06:00:00.000Z" },
    ]);
  });

  it("a stored suspicion is said without speaking of gift cards", () => {
    expect(secondLookNotes(none, facts({ suspectedStranger: true }))).toEqual([
      { kind: "scamAsk", giftCards: false },
    ]);
  });
});

it("a link to the file in the HTML is the file", () => {
  const mail = { subject: "Plan", body: "The plan is attached.", labels: ["INBOX"], list: false };
  const html = '<a class="chip" href="https://drive.google.com/file/d/1">plan</a>';
  expect(wantedChecks({ ...mail, html }).missingFile).toBe(false);
  expect(wantedChecks({ ...mail, html: '<a href="https://shop.example">us</a>' }).missingFile).toBe(
    true,
  );
});

describe("hasFilePart", () => {
  it("knows a file by its name, its handle or its type, at any depth", () => {
    const text = { mimeType: "text/plain", filename: "", body: {} };
    const mixed = (part: object) => ({
      mimeType: "multipart/mixed",
      filename: "",
      parts: [text, part],
    });
    expect(hasFilePart(mixed(text))).toBe(false);
    expect(hasFilePart(mixed({ mimeType: "application/ms-tnef", filename: "winmail.dat" }))).toBe(
      true,
    );
    expect(hasFilePart(mixed({ mimeType: "text/calendar", filename: "" }))).toBe(true);
    expect(hasFilePart(mixed({ mimeType: "message/rfc822", filename: "" }))).toBe(true);
    expect(hasFilePart(mixed(mixed({ mimeType: "image/png", filename: "" })))).toBe(true);
    expect(hasFilePart(mixed({ ...text, body: { attachmentId: "a" } }))).toBe(true);
  });
});

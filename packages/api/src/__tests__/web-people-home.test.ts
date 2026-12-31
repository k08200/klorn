/**
 * The People home's model (packages/web/src/lib/people-home.ts): the web package
 * has no unit runner, so its pure half is pinned here.
 */
import type { NeedsYouItem, WaitingOnItemWire } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { weekEndReminder } from "../../../web/src/app/email/_v2/reminders.js";
import {
  changeStep,
  deadlineWords,
  faceLetters,
  fileKind,
  filePreview,
  headline,
  isPersonMail,
  letterParagraphs,
  mailbox,
  mailLanguage,
  markRuns,
  nextWaiting,
  otherNeeds,
  peopleAwaited,
  peopleHomeOn,
  peopleWaiting,
  recipients,
  replySubject,
  selectedPerson,
  splitLead,
  stillWaiting,
  subjectTopic,
  whenWords,
  withHeld,
} from "../../../web/src/lib/people-home.js";

const clock = { now: new Date("2026-12-23T03:00:00Z"), timeZone: "Asia/Seoul" }; // 12:00
const item = (over: Partial<NeedsYouItem>): NeedsYouItem =>
  ({
    id: over.sourceId ?? "x",
    kind: "pushMail",
    sourceId: "x",
    title: "T",
    why: "W",
    from: "A <a@x.com>",
    at: "2026-12-23T00:00:00Z",
    inboxAccountId: null,
    inboxLabel: null,
    overdue: false,
    ...over,
  }) as NeedsYouItem;

describe("the mail table", () => {
  const v3 = (due: string | null, dueBucket: string | null = "thisWeek") => ({ due, dueBucket });
  const known = {
    waiting: peopleWaiting(
      [item({ sourceId: "1" }), item({ sourceId: "2", from: "B <b@x.com>" })],
      [{ emailId: "1", dueAt: "2026-12-23T09:00:00Z", dueBucket: "today" }],
      clock,
    ),
    deadlines: [
      { emailId: "3", dueAt: "2026-12-26T03:00:00Z", dueBucket: "thisWeek" as const },
      { emailId: "4", dueAt: "2026-12-20T03:00:00Z", dueBucket: "overdue" as const },
    ],
  };
  const words = (id: string, mail?: ReturnType<typeof v3>) =>
    deadlineWords({ id, v3: mail }, known, "en", clock);
  it("says the same deadline as the strip; red is today's or a missed one", () => {
    expect(words("1", v3("2026-12-30T00:00:00Z"))?.urgent).toBe(true);
    expect(words("3")?.urgent).toBe(false);
    expect(words("4")?.urgent).toBe(true);
    expect(words("5", v3("2026-12-27T00:00:00Z"))?.urgent).toBe(false);
  });
  it("never puts the day it came in the deadline's place", () => {
    expect(words("2")).toBeNull();
    expect(words("5")).toBeNull();
    expect(words("5", v3(null))).toBeNull();
    // No bucket: the server keeps deadlines out of the list for this user.
    expect(words("5", v3("2026-12-27T00:00:00Z", null))).toBeNull();
  });
  it("gives a face to people, not to lists and machines", () => {
    const mail = (address: string, more: object = {}) =>
      isPersonMail({ from: `N <${address}>`, senderEmail: address, labels: [], ...more });
    for (const a of ["kim@x.com", "newsom@x.com", "hello@x.com", "alerta.kim@x.com"]) {
      expect(mail(a), a).toBe(true);
    }
    for (const a of ["no-reply@x.com", "noreply+1@x.com", "donotreply@x.com", "News@x.com"]) {
      expect(mail(a), a).toBe(false);
    }
    expect(mail("kim@x.com", { unsubscribable: true })).toBe(false);
    expect(mail("kim@x.com", { labels: ["CATEGORY_PROMOTIONS"] })).toBe(false);
    expect(isPersonMail({ from: "N <noreply@x.com>", senderEmail: null, labels: [] })).toBe(false);
  });
});

describe("people", () => {
  it("is on only on top of SHELL_V3", () => {
    expect(peopleHomeOn({ peopleHome: true, shellV3: true, unifiedHome: true })).toBe(true);
    expect(peopleHomeOn({ peopleHome: true, shellV3: false, unifiedHome: true })).toBe(false);
    expect(peopleHomeOn({ shellV3: true, unifiedHome: true })).toBe(false);
    expect(peopleHomeOn(null)).toBe(false);
  });
  it("reads a mailbox header", () => {
    expect(mailbox('"Kim, Ha" <Ha@X.com>')).toEqual({ name: "Kim, Ha", address: "ha@x.com" });
    expect(mailbox("a@x.com")).toEqual({ name: "a@x.com", address: "a@x.com" });
  });
  it("a quote request comes back after an answer that was not the quote; other mail does not", () => {
    const quote = item({ sourceId: "q", kind: "replyDeadline", quoteStatus: "awaitingQuote" });
    const push = item({ sourceId: "p" });
    const ids = (left: Array<[string, number]>, readAt: number) =>
      stillWaiting([quote, push], new Set(["q", "p"]), new Map(left), readAt).map(
        (i) => i.sourceId,
      );
    // Put off, or answered and still held back: gone.
    expect(ids([], 100)).toEqual([]);
    // The list on screen is older than the answer.
    expect(ids([["q", 50]], 40)).toEqual([]);
    expect(
      ids(
        [
          ["q", 50],
          ["p", 50],
        ],
        100,
      ),
    ).toEqual(["q"]);
    // A server that does not say what is owed: the answer stands.
    const silent = item({ sourceId: "q", kind: "replyDeadline" });
    expect(stillWaiting([silent], new Set(["q"]), new Map([["q", 50]]), 100)).toEqual([]);
    expect(peopleWaiting([quote, push], [], clock)[0].mails.map((m) => m.quoteOwed)).toEqual([
      true,
      undefined,
    ]);
  });
  it("one face per person; today's deadline first, the rest in the server's order", () => {
    const people = peopleWaiting(
      [
        item({ sourceId: "1" }),
        item({ sourceId: "2", from: "B <b@x.com>" }),
        item({ sourceId: "3", from: "a@X.com" }),
        item({ sourceId: "4", from: "C <c@x.com>" }),
        item({ sourceId: "5", kind: "approval", from: undefined }),
      ],
      [{ emailId: "4", dueAt: "2026-12-23T09:00:00Z", dueBucket: "today" }],
      clock,
    );
    expect(people.map((p) => p.name)).toEqual(["C", "A", "B"]);
    expect(people[1].mails.map((m) => m.emailId)).toEqual(["1", "3"]);
    expect(selectedPerson(people, "me:b@x.com")?.name).toBe("B");
    expect(selectedPerson(people, "gone")?.name).toBe("C");
    expect(nextWaiting(people, "me:b@x.com")?.name).toBe("C");
    expect(nextWaiting(people.slice(0, 1), "me:c@x.com")).toBeNull();
  });
  it("a QUEUE mail of the user's own gets a face below the urgent ones, whatever its date", () => {
    const people = peopleWaiting(
      [
        item({ sourceId: "1" }),
        item({ sourceId: "2", kind: "queueMail", tier: "QUEUE", from: "Q <q@x.com>" }),
      ],
      [{ emailId: "2", dueAt: "2026-12-23T09:00:00Z", dueBucket: "today" }],
      clock,
    );
    expect(people.map((p) => p.name)).toEqual(["A", "Q"]);
    expect(people[1].mails[0].notice).toBeUndefined();
    const [notice] = peopleWaiting([item({ kind: "queueMail", primaryAction: "open" })], [], clock);
    expect(notice.mails[0].notice).toBe(true);
    const say = (list: typeof people) =>
      headline(
        { loading: false, failed: false, incomplete: false, people: list, others: 0 },
        clock,
        "en",
      ).key;
    expect(say([people[0], notice])).toBe("peopleHome.headline.turn");
    expect(say([people[0]])).toBe("peopleHome.headline.waiting.one");
    expect(people[1].mails[0]).toMatchObject({ tier: "QUEUE", dueAt: "2026-12-23T09:00:00Z" });
  });
  it("counts what is not a person", () => {
    expect(otherNeeds([item({ kind: "approval" }), item({ kind: "account" }), item({})])).toEqual({
      approvals: 1,
      accounts: 1,
    });
  });
  it("puts a group mail on its first recipient, whole", () => {
    expect(recipients('"Kim, Ha" <ha@x.com>, b@x.com,')).toEqual([
      '"Kim, Ha" <ha@x.com>',
      "b@x.com",
    ]);
    const [person] = peopleAwaited([
      { gmailId: "1", to: "a@x.com, Lee <b@x.com>" } as WaitingOnItemWire,
    ]);
    expect(person).toMatchObject({ name: "a@x.com", address: "a@x.com" });
  });
  it("keeps the mail being answered when the lists drop or reorder it", () => {
    const [a] = peopleWaiting([item({ sourceId: "1" }), item({ sourceId: "2" })], [], clock);
    const [now] = peopleWaiting([item({ sourceId: "3" })], [], clock);
    const held = { person: a, id: "2" };
    // Gone from the list: only the mail being answered stays.
    const alone = withHeld(null, held);
    expect(alone.side === "me" && alone.mails.map((m) => m.emailId)).toEqual(["2"]);
    expect(withHeld(a, held)).toBe(a);
    const merged = withHeld(now, held);
    expect(merged.side === "me" && merged.mails.map((m) => m.emailId)).toEqual(["3", "2"]);
  });
  it("reads the language of a mail", () => {
    expect(mailLanguage("Re: 견적 요청")).toBe("ko");
    expect(mailLanguage("报价单")).toBe("zh");
    expect(mailLanguage("お見積り 依頼")).toBe("en");
    expect(mailLanguage("Quote")).toBe("en");
  });
  it("groups the people the user waits for", () => {
    const sent = (gmailId: string, to: string) => ({ gmailId, to }) as WaitingOnItemWire;
    const people = peopleAwaited([sent("1", "A <a@x.com>"), sent("2", "a@x.com"), sent("3", "")]);
    expect(people).toHaveLength(1);
    expect(people[0].sent).toHaveLength(2);
  });
});

describe("words", () => {
  const when = (over: object) =>
    whenWords({ dueAt: null, overdue: false, receivedAt: null, ...over }, "en-US", clock);
  it("reads dates in the user's zone", () => {
    expect(when({ dueAt: "2026-12-23T09:00:00Z" })).toMatchObject({
      key: "peopleHome.when.dueToday",
      urgent: true,
    });
    // "by Friday" is stored as the day's last minute: no time was given.
    expect(when({ dueAt: "2026-12-23T14:59:59Z" })?.key).toBe("peopleHome.when.dueTodayOnly");
    // The mail gives no hour ("right now"): only the day is said.
    expect(when({ dueAt: "2026-12-23T09:00:00Z", dueTimeKnown: false })?.key).toBe(
      "peopleHome.when.dueTodayOnly",
    );
    expect(when({ dueAt: "2026-12-23T16:00:00Z" })?.key).toBe("peopleHome.when.dueTomorrow");
    expect(when({ dueAt: "2026-12-22T09:00:00Z" })?.key).toBe("peopleHome.when.overdue");
    expect(when({ receivedAt: "2026-12-22T14:00:00Z" })?.key).toBe("peopleHome.when.yesterday");
    expect(when({ receivedAt: "nope" })).toBeNull();
    expect(when({})).toBeNull();
  });
  it("never claims nobody waits when it does not know", () => {
    const base = { loading: false, failed: false, incomplete: false, people: [], others: 0 };
    expect(headline(base, clock, "en").key).toBe("peopleHome.headline.none");
    expect(headline({ ...base, incomplete: true }, clock, "en").key).toBe(
      "peopleHome.headline.unknown",
    );
    expect(headline({ ...base, loading: true }, clock, "en").key).toBe(
      "peopleHome.headline.loading",
    );
    expect(headline({ ...base, others: 2 }, clock, "en")).toEqual({
      key: "peopleHome.headline.check",
      count: "2",
    });
    const people = peopleWaiting([item({ sourceId: "1", overdue: true })], [], clock);
    expect(headline({ ...base, people }, clock, "en").key).toBe("peopleHome.headline.due.one");
  });
  it("draws letters for a face", () => {
    expect(faceLetters("김하늘", true)).toBe("하늘");
    expect(faceLetters("김하늘", false)).toBe("김");
    expect(faceLetters("Ari Mills", true)).toBe("AM");
    expect(faceLetters("no-reply@x.com", true)).toBe("NR");
    expect(faceLetters("...", true)).toBe("@");
  });
  it("prefixes a subject once", () => {
    expect(replySubject("Hi")).toBe("Re: Hi");
    expect(replySubject("RE: Hi")).toBe("RE: Hi");
  });
});

describe("the mail", () => {
  it("leaves the quoted thread out and says so", () => {
    const body = "Hello\n\nSecond\n\nOn Mon, Dec 1, 2026 at 9:00, Kim wrote:\n> old";
    expect(letterParagraphs(body)).toEqual({ paragraphs: ["Hello", "Second"], cut: true });
    expect(letterParagraphs("One").cut).toBe(false);
    expect(letterParagraphs("x".repeat(5_000)).cut).toBe(true);
  });
  it("marks quotes across line breaks, and treats them as text", () => {
    const runs = markRuns("Pay in 45\ndays (net).", ["45 days", "(net)"]);
    expect(runs.filter((r) => r.marked).map((r) => r.text)).toEqual(["45\ndays", "(net)"]);
    expect(runs.map((r) => r.text).join("")).toBe("Pay in 45\ndays (net).");
    expect(markRuns("a", [])).toEqual([{ at: 0, text: "a", marked: false }]);
  });
  it("counts a step only between two amounts in one unit", () => {
    expect(changeStep("30일", "45일")).toEqual({ by: "15일", more: true });
    expect(changeStep("$1,200", "$900")).toEqual({ by: "$300", more: false });
    expect(changeStep("3시", "5시")).toBeNull();
    expect(changeStep("30일", "2달")).toBeNull();
    expect(changeStep("12/3", "12/5")).toBeNull();
  });
});

it("a reply deadline without an hour says only the day", () => {
  const clock = { now: new Date("2026-12-23T03:00:00Z"), timeZone: "Asia/Seoul" };
  const reply = item({ kind: "replyDeadline", at: "2026-12-23T03:30:00Z", dueTimeKnown: false });
  const [person] = peopleWaiting([reply], [], clock);
  expect(whenWords(person.mails[0], "en-US", clock)?.key).toBe("peopleHome.when.dueTodayOnly");
});

describe("what a mail is about, from its subject", () => {
  it("keeps the matter and drops the asking around it", () => {
    const cases: [string, string][] = [
      ["계약서 수정안 확인 부탁드립니다", "계약서 수정안"],
      ["Re: 계약서 수정본, 오늘 확인 가능할까요?", "계약서 수정본"],
      ["면접 가능 시간 회신 요청", "면접 가능 시간"],
      ["[외부] 명함 견적 문의드립니다", "명함 견적"],
      ["견적서 요청드립니다", "견적서"],
      ["사진을 보내드립니다", "사진"],
      ["커피챗 제안드립니다", "커피챗"],
      ["Contract: 30 or 45 days?", "Contract"],
      ["Fwd: Question about pricing", "Pricing"],
      ["Budget numbers for Q1", "Budget numbers"],
    ];
    for (const [subject, topic] of cases) expect(subjectTopic(subject), subject).toBe(topic);
  });

  it("says nothing when what is left would not read well", () => {
    for (const subject of [
      "안녕하세요",
      "확인 부탁드립니다",
      "지급일이 45일로 바뀌었어요",
      "이번 주 금요일까지 자료 보내주세요",
      "Can we move Thursday's review?",
      "Invoice #1234",
      "合同修改请确认",
      "",
    ])
      expect(subjectTopic(subject), subject).toBeNull();
  });

  it("leads the headline only for one mail due today, in the user's language", () => {
    const now = new Date("2026-12-23T02:20:00Z");
    const clock = { now, timeZone: "Asia/Seoul" };
    const base = { loading: false, failed: false, incomplete: false, others: 0 };
    const row = (id: string, title: string, at: string, overdue = false) => ({
      id: `replyDeadline:${id}`,
      kind: "replyDeadline" as const,
      sourceId: id,
      title,
      why: "",
      from: `${id} <${id}@mail.example>`,
      inboxAccountId: null,
      inboxLabel: null,
      primaryAction: "reply" as const,
      href: "",
      at,
      overdue,
    });
    const today = "2026-12-23T09:00:00Z";
    const said = (rows: ReturnType<typeof row>[], locale: string) =>
      headline({ ...base, people: peopleWaiting(rows, [], clock) }, clock, locale);
    const contract = row("a", "계약서 수정안 확인 부탁드립니다", today);
    expect(said([contract], "ko")).toMatchObject({
      key: "peopleHome.headline.due.topic",
      topic: "계약서",
    });
    const counted = "peopleHome.headline.due.one";
    expect(said([contract], "en").key).toBe(counted);
    expect(said([row("a", contract.title, "2026-12-22T09:00:00Z", true)], "ko").key).toBe(counted);
    expect(said([row("a", "확인 부탁드립니다", today)], "ko").key).toBe(counted);
    expect(said([contract, row("b", "명함 견적", today)], "ko").key).toBe(
      "peopleHome.headline.due.many",
    );
  });

  it("offers the coming Friday; on a Friday the Monday after", () => {
    const day = (date: number) => weekEndReminder(new Date(2026, 11, date, 15, 0));
    expect(day(23)).toEqual(new Date(2026, 11, 25, 9, 0));
    expect(day(24)).toEqual(new Date(2026, 11, 25, 9, 0));
    expect(day(25)).toEqual(new Date(2026, 11, 28, 9, 0));
    expect(day(26)).toEqual(new Date(2027, 0, 1, 9, 0));
  });
});

describe("the answer's first sentence", () => {
  it("stands large above the rest", () => {
    expect(splitLead("아직 안 왔어요. 메일이 없어요.\n\n다시 물어볼까요?")).toEqual({
      text: "아직 안 왔어요",
      rest: "메일이 없어요.\n\n다시 물어볼까요?",
    });
    expect(splitLead("Not yet!")).toEqual({ text: "Not yet!", rest: "" });
    expect(splitLead("Two mails came\n\n- one\n- two")).toEqual({
      text: "Two mails came",
      rest: "- one\n- two",
    });
    // A number or a short title is not the end of a sentence.
    expect(splitLead("It costs 3.5 dollars. Fine?")?.text).toBe("It costs 3.5 dollars");
    expect(splitLead("Mr. Kim wrote. Today.")?.text).toBe("Mr. Kim wrote");
  });
  it("keeps the source mark with the answer", () => {
    expect(splitLead("It is due Friday.[S1] Send it.")).toEqual({
      text: "It is due Friday",
      rest: "[S1] Send it.",
    });
  });
  it("leaves lists, marked up, long and wrapped text alone", () => {
    for (const answer of [
      "- one\n- two",
      "1. one",
      "# Title",
      "**Due** Friday. Yes.",
      "See [this](https://x.com). Yes.",
      `${"a very long sentence ".repeat(5)}ends.`,
      "wrapped line without a stop\nand on",
      "",
    ]) {
      expect(splitLead(answer), answer).toBeNull();
    }
  });
});

describe("what a file says", () => {
  const FILE =
    "물품 공급 계약서\n\n제3조 대금 지급\n물품을 받은 날부터 45일 안에 대금을 지급한다.\n제4조";
  it("shows where the change stands, under its heading", () => {
    const said = filePreview(FILE, { to: "45일" });
    expect(said?.heading).toBe("제3조 대금 지급");
    expect(said?.runs.map((run) => [run.text, run.marked])).toEqual([
      ["물품을 받은 날부터 ", false],
      ["45일", true],
      [" 안에 대금을 지급한다.", false],
    ]);
  });
  it("shows how it begins when no change is known or it is not in the file", () => {
    for (const change of [null, { to: "" }, { to: "90일" }]) {
      const said = filePreview(FILE, change);
      expect(said?.heading).toBe("물품 공급 계약서");
      expect(said?.runs).toEqual([{ at: 0, text: "제3조 대금 지급", marked: false }]);
    }
    expect(filePreview("One line only", null)).toEqual({
      heading: null,
      runs: [{ at: 0, text: "One line only", marked: false }],
    });
  });
  it("is nothing for a file without text", () => {
    expect(filePreview(null, null)).toBeNull();
    expect(filePreview(" \n ", null)).toBeNull();
  });
  it("names the kind of file", () => {
    expect(fileKind("contract.pdf", "application/octet-stream")).toBe("PDF");
    expect(fileKind("scan", "image/png")).toBe("PNG");
  });
});

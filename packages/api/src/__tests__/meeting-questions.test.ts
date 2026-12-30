/** The questions Home shows before a meeting: only sentences the other side wrote. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrepMail } from "../context/meeting-prep-link.js";

const db = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
const mailCautionFor = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; id: { in: string[] } } }) =>
        db.rows.filter((r) => r.userId === where.userId && where.id.in.includes(r.id as string)),
      ),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../mail/mail-caution.js", () => ({ mailCautionFor }));

import { newestOpenFrom, questionsIn, readQuestions } from "../context/meeting-questions.js";

const mail = (id: string, over: Partial<PrepMail> = {}): PrepMail => ({
  id,
  threadId: `t-${id}`,
  from: "Hajun Kang <hajun@fund.example>",
  fromAddress: "hajun@fund.example",
  subject: "Before we meet",
  receivedAt: new Date("2099-03-01T00:00:00Z"),
  open: true,
  bulk: false,
  ...over,
});

describe("questionsIn", () => {
  it.each([
    [
      "안녕하세요.\n내년 상반기 매출 목표는 얼마인가요?\n새로 뽑을 사람은 몇 명인가요? 투자금은 어디에 먼저 쓰나요?\n감사합니다.",
      [
        "내년 상반기 매출 목표는 얼마인가요?",
        "새로 뽑을 사람은 몇 명인가요?",
        "투자금은 어디에 먼저 쓰나요?",
      ],
    ],
    [
      "Hi Ben, how are you?\n1. What is your revenue goal for 2.5 years?\n- Who else is on the team?\nSee you.",
      ["What is your revenue goal for 2.5 years?", "Who else is on the team?"],
    ],
    ["你好吗？\n明年的收入目标是多少？", ["明年的收入目标是多少？"]],
    // One question asked twice is one; a fourth is left out.
    [
      "Where first? Where first? What next in line? And after that one? One too many?",
      ["Where first?", "What next in line?", "And after that one?"],
    ],
  ])("takes them word for word: %s", (body, wanted) => {
    expect(questionsIn(body)).toEqual(wanted);
  });

  it.each([
    ["no question", "See you tomorrow. Please bring the deck."],
    ["a link", "The room: https://meet.example/join?id=42 and www.fund.example/a?b=c"],
    ["courtesy", "How are you?\n잘 지내시죠?\n안녕하신가요?\nHope all is well?"],
    ["too short", "Ok?\n네?"],
    ["quoted", "Fine.\n\nOn Mon, Ben <ben@example.com> wrote:\n> What is the agenda for us?"],
    ["a signature", "Fine.\n-- \nReady to grow your fund?"],
    ["empty", ""],
  ])("finds none in %s", (_name, body) => {
    expect(questionsIn(body)).toEqual([]);
  });
});

describe("a very long line", () => {
  it.each([
    ["without a question", "a".repeat(16_000)],
    ["with its question at the end", `${"가 ".repeat(7_990)}맞나요?`],
    ["with a question first", `What is the goal?${"a".repeat(15_900)}`],
    [
      "many cut lines",
      Array(8)
        .fill(`?${"a".repeat(1_998)}`)
        .join("\n"),
    ],
  ])("%s costs next to nothing", (_name, body) => {
    // The best of five: a busy machine slows one run, a slow pattern slows them all.
    const times = Array.from({ length: 5 }, () => {
      const from = performance.now();
      questionsIn(body);
      return performance.now() - from;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });
});

describe("newestOpenFrom", () => {
  it("wants an open mail from the attendee's own address, not a colleague's", () => {
    const people = ["hajun@fund.example"];
    const rows = [
      mail("colleague", { fromAddress: "other@fund.example" }),
      mail("answered", { open: false }),
      mail("mailing", { bulk: true }),
      mail("asks"),
      mail("older"),
    ];
    expect(newestOpenFrom(rows, people)?.id).toBe("asks");
    expect(newestOpenFrom(rows.slice(0, 3), people)).toBeNull();
  });
});

describe("readQuestions", () => {
  beforeEach(() => {
    db.rows = ["asks", "says"].map((id) => ({
      id,
      userId: "u1",
      from: "Hajun Kang <hajun@fund.example>",
      subject: "Before we meet",
      body: id === "asks" ? "What is the goal for next year?" : "See you.",
      receivedAt: new Date(),
    }));
    mailCautionFor.mockReset().mockResolvedValue(null);
  });

  it("names the mail and the sender; a mail that asks nothing is left out", async () => {
    const found = await readQuestions("u1", [mail("asks"), mail("says")]);
    expect([...found.values()]).toEqual([
      {
        emailId: "asks",
        from: "Hajun Kang",
        receivedAt: "2099-03-01T00:00:00.000Z",
        questions: ["What is the goal for next year?"],
      },
    ]);
  });

  it("repeats nothing of a mail that calls for a second look, nor of another user's", async () => {
    mailCautionFor.mockResolvedValue({ reasons: [{ kind: "x" }] });
    expect((await readQuestions("u1", [mail("asks")])).size).toBe(0);
    mailCautionFor.mockResolvedValue(null);
    expect((await readQuestions("u2", [mail("asks")])).size).toBe(0);
  });
});

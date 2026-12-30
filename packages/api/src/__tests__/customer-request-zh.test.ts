import { describe, expect, it } from "vitest";
import { chineseQuoteDeadline, chineseReplyDeadline } from "../mail/customer-request-zh.js";
import { CHINESE_CASE_SET, loadRequestCases } from "./fixtures/quote-request/harness.js";

type Case = ReturnType<typeof loadRequestCases>[number] & {
  received: string;
  asking?: string;
  expected: { kind: "quote" | "reply" | "none"; due: string | null };
};
const CASES = loadRequestCases(CHINESE_CASE_SET) as Case[];
const iso = (at: Date | undefined) => at?.toISOString().slice(0, 16) ?? null;
const reply = (text: string, received: string) => {
  const read = chineseReplyDeadline(text, new Date(`${received}:00Z`), "UTC");
  return iso(read?.kind === "dated" ? read.due.dueAt : undefined);
};
const quote = (text: string, received: string, asking = "\u0000") =>
  iso(chineseQuoteDeadline(text, asking, new Date(`${received}:00Z`), "UTC")?.dueAt);

describe("the 240 made-up mails", () => {
  const of = (kind: string) => CASES.filter(({ expected }) => expected.kind === kind);
  it.each(of("reply").map((c) => [c.id, c] as const))("%s: an answer by its time", (_, c) => {
    expect(reply(c.body, c.received)).toBe(c.expected.due);
  });
  it("reads no answer in a mail that asks for none", () => {
    expect(
      of("none")
        .filter((c) => reply(c.body, c.received))
        .map(({ id }) => id),
    ).toEqual([]);
  });
  // `asking`: the sentence the model gave for the mail in the first measured run.
  it.each(
    of("quote").flatMap((c) => (c.asking === undefined ? [] : [[c.id, c.asking, c] as const])),
  )("%s: when the quote is wanted", (_, asking, c) => {
    expect(quote(c.body, c.received, asking)).toBe(c.expected.due);
  });
});

// Monday 2026-11-23, 09:14.
const AT = "2026-11-23T09:14";
describe("whose date it is", () => {
  it.each([
    ["请您先在明天下班前回我能不能来现场看，正式的报价周五之前给到就可以。", "2026-11-27T23:59"],
    ["本周内给我出个报价吧，春节前要完工。", "2026-11-29T23:59"],
    ["聽日下午4點前報個價得唔得？", "2026-11-24T16:00"],
    ["请报一下价格。请在周三前告诉我您那天会来几个人。", null],
    ["请报一下价格。请在周三前付款。", null],
    ["好的收到。\n发件人: 我\n请在周五前给我报价。", null],
    ["请在周三或者周五前给我报价。", null],
  ])("%s → %s", (text, due) => expect(quote(text, AT)).toBe(due));

  it.each([
    "我会在明天前回复您。",
    "客服将在4小时内回复您。",
    "请在周三前付款。",
    "周三前无需回复。",
    "房东请租客在周五前回复要不要续租。",
    "收到后请回复。",
  ])("%s asks the reader for no answer by a time", (text) => {
    expect(reply(text, AT)).toBeNull();
  });
});

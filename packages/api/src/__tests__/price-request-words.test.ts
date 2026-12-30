import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAutomatedSender } from "../judge/keyword-policy.js";
import { PRICE_REQUEST_WORDS_FLAG } from "../mail/price-request-read.js";
import { readCustomerRequestFor } from "../mail/quote-request-model-queue.js";
import {
  CHINESE_CASE_SET,
  loadRequestCases,
  REQUEST_CASE_SETS,
  type RequestCase,
} from "./fixtures/quote-request/harness.js";
import { BENCH_RECEIVED_AT, BENCH_TIME_ZONE } from "./fixtures/quote-request/pipelines.js";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));

const read = (body: string, subject = "Hello", chinese = true) =>
  readCustomerRequestFor(
    { id: "m1", from: "Pat <pat@example.com>", subject, body, snippet: null },
    BENCH_RECEIVED_AT,
    BENCH_TIME_ZONE,
    true,
    undefined,
    chinese,
  );
const FIVE_PM = new Date("2026-12-14T22:00:00.000Z");
const REPORTED = [
  "Could you quote window decals for my cafe by 5 PM today?",
  "Can you quote two window decals by 5 PM today?",
  "How much would two window decals be? I need to know by 5 PM today.",
];

afterEach(() => vi.unstubAllEnvs());

describe("with PRICE_REQUEST_WORDS_ENABLED unset", () => {
  it.each(REPORTED)("does not read %j", (body) => {
    expect(read(body)).toBeNull();
  });
});

describe("with PRICE_REQUEST_WORDS_ENABLED on", () => {
  beforeEach(() => vi.stubEnv(PRICE_REQUEST_WORDS_FLAG, "true"));

  it.each([
    ...REPORTED,
    "오늘 오후 5시까지 스티커 300장 견적 좀 알려주세요.",
    "스티커 300장 얼마예요? 오늘 오후 5시까지 답 주세요.",
    "不干胶贴纸500张多少钱？今天下午5点前告诉我。",
  ])("reads %j as due at 5 PM", (body) => {
    expect(read(body)).toMatchObject({ kind: "dated", due: { dueAt: FIVE_PM, quote: true } });
  });

  it.each([
    "How much for 50 mugs with our logo? We need them by Friday.",
    "What do you charge to fix a leaking tap?",
    "Can you do lunch for 25 people and how much per head? We want sandwiches.",
    "명함 200장 얼마인가요?",
    "马桶堵了，上门修一下要多少？",
  ])("reads %j as a request with no time for the answer", (body) => {
    expect(read(body)).toMatchObject({ kind: "undated" });
  });

  it.each([
    "Could you quote the second paragraph of my article on the shop's signs?",
    "Can you quote me saying that the banner looked great?",
    "How much longer will the banners take?",
    "How much notice do you need to print shirts?",
    "How much did your roof cost you?",
    "Thanks for sending the price for the decals. We will go with it.",
    "We offer free quotes on window decals. Can we send you a price?",
    "Here is the quote you asked for: 200 stickers, $90.",
    "Can you resend the quote for the banner?",
    "Can you give me an estimate for the delivery date on the hats?",
    "명함 인쇄 얼마나 걸리나요?",
    "현수막 견적 보내주셔서 감사합니다.",
    "요청하신 현수막 견적서 첨부드립니다.",
    "报价收到了，班服就按这个做吧。",
    "附上横幅报价单，请查收。",
  ])("does not read %j", (body) => {
    expect(read(body)).toBeNull();
  });

  it("reads nothing of the older mail below", () => {
    expect(
      read("Thanks, the banner looks great!\n\nOn Mon, Pat wrote:\n> How much is a banner?"),
    ).toBeNull();
  });

  /**
   * Both sets were written blind by authors who had seen nothing of this
   * repository, scored once, then opened to fix what they showed, so neither is
   * unseen now. First scores, requests found and ordinary mails listed:
   * words-first.json   7 to 46 of 79, 0 to 2 of 153
   * words-second.json  10 to 51 of 70, 0 to 3 of 160
   */
  const load = (name: string): RequestCase[] =>
    JSON.parse(
      readFileSync(new URL(`./fixtures/quote-request/${name}.json`, import.meta.url), "utf8"),
    );
  const listed = (item: RequestCase) =>
    !isAutomatedSender(item.from) && read(item.body, item.subject, false) !== null;
  const count = (cases: readonly RequestCase[], request: boolean) =>
    cases.filter((item) => item.request === request && listed(item)).length;

  it.each([
    { set: "words-first", found: 60, wrong: 0 },
    { set: "words-second", found: 50, wrong: 0 },
  ])("finds at least $found requests in $set, and lists $wrong other mails", (row) => {
    const cases = load(row.set);
    expect(count(cases, true)).toBeGreaterThanOrEqual(row.found);
    expect(count(cases, false)).toBeLessThanOrEqual(row.wrong);
  });

  it("lists no more ordinary mails of the older sets than without it, but for one", () => {
    const others = [...REQUEST_CASE_SETS, CHINESE_CASE_SET]
      .flatMap((set) => loadRequestCases(set))
      .filter(({ request }) => !request);
    const after = others.filter(listed).length;
    vi.stubEnv(PRICE_REQUEST_WORDS_FLAG, "");
    const before = others.filter(listed).length;
    expect(others.length).toBeGreaterThan(2_500);
    expect(after - before).toBeLessThanOrEqual(1);
  });
});

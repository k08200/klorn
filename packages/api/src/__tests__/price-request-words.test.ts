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

  it.each([
    "Can you tell me how much the banner would cost?",
    "How much would it cost to fix the sign?",
    "배너 견적 부탁드릴게요.",
    "봄에 이사하는데 입주청소 견적 부탁드려도 될까요?",
    "请问你们做横幅多少钱？",
  ])("still reads %j", (body) => {
    expect(read(body)).not.toBeNull();
  });

  // Wanted later, asked of another, for resale, inside a company, software work.
  it.each([
    "Hey, can you tell me how much the cake was? Also bring your hat.",
    "Could you ring the cleaning company and get a quote for the office?",
    "Could you send me the cost breakdown for the website by 5 PM today?",
    "Would you be able to share your rates for website design? We partner with agencies to outsource work.",
    "출장 촬영 비용 정산 금액 오늘 5시까지 알려주세요",
    "아직 상호를 못 정했어요. 간판은 정해지면 그때 견적 부탁드릴게요.",
    "한솔상사에 간판 금액 얼마로 말씀하셨어요?",
    "给恒达那个招牌您最后定的什么价？",
    "招牌先不急，先不用给我报价。",
    "想代理你们的招牌，请问价格怎么定？",
  ])("does not read %j as a customer's request", (body) => {
    expect(read(body)).toBeNull();
  });

  // The price is not the reader's to name, or has been paid already.
  it.each([
    "Can you get a quote from the printer for the flyers? I need it before Friday.",
    "Could you ask the print shop for a price on the banner?",
    "How much does the print shop charge for 500 flyers?",
    "What did the new tiles cost?",
    "Can you give me the cost of the website redesign so far?",
    "How much is the cake for the party? I'll pay you back.",
    "How much are the shirts? It is for my expense report.",
    "How much does a new roof cost? Read our guide.",
    "Could you let us know the price you had in mind? It is about our quote for the banners.",
    "인쇄소에 전단지 견적 요청해서 금요일까지 알려주세요.",
    "현수막 제작비 얼마 나왔어요?",
    "케이크 얼마예요? 내가 살게",
    "티셔츠 얼마예요? 경비 정산 중입니다.",
    "인테리어 비용은 얼마나 들까요? 지금 바로 확인하세요.",
    "보내드린 스티커 견적 금액 괜찮으신지 알려주세요.",
    "请让印刷厂给传单报个价，周五前告诉我。",
    "上次做横幅的费用是多少？",
    "蛋糕多少钱？我来付。",
    "帽子多少钱？我在做报销。",
    "装修要多少钱？点击了解更多。",
    "请告诉我横幅的尺寸，以便给您报价。",
  ])("does not read %j, where the price is not the reader's to name", (body) => {
    expect(read(body)).toBeNull();
  });

  it.each([
    "How much would a cake for my mother's birthday be?",
    "Our budget is small. Could you quote 40 shirts for our team?",
    "What are your fees for bookkeeping?",
    "엄마 생신 케이크 얼마인가요?",
    "벽걸이 에어컨 설치비가 얼마나 나올까요?",
    "上次的名片很好，这次再印500张多少钱？",
  ])("still reads %j", (body) => {
    expect(read(body)).not.toBeNull();
  });

  it("is quick on long lines made to be slow", () => {
    const lines = [
      "how much ",
      "quote from the ",
      "a",
      "얼마 ",
      "견적 ",
      "多少",
      "报价给我",
      "我们的",
    ];
    for (const line of lines) {
      const body = line.repeat(Math.ceil(12_000 / line.length));
      const start = performance.now();
      read(body);
      // Measured below 5 ms; the rest is room for a busy machine.
      expect(performance.now() - start).toBeLessThan(100);
    }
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
   * words-third.json   8 to 50 of 80, 0 to 5 of 200
   * words-fourth.json  9 to 54 of 80, 0 to 1 of 200, and nothing changed after it
   * words-lookalikes.json was written to learn from, so it has no first score.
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
    { set: "words-third", found: 50, wrong: 0 },
    { set: "words-fourth", found: 54, wrong: 1 },
    { set: "words-lookalikes", found: 48, wrong: 1 },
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

import { describe, expect, it } from "vitest";
import {
  classifyCustomerRequest,
  QUOTE_BODY_SEARCH_TERMS,
  QUOTE_SHORT_SEARCH_TERMS,
} from "../mail/customer-reply-deadline.js";
import {
  QUOTE_BODY_SEARCH_TERMS_V2,
  QUOTE_SHORT_SEARCH_TERMS_V2,
  quoteRequestV2,
} from "../mail/quote-request-v2.js";
import {
  loadRequestCases,
  type RequestCase,
  type RequestCaseSet,
  type RequestPipeline,
  requestScoreTable,
  scoreRequestCases,
  shortlisted,
} from "./fixtures/quote-request/harness.js";

/**
 * Quote REQUEST detection: does a customer's mail reach "Customers to reply"?
 * Main's pipeline and the one behind QUOTE_REQUEST_V2_ENABLED, on synthetic
 * fixtures. Listing a mail that is not a request is the error to avoid.
 *
 *   pnpm --filter @klorn/api bench:quote-request
 */

const RECEIVED = new Date("2026-12-08T01:00:00.000Z");
const LABELLED: RequestCaseSet[] = ["dev", "heldout", "blind2", "blind3"];
const ALL: RequestCaseSet[] = [...LABELLED, "reported", "inbox"];

/** Main's reader, as readRequest calls it for a sender who is not a known customer. */
function readsAsMain(item: RequestCase): boolean {
  const request = classifyCustomerRequest(item.body || item.subject, RECEIVED, "Asia/Seoul", true);
  return request !== null && (request.kind === "undated" || request.due.quote);
}

const main: RequestPipeline = {
  shortlist: (item) => shortlisted(item, QUOTE_BODY_SEARCH_TERMS, QUOTE_SHORT_SEARCH_TERMS),
  reads: readsAsMain,
};
const flagged: RequestPipeline = {
  shortlist: (item) => shortlisted(item, QUOTE_BODY_SEARCH_TERMS_V2, QUOTE_SHORT_SEARCH_TERMS_V2),
  reads: (item) => readsAsMain(item) || quoteRequestV2(item.subject, item.body) !== null,
};

const scores = (pipeline: RequestPipeline, sets: readonly RequestCaseSet[] = ALL) =>
  sets.flatMap((set) => scoreRequestCases(set, pipeline));

describe("quote-request fixtures", () => {
  const all = ALL.flatMap((set) => loadRequestCases(set));

  it("hold requests and non-requests in English and Korean, with unique ids", () => {
    for (const lang of ["en", "ko"]) {
      expect(all.filter((item) => item.lang === lang && item.request).length).toBeGreaterThan(150);
      expect(all.filter((item) => item.lang === lang && !item.request).length).toBeGreaterThan(250);
    }
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  });

  it("use no real addresses", () => {
    const addresses = all.flatMap((item) => item.body.match(/[\w.+-]+@[\w.-]+\.\w+/g) ?? []);
    expect(addresses.filter((address) => !address.endsWith("@example.com"))).toEqual([]);
  });
});

describe("main's pipeline (every flag unset)", () => {
  it("prints the table", () => {
    console.log(`\nmain\n${requestScoreTable(scores(main))}\n`);
  });
});

describe("the pipeline behind QUOTE_REQUEST_V2_ENABLED", () => {
  it("prints the table", () => {
    console.log(`\nQUOTE_REQUEST_V2_ENABLED\n${requestScoreTable(scores(flagged))}\n`);
  });

  it("only adds: everything main finds is still found", () => {
    for (const set of ALL) {
      for (const item of loadRequestCases(set)) {
        if (main.shortlist(item) && main.reads(item)) {
          expect(flagged.shortlist(item) && flagged.reads(item), item.id).toBe(true);
        }
      }
    }
  });

  it("lists no mail that is not a request, beyond what main already lists", () => {
    const mains = new Set(scores(main).flatMap(({ wronglyListed }) => wronglyListed));
    const added = scores(flagged)
      .flatMap(({ wronglyListed }) => wronglyListed)
      .filter((id) => !mains.has(id));
    expect(added).toEqual([]);
  });

  it("finds most requests in every labelled group and language", () => {
    for (const score of scores(flagged, LABELLED)) {
      expect(score.found / score.requests, `${score.set}/${score.lang}`).toBeGreaterThanOrEqual(
        0.7,
      );
      // The reader alone, where the shortlist is not the limit.
      expect(
        score.readRequests / score.requests,
        `${score.set}/${score.lang} reader`,
      ).toBeGreaterThanOrEqual(0.85);
    }
  });

  it("keeps the wider shortlist from flooding ordinary mail", () => {
    for (const score of scores(flagged, ["inbox"])) {
      // Main lets 9% (en) and 5% (ko) of this inbox through; the wider terms about 20%.
      expect(score.shortlistedOthers / score.others, score.lang).toBeLessThanOrEqual(0.25);
    }
  });
});

describe("the second reader's five conditions", () => {
  const reads = (body: string, subject = "") => quoteRequestV2(subject, body) !== null;

  it.each([
    "shoot me a price on 90 shirts",
    "Can you price a 10x10 pop up tent",
    "Quote please for 200 raffle tickets",
    "howmuch for stickers",
    "Need 30 aprons with embroidered logo. How much and how fast?",
    "need a cost for 20 safety vests",
    "whats your rate for screen printing",
    "Please quote the following: 200 flyers, 50 posters",
    "we'd like a quote on menu printing",
    "명함 200매 얼마에요",
    "A4 전단지 1,000매 양면 컬러 견적 부탁드립니다.",
    "실크 인쇄 1도 100장 단가 좀 알 수 있을까요?",
  ])("reads a request: %s", (body) => {
    expect(reads(body)).toBe(true);
  });

  it.each([
    [
      "1 the price is not what is asked",
      "Since we've already settled on price, can you tell me what day the 200 flyers will be ready?",
    ],
    [
      "1 Korean: only something else is asked",
      "가격은 이미 정했으니 200장 완성 날짜만 알려주세요.",
    ],
    [
      "2 no job to price",
      "Hello, hope you are well.\nWe met at the fair.\nIt was nice.\nWhat are your prices?",
      "Hello",
    ],
    [
      "3 a quote already given",
      "Thanks for the quote. Can you do any better on the price for the 500 flyers?",
    ],
    ["3 payment for an order", "What was the total again for my order of 200 cards?"],
    ["3 Korean payment", "주문 건 200장 입금 얼마 하면 되나요?"],
    [
      "4 the sender prices for the reader",
      "How many sheets do you need and in what thickness so I can price it for you?",
    ],
    ["4 a salesperson", "Can I send you a detailed quote for 10 pages?"],
    ["4 Korean supplier", "두께랑 수량 200장을 알려주셔야 단가를 뽑을 수 있습니다."],
    ["4 a personal money question", "How much should we each put in for Dad's gift?"],
    ["4 Korean plain speech", "저번에 산 열프레스기 2대 얼마 주고 샀어?"],
    [
      "5 another meaning of quote",
      "You can quote me on this: best sign shop in the county, 10 out of 10.",
    ],
    [
      "5 another meaning of rate",
      "You bought 2 heat presses from us - how would you rate the price and the service?",
    ],
    [
      "5 an estimate of time",
      "Can you give me an updated estimate of when the 40 brackets will ship?",
    ],
    [
      "5 not asking yet",
      "Do you do embroidery on 20 leather jackets? Don't need a price yet, just want to know if it's possible.",
    ],
  ])("does not read %s", (_name, body, subject = "") => {
    expect(reads(body, subject)).toBe(false);
  });
});

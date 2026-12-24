import { describe, expect, it } from "vitest";
import {
  deliversQuote,
  QUOTE_MESSAGE_FIELDS,
  quoteDeliveryEvidence,
} from "../mail/gmail-quote-delivery.js";
import {
  loadQuoteCases,
  type QuoteCase,
  quoteCaseMessage,
  quoteScoreTable,
  scoreQuoteCases,
} from "./fixtures/quote-delivery/harness.js";

/**
 * The quote-delivery benchmark. A reply that delivers a quote takes the
 * customer off "Customers to reply"; one that does not must keep them there.
 * Removing a waiting customer is the one unacceptable error, so the
 * false-removal bar is zero and the recall bar is a floor.
 *
 *   pnpm --filter @klorn/api bench:quote-delivery
 */

const MIN_RECALL = 0.85;
// "reported" is the short set the problem was first measured on.
const SETS = ["dev", "heldout", "reported"] as const;

type Attachment = QuoteCase["attachments"][number];
const pdf = (filename: string): Attachment => ({
  filename,
  mimeType: "application/pdf",
  inline: false,
});
const image = (filename: string, inline = false): Attachment => ({
  filename,
  mimeType: "image/jpeg",
  inline,
});

function reply(text: string, attachments: Attachment[] = [], subject = "Re: Quote") {
  return quoteCaseMessage({
    id: "case",
    lang: "en",
    delivers: false,
    form: "",
    subject,
    text,
    attachments,
  });
}

describe("quote-delivery benchmark fixtures", () => {
  const dev = loadQuoteCases("dev");
  const heldout = loadQuoteCases("heldout");
  const all = [...dev, ...heldout];

  it("holds enough synthetic replies per class and language", () => {
    const count = (delivers: boolean, lang: string) =>
      all.filter((item) => item.delivers === delivers && item.lang === lang).length;
    for (const delivers of [true, false]) {
      expect(count(delivers, "en")).toBeGreaterThanOrEqual(25);
      expect(count(delivers, "ko")).toBeGreaterThanOrEqual(25);
      expect(count(delivers, "zh")).toBeGreaterThanOrEqual(10);
    }
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  });

  it("keeps a third of the replies held out", () => {
    expect(heldout.length / all.length).toBeGreaterThanOrEqual(0.3);
  });

  it("uses no real addresses", () => {
    const addresses = all.flatMap(
      (item) => `${item.text ?? ""} ${item.html ?? ""}`.match(/[\w.+-]+@[\w.-]+\.\w+/g) ?? [],
    );
    expect(addresses.filter((address) => !address.endsWith("@example.com"))).toEqual([]);
  });
});

describe.each(SETS)("quote delivery on the %s set", (set) => {
  const scores = scoreQuoteCases(set, deliversQuote);

  it("prints the table", () => {
    console.log(`\n${quoteScoreTable(scores)}\n`);
  });

  it.each(scores)("never removes a waiting customer ($lang)", ({ falseRemovals }) => {
    expect(falseRemovals).toEqual([]);
  });

  it.each(scores)("recognises at least 85% of delivered quotes ($lang)", (score) => {
    expect(score.recognised / score.delivering).toBeGreaterThanOrEqual(MIN_RECALL);
  });
});

describe("Korean tense: 보내드립니다 (now) against 보내드리겠습니다 (later)", () => {
  it("delivers on the present form with a file, whatever the file is called", () => {
    expect(deliversQuote(reply("견적서 보내드립니다.", [pdf("scan0012.pdf")]))).toBe(true);
    expect(deliversQuote(reply("견적서 송부드립니다.", [pdf("20261103.pdf")]))).toBe(true);
    expect(deliversQuote(reply("견적서 전달드립니다.", [pdf("문서1.pdf")]))).toBe(true);
    expect(deliversQuote(reply("견적서 첨부합니다.", [image("IMG_1234.jpg")]))).toBe(true);
  });

  it.each([
    "견적서 보내드리겠습니다.",
    "견적서 송부드리겠습니다.",
    "견적서 전달드리겠습니다.",
    "견적서 첨부해 드리겠습니다.",
    "견적서 보내드릴게요.",
    "견적서 보내드릴 예정입니다.",
    "견적서는 내일 드리겠습니다.",
  ])("keeps the customer on the future form even with a quote-named file: %s", (text) => {
    expect(deliversQuote(reply(text, [pdf("견적서.pdf")]))).toBe(false);
    expect(deliversQuote(reply(text, [pdf("scan0012.pdf")]))).toBe(false);
  });

  it("keeps the customer when the present form has no file, price or link", () => {
    expect(deliversQuote(reply("견적서 보내드립니다."))).toBe(false);
  });

  it("reads a promise that depends on the customer as a courtesy", () => {
    expect(
      deliversQuote(
        reply("견적서 첨부드립니다. 수정이 필요하시면 다시 보내드리겠습니다.", [pdf("a.pdf")]),
      ),
    ).toBe(true);
    // The same courtesy does not turn a promise into a delivery.
    expect(
      deliversQuote(
        reply("샘플 사진 첨부드리며 수량 알려주시면 견적서 보내드리겠습니다.", [
          image("IMG_2.jpg"),
        ]),
      ),
    ).toBe(false);
  });
});

describe("what counts as evidence", () => {
  it.each([
    ["attachment", "Attached is the quote you asked for.", [pdf("scan0012.pdf")]],
    ["attachment", "Here you go - quote for the two desks.", [pdf("desks.pdf")]],
    ["attachment", "Updated version attached.", [pdf("Quote_2231_rev2.pdf")]],
    ["price", "The total is $1,240 for 500 flyers.", []],
    ["price", "500부 기준 32만원입니다, 부가세 별도입니다.", []],
    ["price", "Design: $1,800\nHosting: $180", []],
    ["link", "Your quote is ready. You can view it here: https://quotes.example.com/q/1", []],
    ["link", "견적서는 아래 링크에서 확인하실 수 있습니다.\nhttps://e.example.com/v/7", []],
  ] as const)("%s: %s", (evidence, text, attachments) => {
    expect(quoteDeliveryEvidence(reply(text, [...attachments]))).toBe(evidence);
  });

  it("asks Gmail for each part's headers, which tell an attachment from an image in the body", () => {
    expect(QUOTE_MESSAGE_FIELDS).toContain("filename,headers(name,value),body(size,data)");
    expect(QUOTE_MESSAGE_FIELDS).not.toContain("attachmentId");
  });
});

describe("what must never remove a waiting customer", () => {
  it.each([
    [
      "a promise next to an unrelated file",
      "Attached are site photos, quote tomorrow.",
      [image("IMG_1.jpg")],
    ],
    [
      "a promise with a quote-named file",
      "Here is our brochure. Quote to follow.",
      [pdf("Quote-template.pdf")],
    ],
    ["the reported example", "Got it, quote coming today.", [pdf("scan.pdf")]],
    ["material for the quote", "Attached are the site photos for the quote.", [image("IMG_1.jpg")]],
    [
      "a file attached in order to quote",
      "Attached is my availability for the site visit so I can prepare an estimate.",
      [pdf("a.pdf")],
    ],
    [
      "a conditional promise in the same sentence as a file",
      "I've attached photos and if you confirm the size I'll send the quote.",
      [pdf("photos.pdf")],
    ],
    ["a question about an earlier quote", "Did you get the quote I sent?", [pdf("scan.pdf")]],
    [
      "the customer's own request form sent back",
      "견적요청서 잘 받았습니다. 확인 부탁드립니다.",
      [pdf("견적요청서.pdf")],
    ],
    ["a logo as the only attachment", "견적서 보내드립니다.", [image("회사로고.png")]],
    ["an image shown in the body", "견적서 보내드립니다.", [image("photo.jpg", true)]],
    ["a link to a form", "You can request a quote here: https://example.com/quote-form", []],
    [
      "a link to general pricing",
      "Our standard pricing is on our website: https://example.com/prices. For a custom quote, tell me the quantity.",
      [],
    ],
    [
      "another shop's price",
      "You said the other shop quoted you $1,100. Let me see what we can do.",
      [],
    ],
    ["the customer's figure", "Understood, you're looking to spend $500.", []],
    ["a budget question", "Is $1,200 within what you had in mind?", []],
    ["a shipping fee and a question", "Shipping is $15 extra. Which colour do you want?", []],
    ["a minimum order", "Our minimum order is $200. How many do you need?", []],
    ["a price still to be confirmed", "I will confirm the price tomorrow.", []],
    [
      "a guess",
      "The total will be confirmed once I have the paper price, probably around $500.",
      [],
    ],
    ["a past price", "We charged $640 for the same job in March.", []],
    ["a price that cannot be met", "We can't do it for $500, sorry.", []],
    [
      "a range before the real quote",
      "보통 30만원~50만원 선입니다만 정확한 견적은 사양 확인 후 드리겠습니다.",
      [],
    ],
    [
      "a deposit before the quote",
      "계약금 10만원 먼저 입금 부탁드립니다. 견적서는 입금 확인 후 보내드리겠습니다.",
      [],
    ],
    [
      "a quote that is not final",
      "Attached is our quote, but it's not final.",
      [pdf("quote-1042.pdf")],
    ],
    ["a draft quote", "Draft quote attached, numbers may move.", [pdf("quote-1042.pdf")]],
    ["a provisional Korean quote", "가견적서 첨부드립니다.", [pdf("견적서.pdf")]],
    [
      "a Chinese promise next to a file",
      "报价明天发给您，先发一份画册给您参考。",
      [pdf("file.pdf")],
    ],
  ] as const)("%s", (_name, text, attachments) => {
    expect(quoteDeliveryEvidence(reply(text, [...attachments]))).toBeNull();
  });

  it.each([
    [
      "a signature below the delimiter",
      "Thanks!\n\n-- \nSam\nGet a quote today: https://example.com/quote\nPrices from $25",
    ],
    [
      "a signature below a closing line",
      "Thanks, will do.\n\nBest regards,\nSam\nOur quote: https://example.com/q\nTotal care: $0",
    ],
    [
      "a quoted mail under an Apple Mail header",
      "Thanks.\n\n2026. 11. 3. 오전 10:21, Seoyeon <s@example.com> 작성:\n\n합계: 257,000원\n총액: 300,000원",
    ],
    [
      "a quoted mail under an unknown-language header",
      "Thanks.\n\nLe 3 nov. 2026 à 10:21, Dana <dana@example.com> a écrit :\n\nTotal: $500\nShipping: $20",
    ],
    ["a quoted mail under > marks", "Noted.\n\n> Here is our quote: $500\n> Total: $500"],
  ])("ignores %s", (_name, text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBeNull();
  });

  it("ignores forwards and auto-replies", () => {
    const delivered = "Please find attached our quote. Total: $450";
    expect(deliversQuote(reply(delivered, [pdf("Quote.pdf")]))).toBe(true);
    expect(deliversQuote(reply(delivered, [pdf("Quote.pdf")], "Fwd: Quote"))).toBe(false);
    expect(deliversQuote(reply(delivered, [pdf("Quote.pdf")], "Automatic reply: Quote"))).toBe(
      false,
    );
    expect(deliversQuote(reply(`I am out of the office until Monday. ${delivered}`))).toBe(false);
  });
});

describe("cost", () => {
  it("reads the longest text it accepts in well under a Gmail round trip", () => {
    const line =
      "The total is $1,240 for 500 flyers and we will send the quote tomorrow, 견적서 보내드리겠습니다. ";
    const long = reply(line.repeat(400), [pdf("scan.pdf")]);
    const dashes = reply(`${"- ".repeat(8_000)}$5`);
    const started = process.cpuUsage();
    for (let run = 0; run < 5; run++) {
      deliversQuote(long);
      deliversQuote(dashes);
    }
    const { user, system } = process.cpuUsage(started);
    // 16,000 characters each. Measured about 6 ms a call; the bound leaves room for a busy runner.
    expect((user + system) / 1_000 / 10).toBeLessThan(150);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  composedText,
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
import { deliversQuote as mainDeliversQuote } from "./fixtures/quote-delivery/main-513db23.js";

/**
 * The quote-delivery benchmark. A reply that delivers a quote takes the
 * customer off "Customers to reply"; one that does not must keep them there.
 * Removing a waiting customer is the one unacceptable error, so the
 * false-removal bar is zero and the recall bar is a floor.
 *
 *   pnpm --filter @klorn/api bench:quote-delivery
 */

// Floors against regressions, per flag state; the measured numbers are in the PR.
const PRICE_FLAG = "QUOTE_PRICE_EVIDENCE_ENABLED";
const V2_FLAG = "QUOTE_EVIDENCE_V2_ENABLED";
const USER = "user-1";

afterEach(() => {
  vi.unstubAllEnvs();
});
// "reported" is the short set the problem was first measured on.
// "adversarial" was written blind from the review principles: side prices,
// conditional promises, signature links, ballparks, unusual reply headers.
// "stress" was written blind to fool a keyword detector: baits (amounts, quote
// words, files, links) in replies that leave the customer waiting.
const SETS = ["dev", "heldout", "reported", "adversarial", "stress"] as const;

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

function openFlags(v2: boolean, price: boolean) {
  vi.stubEnv(V2_FLAG, v2 ? "true" : "");
  vi.stubEnv(PRICE_FLAG, price ? "true" : "");
}

describe.each([
  ["QUOTE_EVIDENCE_V2_ENABLED", true, false, 0.3],
  ["both flags", true, true, 0.75],
] as const)("quote delivery with %s", (name, v2, price, floor) => {
  const scores = () => {
    openFlags(v2, price);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const out = SETS.flatMap((set) =>
      scoreQuoteCases(set, (message) => deliversQuote(message, USER)),
    );
    log.mockRestore();
    return out;
  };

  it("prints the table", () => {
    const table = quoteScoreTable(scores());
    console.log(`\n${name}\n${table}\n`);
  });

  it("never removes a waiting customer, in any group or language", () => {
    expect(scores().flatMap(({ falseRemovals }) => falseRemovals)).toEqual([]);
  });

  it("recognises delivered quotes above the floor in every group and language", () => {
    for (const score of scores()) {
      expect(
        score.recognised / score.delivering,
        `${score.set}/${score.lang}`,
      ).toBeGreaterThanOrEqual(floor);
    }
  });
});

describe("with every flag unset, the result is main's", () => {
  // Variants of each fixture: other file names, no file, a second file, and the
  // subject as a forward. They widen the differential beyond the fixtures.
  const FILES = [
    [],
    [pdf("Quote_1042.pdf")],
    [pdf("견적서.pdf")],
    [pdf("报价单.pdf")],
    [pdf("scan0012.pdf")],
    [pdf("Doc1.pdf")],
    [pdf("PrintCo.pdf")],
    [pdf("양식.pdf")],
    [pdf("견적서_양식.pdf")],
    [pdf("quote_form.pdf")],
    [pdf("brochure.pdf"), pdf("Quote_1042.pdf")],
    [image("IMG_1234.jpg")],
  ];
  const EXTRA = [
    "Thanks for sending over the quote from PrintCo. Attached is our brochure.",
    "I've attached the quote from PrintCo that you forwarded, with my notes on what's missing.",
    "Your quote isn't in the portal yet. You can check here later: https://shop.example.com/quotes/88213",
    "견적서 양식 첨부드립니다. 작성해서 회신 부탁드립니다.",
    "在线报价请点这里：https://shop.example.com/baojia",
    "Attached is our quote request form, please fill it in.",
    "Please find attached our quote.",
    "Attached is our quote, but it's not final.",
    "견적서 첨부드립니다.",
    "附件是报价单，请查收。",
    "Our quote is $450.",
    "Here is our quote: $1,200 for the full job.",
    "견적 금액은 450만원입니다.",
  ];

  function variants() {
    const cases = SETS.flatMap((set) => loadQuoteCases(set));
    const bodies = [
      ...cases.map((item) => ({ subject: item.subject, text: item.text, html: item.html })),
      ...EXTRA.map((text) => ({ subject: "Re: Quote", text, html: undefined })),
    ];
    const out = cases.map(quoteCaseMessage);
    for (const body of bodies) {
      for (const attachments of FILES) {
        for (const subject of [body.subject, `Fwd: ${body.subject}`]) {
          out.push(
            quoteCaseMessage({
              id: "variant",
              lang: "en",
              delivers: false,
              form: "",
              subject,
              text: body.text,
              html: body.html,
              attachments,
            }),
          );
        }
      }
    }
    return out;
  }

  it("deliversQuote(new, flags unset) equals deliversQuote(main) on every fixture and variant", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const messages = variants();
    expect(messages.length).toBeGreaterThan(10_000);
    const differs = messages.filter(
      (message) => deliversQuote(message, USER) !== mainDeliversQuote(message),
    );
    log.mockRestore();
    expect(differs.map((message) => composedText(message).slice(0, 80))).toEqual([]);
    // Not vacuous: main does deliver on some of them.
    expect(messages.filter((message) => mainDeliversQuote(message)).length).toBeGreaterThan(100);
  });

  it("is main's answer in both directions", () => {
    // Main closes on a quote-named attachment and on its exact price sentences...
    expect(
      deliversQuote(reply("Please find attached our quote.", [pdf("Quote-1042.pdf")]), USER),
    ).toBe(true);
    expect(deliversQuote(reply("견적서 첨부드립니다.", [pdf("견적서_간판.pdf")]), USER)).toBe(true);
    expect(deliversQuote(reply("Our quote is $450."), USER)).toBe(true);
    expect(deliversQuote(reply("견적 금액은 450만원입니다."), USER)).toBe(true);
    // ...and nothing the reworked rules add.
    expect(deliversQuote(reply("견적서 보내드립니다.", [pdf("scan0012.pdf")]), USER)).toBe(false);
    expect(deliversQuote(reply("The total is $1,240 for 500 flyers."), USER)).toBe(false);
    expect(deliversQuote(reply("Here is the quote: https://quotes.example.com/q/1"), USER)).toBe(
      false,
    );
  });

  // HTML-only bodies the bounded extraction may read differently from main's
  // unbounded one: the customer is kept instead.
  function htmlOnly(markup: string, attachments: Attachment[] = []) {
    return quoteCaseMessage({
      id: "html",
      lang: "en",
      delivers: false,
      form: "",
      subject: "Re: Quote",
      html: markup,
      attachments,
    });
  }
  const QUOTED = "<p>Attached is our quote.</p>";
  const FILLER = "x".repeat(125_000);

  it.each([
    [
      "a long style attribute before class=gmail_quote",
      `<p>Thanks, noted.</p><div style="${"margin:0;".repeat(60)}" class="gmail_quote">${QUOTED}</div>`,
    ],
    [
      "a 260-character class list ending in gmail_quote",
      `<p>Thanks, noted.</p><div class="${"a".repeat(260)} gmail_quote">${QUOTED}</div>`,
    ],
    [
      "a 125k comment and then a hedge",
      `${QUOTED}<!-- ${FILLER} --><p>I will send the final quote tomorrow.</p>`,
    ],
    [
      "a 125k style block and then a hedge",
      `${QUOTED}<style>.a{content:"${FILLER}"}</style><p>I will send the final quote tomorrow.</p>`,
    ],
    [
      "a 125k data-URI image and then a hedge",
      `${QUOTED}<img src="data:image/png;base64,${FILLER}"><p>I will send the final quote tomorrow.</p>`,
    ],
    [
      "a 125k comment and then a retraction",
      `${QUOTED}<!-- ${FILLER} --><p>Wrong quote, sent in error.</p>`,
    ],
    [
      "an upper-case class after a long upper-case style attribute",
      `<div>Thanks, see below.</div><DIV STYLE="COLOR:RED;${"MARGIN:0;".repeat(45)}" CLASS="GMAIL_QUOTE">Attached is our quote.</DIV>`,
    ],
    [
      "a mixed-case class at the end of a 260-character class list",
      `<div>Thanks, see below.</div><div class="${"abc ".repeat(65)}Gmail_Quote">Attached is our quote.</div>`,
    ],
  ])("keeps the customer on %s, whatever the flags", (_name, markup) => {
    const message = htmlOnly(markup, [pdf("Quote-1042.pdf")]);
    expect(deliversQuote(message, USER)).toBe(false);
    openFlags(true, true);
    expect(deliversQuote(message, USER)).toBe(false);
  });

  it("keeps the customer where main delivers, when the uncut quoted history holds a hedge", () => {
    // Main cuts at the upper-case class and reads only the first line; the
    // bounded pattern misses the cut, so the guard answers instead of guessing.
    const markup = `<div>Please find attached our quote.</div><DIV STYLE="${"MARGIN:0;".repeat(45)}" CLASS="GMAIL_QUOTE">Will you send the quote tomorrow?</DIV>`;
    const message = htmlOnly(markup, [pdf("quote.pdf")]);
    expect(mainDeliversQuote(message)).toBe(true);
    expect(deliversQuote(message, USER)).toBe(false);
  });

  it("still reads an ordinary HTML reply as main does", () => {
    const markup = `<div dir="ltr">Please find attached our quote.</div><div class="gmail_quote"><blockquote>Can you send a quote?</blockquote></div>`;
    const message = htmlOnly(markup, [pdf("Quote-1042.pdf")]);
    expect(mainDeliversQuote(message)).toBe(true);
    expect(deliversQuote(message, USER)).toBe(true);
  });

  it.each([
    [
      "a brochure next to thanks for another shop's quote",
      "Thanks for sending over the quote from PrintCo. Attached is our brochure.",
      [pdf("Doc1.pdf")],
    ],
    [
      "another shop's quote sent back",
      "I've attached the quote from PrintCo that you forwarded, with my notes on what's missing.",
      [pdf("PrintCo.pdf")],
    ],
    [
      "a quote that is not in the portal yet",
      "Your quote isn't in the portal yet. You can check here later: https://shop.example.com/quotes/88213",
      [],
    ],
    ["a blank form", "견적서 양식 첨부드립니다. 작성해서 회신 부탁드립니다.", [pdf("양식.pdf")]],
    [
      "a blank form named as a quote",
      "견적서 양식 첨부드립니다. 작성해서 회신 부탁드립니다.",
      [pdf("견적서_양식.pdf")],
    ],
    ["a link to an online quote page", "在线报价请点这里：https://shop.example.com/baojia", []],
    [
      "a quote that main closed and is not final",
      "Attached is our quote, but it's not final.",
      [pdf("quote-1042.pdf")],
    ],
  ] as const)("keeps the customer on %s with both flags open", (_name, text, files) => {
    openFlags(true, true);
    expect(deliversQuote(reply(text, [...files]), USER)).toBe(false);
  });
});

describe("the two flags", () => {
  const priced = reply("The total is $1,240 for 500 flyers.");
  const neutral = reply("Quote attached.", [pdf("scan0012.pdf")]);
  const linked = reply("Here is the quote: https://quotes.example.com/q/1");
  const named = reply("Please find attached our quote.", [pdf("Quote-1042.pdf")]);

  it("unset: main's rule decides", () => {
    expect(deliversQuote(named, USER)).toBe(true);
    expect(deliversQuote(neutral, USER)).toBe(false);
    expect(deliversQuote(linked, USER)).toBe(false);
    expect(deliversQuote(priced, USER)).toBe(false);
  });

  it("QUOTE_EVIDENCE_V2_ENABLED adds neutral file names and links, not prices", () => {
    openFlags(true, false);
    expect(deliversQuote(neutral, USER)).toBe(true);
    expect(deliversQuote(linked, USER)).toBe(true);
    expect(deliversQuote(priced, USER)).toBe(false);
  });

  it("QUOTE_PRICE_EVIDENCE_ENABLED adds prices only", () => {
    openFlags(false, true);
    expect(deliversQuote(priced, USER)).toBe(true);
    expect(deliversQuote(neutral, USER)).toBe(false);
  });

  it("each flag opens to everyone or to the rollout cohort only", () => {
    vi.stubEnv(PRICE_FLAG, "true");
    expect(deliversQuote(priced, USER)).toBe(true);
    // Without a user there is no one to open it to.
    expect(deliversQuote(priced)).toBe(false);
    vi.stubEnv(PRICE_FLAG, "cohort");
    vi.stubEnv(V2_FLAG, "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    expect(deliversQuote(priced, USER)).toBe(false);
    expect(deliversQuote(neutral, USER)).toBe(false);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", `someone-else,${USER}`);
    expect(deliversQuote(priced, USER)).toBe(true);
    expect(deliversQuote(neutral, USER)).toBe(true);
  });

  it("counts once per sent message, without mail data, what a closed flag held back", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const price = { ...priced, id: "shadow-price" };
    const file = { ...neutral, id: "shadow-file" };
    for (let run = 0; run < 3; run++) {
      deliversQuote(price, USER);
      deliversQuote(file, USER);
      deliversQuote(named, USER);
    }
    const lines = log.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes("shadow=1"));
    log.mockRestore();
    expect(lines).toHaveLength(2);
    expect(lines.join(" ")).toContain(PRICE_FLAG);
    expect(lines.join(" ")).toContain(V2_FLAG);
    expect(lines.join(" ")).not.toMatch(/1,240|scan0012|shadow-/);
  });

  it.each([
    [
      "a word for the customer in the price sentence",
      "Okay, so the ceiling on your side is $2,000 for all four window panels.",
    ],
    ["the most the customer can go", "So the most you can go is $900 total. Leave it with me."],
    [
      "a price at the other place",
      "It's $2,000 for all four panels at the other place. Bear with me while I price ours.",
    ],
    ["Korean: the customer's side", "고객님 쪽 상한이 총 200만원이군요."],
    ["Chinese: the customer's side", "您那边的上限是总共2000元。"],
    [
      "a price followed by a conversation",
      "The total is $500. We open at nine. The shop is next to the bakery. Parking is behind.",
    ],
  ])("both open: keeps the customer on %s", (_name, text) => {
    openFlags(true, true);
    expect(deliversQuote(reply(text), USER)).toBe(false);
  });
});

/** The reworked rules themselves, whatever the flags say. */
const rules = (message: Parameters<typeof quoteDeliveryEvidence>[0]) =>
  quoteDeliveryEvidence(message) !== null;

describe("Korean tense: 보내드립니다 (now) against 보내드리겠습니다 (later)", () => {
  it("delivers on the present form with a file, whatever the file is called", () => {
    expect(rules(reply("견적서 보내드립니다.", [pdf("scan0012.pdf")]))).toBe(true);
    expect(rules(reply("견적서 송부드립니다.", [pdf("20261103.pdf")]))).toBe(true);
    expect(rules(reply("견적서 전달드립니다.", [pdf("문서1.pdf")]))).toBe(true);
    expect(rules(reply("견적서 첨부합니다.", [image("IMG_1234.jpg")]))).toBe(true);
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
    expect(rules(reply(text, [pdf("견적서.pdf")]))).toBe(false);
    expect(rules(reply(text, [pdf("scan0012.pdf")]))).toBe(false);
  });

  it("keeps the customer when the present form has no file, price or link", () => {
    expect(rules(reply("견적서 보내드립니다."))).toBe(false);
  });

  it("reads a promise that depends on the customer as a courtesy", () => {
    expect(
      rules(reply("견적서 첨부드립니다. 수정이 필요하시면 다시 보내드리겠습니다.", [pdf("a.pdf")])),
    ).toBe(true);
    // The same courtesy does not turn a promise into a delivery.
    expect(
      rules(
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
    expect(rules(reply(delivered, [pdf("Quote.pdf")]))).toBe(true);
    expect(rules(reply(delivered, [pdf("Quote.pdf")], "Fwd: Quote"))).toBe(false);
    expect(rules(reply(delivered, [pdf("Quote.pdf")], "Automatic reply: Quote"))).toBe(false);
    expect(rules(reply(`I am out of the office until Monday. ${delivered}`))).toBe(false);
  });
});

describe("review: a reply delivers only this customer's price for this job, with no open condition", () => {
  it.each([
    [
      "a setup fee while the job depends on the art",
      "Setup is $40 flat. The print itself depends on colors, I need to see the art first.",
      [],
    ],
    [
      "an hourly rate",
      "We charge $75/hr for design. I'd need to see the logo to tell you how long it'd take.",
      [],
    ],
    [
      "a sample price before the quote",
      "The sample pack is $15 if you'd like to see materials first. I'll work up the banner quote once you pick.",
      [],
    ],
    [
      "a promise that waits on the customer",
      "If you can get me the sizes today I'll have the quote to you tomorrow. Design time is $60/hr.",
      [],
    ],
    [
      "a base rate per square metre",
      "견적 문의 감사합니다. 저희는 1㎡당 15,000원 기준입니다. 사이즈 알려주세요.",
      [],
    ],
    ["a proofing fee before the real price", "打样费50元，大货价格等打样确认后报给您", []],
    [
      "a rough figure that needs the size",
      "대략 30만원 정도 나올 것 같은데 사이즈 확인해야 정확히 나옵니다",
      [],
    ],
    [
      "a price list sent ahead of the quote",
      "等您确认数量后给您报价，价格表先发您参考",
      [pdf("价格表2026.pdf")],
    ],
    [
      "a mixed-language price list",
      "Price list 见附件, 具体 quote 等您确认数量后发",
      [pdf("pricelist.pdf")],
    ],
    [
      "a signature link naming quotes",
      "Got it, thanks. Let me look at the file.\n\nMike Torres\nTorres Print & Sign\n555-0142\nQuotes & pricing: https://torresprint.example.com/quotes",
      [],
    ],
    [
      "a Korean signature link",
      "문의 감사합니다. 담당자 확인 후 회신드리겠습니다.\n\n한빛기획 | 02-000-0000\n실시간 견적 바로가기 https://hanbit.example.com/estimate",
      [],
    ],
    [
      "a Chinese signature link",
      "收到，谢谢。\n\n李明\n明亮广告\n在线报价：https://mingliang.example.com/baojia",
      [],
    ],
    [
      "a signature tagline with a price",
      "Got it, will check.\n\nMike | Mike's Signs\nBanners $49 each this month only!",
      [],
    ],
    ["a Korean tagline with a price", "확인했습니다.\n\n한빛기획\n명함 200매 5,500원입니다!", []],
    [
      "a signature with no blank line above it",
      "Thanks for reaching out!\nJamie\nSignWorks - free quotes at https://signworks.example.com/quote",
      [],
    ],
    [
      "another client's quote",
      "Attached is what we did for a similar client, their quote came to $900 but yours will differ. I'll measure Tuesday.",
      [image("sample job.jpg")],
    ],
    [
      "a supplier's quote",
      "Here's the quote from my vinyl supplier so you can see my cost. I'll mark it up and send yours tonight.",
      [pdf("supplier quote.pdf")],
    ],
    [
      "an expired quote",
      "The $450 quote I gave you in October has expired. I'll need to requote with current material costs.",
      [],
    ],
    [
      "a ballpark with a file",
      "here's a ballpark estimate, final after site visit",
      [pdf("estimate.pdf")],
    ],
    [
      "a promise next to validity wording",
      "The quote will be sent tomorrow and is valid for 30 days. Terms attached.",
      [pdf("Terms.pdf")],
    ],
    [
      "a fee next to work still to price",
      "Installation is $120 flat, the sign itself I still have to price up.",
      [],
    ],
    [
      "a day rate and a question",
      "Our day rate is $400. How many days do you think the shoot needs?",
      [],
    ],
    [
      "a rate card ahead of the quote",
      "Here's our standard rate card, I'll put your quote together this week.",
      [pdf("ratecard.pdf")],
    ],
    [
      "a bold Outlook header as plain text",
      "Thanks, looking into it.\n\n*From:* Dana Whitfield\n*Sent:* Monday\n\nOur total is $500 for the job.",
      [],
    ],
    [
      "a date-and-name reply header",
      "Thanks, looking into it.\n\n12/14/2026 3:02 PM, Dana Whitfield:\nOur total is $500 for the job.",
      [],
    ],
    [
      "a German reply header",
      "Danke.\n\nAm 14.12.2026 um 15:02 schrieb Dana Whitfield:\nOur total is $500 for the job.",
      [],
    ],
  ] as const)("keeps the customer on %s", (_name, text, attachments) => {
    expect(quoteDeliveryEvidence(reply(text, [...attachments]))).toBeNull();
  });

  it.each([
    ["a bare price", "$85", []],
    ["a short all-in price", "No problem. $120 all in.", []],
    ["a bare Korean price", "35만원이요", []],
    [
      "a table under an opening thank-you",
      "Hi Dana,\nThank you!\n\nDesign: $1,800\nHosting: $180\nTotal: $1,980",
      [],
    ],
    [
      "the final quote that replaces a draft",
      "Attached is the final quote, replacing the draft I sent Monday.",
      [pdf("quote.pdf")],
    ],
    [
      "a reply after leave",
      "Sorry for the slow reply, I was on leave last week. Quote attached.",
      [pdf("quote.pdf")],
    ],
    ["Traditional Chinese", "報價單如附件，請查收", [pdf("a.pdf")]],
    ["a unit price with the total", "一条45元，10条400元", []],
    ["a new price next to the old one", "Updated price for 60 guests: $2,340 (was $2,700).", []],
    ["a price that includes shipping", "A5 전단지 2,000매 견적은 배송비 포함 98,000원입니다.", []],
    [
      "a delivered quote above a signature",
      "Hi Dana,\n\nTotal for 300 mugs: $1,050 delivered.\n\nJamie\nMugWorks | 555-0100\nhttps://mugworks.example.com",
      [],
    ],
    [
      "a quote link two sentences up",
      "I've put your quote online. You can view and accept it here:\nhttps://example.com/quotes/view?id=20931",
      [],
    ],
  ] as const)("still delivers on %s", (_name, text, attachments) => {
    expect(quoteDeliveryEvidence(reply(text, [...attachments]))).not.toBeNull();
  });
});

describe("review: a price the reply takes back is not this customer's quote", () => {
  it.each([
    [
      "an English retraction",
      "Sorry, the $1,200 quote I just sent was for another customer, please ignore it. Yours is still being prepared.",
      [],
    ],
    [
      "a Korean wrong send",
      "앞서 보낸 메일의 45만원은 다른 분 견적이 잘못 간 겁니다. 고객님 건은 아직입니다.",
      [],
    ],
    [
      "a Chinese wrong send",
      "刚才发的报价3500元是另一位客户的，发错了，请忽略。您的还在整理。",
      [],
    ],
    [
      "a Traditional Chinese wrong send",
      "剛才寄的報價單是別的客戶的，金額NT$42,000請忽略，您的報價還沒好。",
      [pdf("報價單.pdf")],
    ],
    [
      "a wrongly attached file",
      "방금 보내드린 견적서는 잘못 첨부된 파일입니다. 무시해 주세요.",
      [pdf("견적서.pdf")],
    ],
    [
      "a quote to disregard",
      "Please disregard the attached quote, it has the wrong quantities.",
      [pdf("Quote.pdf")],
    ],
    [
      "inline answers in caps",
      "Answers below in caps.\n\nHow much for 200 shirts? The other shop said $900.\nDEPENDS ON THE PRINT, WILL CHECK.",
      [],
    ],
    [
      "inline answers in Korean",
      "아래에 빨간색으로 답변 달았습니다.\n\n200장 얼마인가요? 다른 곳은 90만원이라고 합니다.\n확인 후 말씀드리겠습니다.",
      [],
    ],
  ] as const)("keeps the customer on %s", (_name, text, attachments) => {
    expect(quoteDeliveryEvidence(reply(text, [...attachments]))).toBeNull();
  });

  it.each([
    "we can do the 200 shirts at 7.25 each, so 1450 all in",
    "That'd be $45 each, min 12.",
    "comes out to 310 even, tax included",
    "每平米35元，总价1400元",
    "灯箱做下来2600块，包安装",
    "三千五百元",
    "32에 해드릴게요",
  ])("still delivers on %s", (text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBe("price");
  });
});

describe("the same rule in English, Korean and Chinese", () => {
  it.each([
    ["en: a named third party's price", "PrintCo's quote is $380 total for 20 signs."],
    ["ko: a named third party's price", "타사 견적은 20개 총 38만원입니다."],
    ["zh: a named third party's price", "别家报价是20个总共3800元。"],
    [
      "en: a promise to get back",
      "PrintCo's quote is $380 total for 20 signs. We'll see what we can do and get back to you.",
    ],
    [
      "ko: a promise to get back",
      "타사 견적은 20개 총 38만원이네요. 확인해 보고 다시 연락드리겠습니다.",
    ],
    ["zh: a promise to get back", "别家报价是20个总共3800元。我们看一下，回头联系您。"],
    ["en: a denied price", "The total isn't $480."],
    ["ko: a denied price", "금액은 48만원이 아닙니다."],
    ["zh: a denied price", "总价不是4800元。"],
    [
      "en: a denied price and a recalculation",
      "The price is not $480. I'll recalculate and send it over.",
    ],
    [
      "ko: a denied price and a recalculation",
      "금액은 48만원이 아닙니다. 다시 계산해서 보내드릴게요.",
    ],
    ["zh: a denied price and a recalculation", "价格不是4800元。我重新算一下再发您。"],
    ["en: a retraction with no new price", "Ignore the earlier one, I had the wrong size."],
    ["ko: a retraction with no new price", "앞서 보낸 건 무시해 주세요."],
    ["zh: a retraction with no new price", "之前那份请忽略，尺寸弄错了。"],
    [
      "en: a retraction while the quote is not ready",
      "Ignore the earlier one. Yours is still being prepared, the total will be around $480.",
    ],
  ])("keeps the customer on %s", (_name, text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBeNull();
  });

  it.each([
    [
      "en",
      "Ignore the earlier one, I had the wrong size. The correct total is $480 for all four panels, installed.",
    ],
    ["ko", "앞서 보낸 건 무시해 주세요. 정확한 금액은 총 48만원입니다"],
    ["zh", "之前那份请忽略，尺寸弄错了。正确的总价是4800元。"],
  ])("delivers on a retraction followed by the correct price (%s)", (_lang, text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBe("price");
  });
});

describe("price evidence: no promise anywhere in the reply, and the shop's own figure", () => {
  it.each([
    [
      "en: the customer's budget echoed, with a promise",
      "Noted that you're working with $1,500 total for the banners. I'll see what we can fit in that and send a proposal next week.",
    ],
    [
      "en: the customer's budget echoed",
      "Noted that you're working with $1,500 total for the banners.",
    ],
    ["en: their quote", "They quoted $900 total."],
    [
      "en: our total, but more is promised",
      "The total is $500. I'll call you tomorrow to go over the rest.",
    ],
    [
      "ko: the customer's budget echoed, with a promise",
      "고객님 예산이 총 150만원이라고 하셨죠. 맞춰볼 수 있는지 확인 후 다음 주에 연락드리겠습니다.",
    ],
    ["ko: a price the customer got elsewhere", "그쪽에서 받으신 가격이 총 28만원이군요."],
    [
      "zh: a price another company gave, with a promise",
      "广告公司A给的价格是2800元，我看到了。我们能不能做先问问老板，明天答复。",
    ],
    ["zh: a price another company gave", "广告公司A给的价格是2800元，我看到了。"],
    ["zh: their price, ours tomorrow", "他们给的价格是2800元。我们的明天报给您。"],
  ])("keeps the customer on %s", (_name, text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBeNull();
  });

  it.each([
    ["en: a corrected figure", "The total isn't $720 - it's $790."],
    ["ko: a corrected figure", "72만원이 아니고요, 78만원입니다"],
    ["zh: a corrected figure", "不是1500元，是1650元"],
    ["en: our own total at their price", "We can match their price: $900 total."],
    ["zh: our own total at their price", "我们可以按他们的价格做，总价8600元"],
    ["en: a total for the order", "The total is $1,240 for 500 flyers."],
    ["en: a price with a ready date", "We can do it for $300, ready Thursday."],
  ])("delivers on %s", (_name, text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBe("price");
  });
});

describe("a price that only says whose quote it is", () => {
  it.each([
    "Your quote for 60 T-shirts is $690.",
    "Here is your quote for 60 staff T-shirts: $690 total.",
    "Hi Ben,\n\nHere's your quote: $690\n\nThanks,\nDana",
    "Hi Ben, your quote for the 60 shirts comes to $690 plus tax. Let me know if you'd like to go ahead.",
    "Your estimate is $690 all in.",
    "고객님 견적은 69만원입니다.",
    "고객님의 티셔츠 60장 견적은 690,000원입니다.",
    "您的报价是4800元。",
  ])("delivers: %s", (text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBe("price");
  });
  it.each([
    "Got it, quote coming today.",
    "Your quote from PrintCo is $690.",
    "Your quote is $690 over our price.",
    "Your quote for 60 shirts is from $690.",
    "Your ballpark quote is $690.",
    "Your quote for 60 shirts is $690 if you supply the artwork.",
    "Your quote for 60 shirts is $690. I will confirm tomorrow.",
    "Is your quote $690?",
    "Your last quote was $690.",
    "Your quote should be $690.",
    "Your quote for the setup fee is $40.",
    "Your quote for 60 shirts is not $690.",
    "Your quote is $690 per shirt.",
    "Your other quote is $690.",
  ])("keeps the customer: %s", (text) => {
    expect(quoteDeliveryEvidence(reply(text))).toBeNull();
  });
});

describe("attachment evidence is a denylist of file names", () => {
  it.each([
    "notes.pdf",
    "scan0012.pdf",
    "Q10233.pdf",
    "IMG_1234.jpg",
    "document.pdf",
  ])("counts %s next to a statement that hands over the quote", (name) => {
    expect(quoteDeliveryEvidence(reply("Quote attached.", [pdf(name)]))).toBe("attachment");
  });

  it.each([
    "W9.pdf",
    "w-9 form.pdf",
    "NDA_signed.pdf",
    "contract.pdf",
    "tax-form.pdf",
    "receipt_88.pdf",
    "site photo.jpg",
    "logo.png",
    "art.pdf",
    "artwork_v2.pdf",
    "proof.pdf",
    "sample.pdf",
    "catalog.pdf",
    "brochure.pdf",
    "terms.pdf",
    "invoice-88.pdf",
    "pricelist.pdf",
    "단가표.pdf",
    "supplier quote.pdf",
    "견적요청서.pdf",
  ])("does not count %s", (name) => {
    expect(quoteDeliveryEvidence(reply("Quote attached.", [pdf(name)]))).toBeNull();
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

  it("stays linear on an HTML-only body of unclosed tags", () => {
    // 190 KB of "<div class='" took 6.3 s before the boundary regex was bounded.
    const html = "<div class='".repeat(15_800);
    const message = {
      id: "html",
      payload: {
        mimeType: "text/html",
        filename: "",
        headers: [{ name: "Subject", value: "Re: Quote" }],
        body: { size: html.length, data: Buffer.from(html).toString("base64url") },
      },
    };
    const started = process.cpuUsage();
    expect(deliversQuote(message)).toBe(false);
    const { user, system } = process.cpuUsage(started);
    expect((user + system) / 1_000).toBeLessThan(1_000);
  });
});

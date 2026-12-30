/** Policy v3.6 on: what stops a fraud suspicion from being dropped. Synthetic mail. */
import { describe, expect, it, vi } from "vitest";
import { extractFacts } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { asksToCall, htmlLinkHostsOf, linkHostsOf } from "../judge/v3/mail-links.js";
import { laneFromFactsV3, type PolicyInput } from "../judge/v3/policy.js";
import { NEW_SENDER } from "../judge/v3/relationship.js";
import { buildFactsMailInput, shadowMailFromRaw } from "../judge/v3/shadow.js";

const PAY = "Harbor Pay <service@harborpay.example>";
const GOOGLE = "Google <no-reply@accounts.google.com>";
const a = (href: string) => `<p>Hello</p><a class="b" href="${href}">Review it</a>`;

describe("links behind a word (HTML)", () => {
  it.each([
    ["own domain", a("https://www.harborpay.example/activity"), "own"],
    ["own domain, no scheme", a("//harborpay.example/x"), "own"],
    ["own mail address", a("mailto:help@harborpay.example?subject=x"), "own"],
    ["no link", "<p>Open the app.</p><img src='https://cdn.example/x.png'>", "none"],
    ["a place in the mail", a("#top"), "none"],
    ["another domain", a("https://harborpay-verify.example/login"), "foreign"],
    ["another domain, single quotes", "<a href='https://evil.example'>x</a>", "foreign"],
    ["another domain, no quotes", "<a href=https://evil.example>x</a>", "foreign"],
    ["written in entities", a("&#104;ttps&colon;//evil&period;example/"), "foreign"],
    ["split by a line break", a("https://ev\nil.example/"), "foreign"],
    ["a form", '<form action="https://evil.example/post"><button>OK</button></form>', "foreign"],
    ["a script", a("javascript:alert(1)"), "foreign"],
    ["a call", a("tel:+18885550143"), "foreign"],
    ["another address", a("mailto:agent@evil.example"), "foreign"],
    ["a base", `<base href="/">${a("https://harborpay.example")}`, "foreign"],
    ["a refresh", '<meta http-equiv="refresh" content="0;url=//evil.example">', "foreign"],
    ["one bad among good", a("https://harborpay.example") + a("https://evil.example"), "foreign"],
  ])("%s", (_name, html, expected) => {
    expect(htmlLinkHostsOf(PAY, html)).toBe(expected);
  });
});

describe("a genuine domain that leads elsewhere", () => {
  it.each([
    ["users' pages", GOOGLE, "https://sites.google.com/view/secure-check"],
    ["a user's form", GOOGLE, "https://docs.google.com/forms/d/e/x/viewform"],
    ["a user's blog", "네이버 <no-reply@naver.com>", "https://blog.naver.com/someone/1"],
    ["another tenant", "Acme <help@acme.zendesk.com>", "https://evil.zendesk.com/hc"],
    ["redirect", GOOGLE, "https://www.google.com/url?q=https://evil.example/login"],
    ["redirect, encoded", GOOGLE, "https://www.google.com/url?q=https%3A%2F%2Fevil.example"],
    [
      "redirect, encoded twice",
      PAY,
      "https://harborpay.example/r?x=https%253A%252F%252Fevil.example",
    ],
    ["redirect, bare host", PAY, "https://harborpay.example/go?url=evil.example"],
    ["redirect, no scheme", PAY, "https://harborpay.example/out?to=//evil.example/a"],
    ["amp page", GOOGLE, "https://www.google.com/amp/s/evil.example/a"],
  ])("%s", (_name, from, link) => {
    expect(linkHostsOf(from, `Review it: ${link} now`)).toBe("foreign");
    expect(htmlLinkHostsOf(from, a(link.replaceAll("&", "&amp;")))).toBe("foreign");
  });

  it.each([
    [
      GOOGLE,
      "https://myaccount.google.com/notifications?rfn=20&continue=https://myaccount.google.com",
    ],
    [PAY, "https://harborpay.example/signin?return_url=%2Factivity%2F123"],
    [PAY, "https://harborpay.example/r?next=https%3A%2F%2Fwww.harborpay.example%2Fhome"],
    ["Acme <help@acme.zendesk.com>", "https://acme.zendesk.com/hc/requests/12"],
  ])("%s keeps its own link %s", (from, link) => {
    expect(linkHostsOf(from, link)).toBe("own");
  });
});

describe("asksToCall", () => {
  it.each([
    "If you did not authorise this, call +1 (888) 555-0143 now",
    "Our toll-free line: 1-888-555-0143",
    "본인이 아니면 1588-0000 으로 전화 주세요",
    "고객센터(02-555-0100)로 연락 바랍니다",
    "如非本人操作，请致电 400-820-0000",
  ])("%s", (text) => expect(asksToCall(text)).toBe(true));

  it.each([
    "A new device signed in on 2026-12-10 at 14:05.",
    "Order 1218-07 was refunded: 1,280,000 KRW",
    "Card ending 4242 was used. Open the app.",
    "We will call you back.",
    "카드 승인 38,000원 12/10 14:05",
  ])("not: %s", (text) => expect(asksToCall(text)).toBe(false));
});

const at = new Date("2026-12-10T05:00:00.000Z");
const facts: FactsV1 = {
  asks: [{ kind: "review", object: "payment", due: null, evidence: "until you confirm it" }],
  addressedTo: "me_direct",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: ["security_alert", "phishing_suspect"],
  kind: "notification",
  ambiguous: false,
};
const cleared: PolicyInput = {
  facts,
  relationship: { ...NEW_SENDER, inboundCount: 12, firstSeenAt: "2026-08-01T00:00:00.000Z" },
  senderAuthenticated: true,
  decidedAt: at,
  version: "v3.7",
  alert: "held",
  linkHosts: "own",
  htmlLinkHosts: "own",
  wantsSecretByReply: false,
  asksToCall: false,
};

describe("a suspected alert from a known, proven sender", () => {
  const lane = (over: Partial<PolicyInput>) => laneFromFactsV3({ ...cleared, ...over }).lane;

  it("rings only when the text and the HTML both stay at home and no number is given", () => {
    expect(lane({})).toBe("PUSH");
    expect(lane({ htmlLinkHosts: "none" })).toBe("PUSH");
    for (const doubt of [
      { htmlLinkHosts: "foreign" },
      { htmlLinkHosts: undefined },
      { linkHosts: "foreign" },
      { asksToCall: true },
      { asksToCall: undefined },
    ] as const) {
      expect(lane(doubt)).toBe("QUEUE");
    }
  });
});

describe("the HTML part reaches the signals", () => {
  const raw = {
    from: PAY,
    to: "me@acme.example",
    subject: "Payment on hold",
    snippet: "",
    body: "We hold a payment until you confirm it.",
    labels: [],
    attachments: [],
    receivedAt: at,
    dmarcPass: true,
  };
  const signalsOf = async (over: Record<string, unknown>) => {
    const mail = shadowMailFromRaw("e1", { ...raw, ...over } as never);
    const { input } = await buildFactsMailInput("u1", mail, {
      userContext: async () => ({ userAddresses: ["me@acme.example"], timeZone: "Asia/Seoul" }),
      repliedAfter: async () => null,
    } as never);
    const complete = vi.fn().mockResolvedValue({
      model: "m",
      choices: [{ message: { content: JSON.stringify(facts) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    return (await extractFacts(input, { complete })).signals;
  };

  it("from the HTML, from a body that is HTML (Outlook), and not at all without either", async () => {
    expect((await signalsOf({ htmlBody: a("https://evil.example") })).htmlLinks).toBe("foreign");
    expect((await signalsOf({ htmlBody: "" })).htmlLinks).toBe("none");
    const outlook = { htmlBody: "", body: a("https://evil.example") };
    expect((await signalsOf(outlook)).htmlLinks).toBe("foreign");
    expect(await signalsOf({})).not.toHaveProperty("htmlLinks");
  });

  it("is not kept: a queued mail holds the answer, not the HTML", () => {
    const html = `${a("https://harborpay.example")}<!-- marker -->`;
    const mail = shadowMailFromRaw("e1", { ...raw, htmlBody: html } as never);
    expect(mail.htmlLinks).toBe("own");
    expect(JSON.stringify(mail)).not.toContain("marker");
    const huge = shadowMailFromRaw("e2", { ...raw, htmlBody: " ".repeat(500_001) } as never);
    expect(huge.htmlLinks).toBe("foreign");
  });
});

it.each([
  ["open quotes", '<a href="'.repeat(25_000)],
  ["single quotes", "<a href='x ".repeat(20_000)],
  ["links", '<a href="https://a.example/x?u=%2525">'.repeat(6_000)],
  ["percent signs", `https://harborpay.example/${"%25".repeat(70_000)}`],
  ["slashes", `https://harborpay.example/${"//".repeat(100_000)}`],
  ["entities", `<a href="${"&#104;".repeat(35_000)}">`],
  ["digits after call", `call ${"1 ".repeat(100_000)}`],
  ["calls", "call 1-".repeat(30_000)],
  ["at signs", `<a href="mailto:${"@a".repeat(100_000)}">`],
])("stays fast on 200,000 characters of %s", (_name, text) => {
  const started = performance.now();
  linkHostsOf(PAY, text);
  htmlLinkHostsOf(PAY, text);
  asksToCall(text);
  expect(performance.now() - started).toBeLessThan(1500);
});

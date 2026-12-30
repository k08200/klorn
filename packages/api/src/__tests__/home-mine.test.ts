/**
 * Which QUEUE mail is the user's own matter (judge/v3/home-mine.ts). Every mail
 * here is made up.
 */
import { describe, expect, it } from "vitest";
import { type HomeMineInput, homeMineReason } from "../judge/v3/home-mine.js";
import type { FactsV1, RelationshipSnapshot } from "../judge/v3/policy-types.js";

const ask = (over: Partial<FactsV1["asks"][number]> = {}) => ({
  kind: "reply" as const,
  object: "the date",
  due: null,
  evidence: "Which date suits you?",
  ...over,
});
const facts = (over: Partial<FactsV1> = {}): FactsV1 => ({
  asks: [ask()],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [],
  kind: "work_thread",
  ambiguous: false,
  ...over,
});
const met = { sentCount: 3, inboundCount: 5 } as RelationshipSnapshot;
const never = { sentCount: 0, inboundCount: 0 } as RelationshipSnapshot;
const mail = (over: Partial<HomeMineInput> = {}): HomeMineInput => ({
  facts: facts(),
  signals: null,
  relationship: met,
  senderAuthenticated: true,
  subject: "Visit",
  text: "Which date suits you?",
  ...over,
});

describe("homeMineReason", () => {
  it("takes a person's question and a person's choice", () => {
    expect(homeMineReason(mail())).toBe("answer");
    expect(homeMineReason(mail({ facts: facts({ asks: [ask({ kind: "decide" })] }) }))).toBe(
      "decide",
    );
  });

  it("leaves out what waits for nobody, or for somebody else", () => {
    const out: Partial<HomeMineInput>[] = [
      { facts: facts({ asks: [] }) },
      { facts: facts({ threadTurn: "theirs" }) },
      { facts: facts({ addressedTo: "me_cc" }) },
      { facts: facts({ addressedTo: "bulk" }) },
      { facts: facts({ kind: "newsletter" }) },
      { signals: { asksSomeoneElse: true } },
    ];
    for (const over of out) expect(homeMineReason(mail(over))).toBeNull();
  });

  it("never takes a suspected scam, spam or a failed sender check", () => {
    expect(homeMineReason(mail({ facts: facts({ risk: ["phishing_suspect"] }) }))).toBeNull();
    expect(homeMineReason(mail({ signals: { spam: true } }))).toBeNull();
    expect(homeMineReason(mail({ senderAuthenticated: false }))).toBeNull();
    // No verdict is not a failed one.
    expect(homeMineReason(mail({ senderAuthenticated: null }))).toBe("answer");
  });

  it.each([
    "As agreed, please send the 40 samples.",
    "통화드린 대로 샘플 40개 보내 주세요.",
    "按照我们之前的约定，请寄出40件样品。",
  ])("an agreement claimed by a stranger stays in QUEUE: %s", (text) => {
    expect(homeMineReason(mail({ text, relationship: never }))).toBeNull();
    expect(homeMineReason(mail({ text }))).toBe("answer");
  });

  it.each([
    "Your domain expires on 3 January. Renew it to keep it.",
    "도메인이 1월 3일에 만료됩니다. 갱신해 주세요.",
    "您的域名将于1月3日到期，请续费。",
  ])("a notice comes only when something is lost: %s", (text) => {
    const notice = facts({ kind: "notification", threadTurn: "none", asks: [ask()] });
    expect(homeMineReason(mail({ facts: notice, text }))).toBe("act");
    expect(homeMineReason(mail({ facts: notice, text: "Rate your visit." }))).toBeNull();
    expect(homeMineReason(mail({ facts: notice, text: `Free trial. ${text}` }))).toBeNull();
  });

  it("takes a bill that must be paid, never a sign-in code", () => {
    const bill = (transaction: unknown) =>
      facts({ kind: "receipt", threadTurn: "none", transaction } as Partial<FactsV1>);
    const pay = bill({ kind: "invoice", actionRequired: true });
    const code = bill({ kind: "code", actionRequired: true });
    expect(homeMineReason(mail({ facts: pay, text: "Amount due" }))).toBe("act");
    expect(homeMineReason(mail({ facts: code, text: "Expires soon" }))).toBeNull();
  });

  it("a stranger who sells stays in QUEUE; a stranger who asks to buy comes", () => {
    const at = (text: string) => homeMineReason(mail({ text, relationship: never }));
    expect(at("We help studios grow. When can we talk?")).toBeNull();
    expect(at("저희는 전담 개발팀을 제공하고 있습니다. 통화 가능하실까요?")).toBeNull();
    expect(at("我们专注于包装盒生产，方便聊聊吗？")).toBeNull();
    expect(at("저희는 지점 12개를 운영합니다. 도입 비용이 얼마인가요?")).toBe("answer");
    expect(at("我们是一家茶饮品牌，想请您报价。")).toBe("answer");
  });

  it("a record of a finished payment is not a loss", () => {
    const record = facts({
      kind: "receipt",
      threadTurn: "none",
      transaction: { kind: "receipt", actionRequired: false } as FactsV1["transaction"],
    });
    expect(
      homeMineReason(mail({ facts: record, text: "If this was not you, we will suspend it." })),
    ).toBeNull();
  });

  it.each([
    "How to return an item: keep the box and print the label.",
    "Avoid the queue and collect in store. The season is coming to an end.",
    "We found your lost parcel. Rate our service.",
    "Items to return, tips to stop squeaks and ways to end the day well.",
  ])("ordinary shop words are not a loss: %s", (text) => {
    const notice = facts({ kind: "notification", threadTurn: "none" });
    expect(homeMineReason(mail({ facts: notice, text }))).toBeNull();
  });
});

/**
 * The auto-tidy promotion rule (mail/auto-tidy-rule.ts): 20 ad and sponsorship
 * inquiries stay, 20 promotions go, and every protection keeps the mail. All
 * senders and subjects are made up.
 */

import { describe, expect, it } from "vitest";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import {
  decidePromotionTidy,
  hasAdMarker,
  type TidyContext,
  type TidyMail,
} from "../mail/auto-tidy-rule.js";

const facts = (over: Partial<FactsV1> = {}): FactsV1 => ({
  asks: [],
  addressedTo: "bulk",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "promotion",
  ambiguous: false,
  ...over,
});

const mail = (over: Partial<TidyMail> = {}): TidyMail => ({
  from: "Shop <deals@shop.example>",
  subject: "Winter sale: 40% off everything",
  labels: ["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"],
  isStarred: false,
  isRead: false,
  autoReadAt: null,
  repliedAt: null,
  hasListHeader: true,
  ...over,
});

const context = (over: Partial<TidyContext> = {}): TidyContext => ({
  tier: "SILENT",
  raisedSender: false,
  wroteToSender: false,
  repliedInThread: false,
  hasAutonomyGrant: false,
  hasFileAttachment: false,
  facts: facts(),
  ...over,
});

const outcome = (m: Partial<TidyMail>, c: Partial<TidyContext> = {}) =>
  decidePromotionTidy(mail(m), context(c)).outcome;

const kept = (m: Partial<TidyMail>, c: Partial<TidyContext> = {}) => {
  const decision = decidePromotionTidy(mail(m), context(c));
  return decision.outcome === "keep" ? decision.reason : decision.outcome;
};

const INQUIRIES = [
  "We'd like to advertise on your channel",
  "Sponsorship proposal for your newsletter",
  "Paid partnership inquiry",
  "Rates for a sponsored post?",
  "Interested in placing an ad on your site",
  "Collaboration with our brand",
  "Can we sponsor your next video?",
  "Media kit request",
  "Promo collaboration: 20% discount code for your followers",
  "Quick question about ad slots in January",
  "스폰서십 제안드립니다",
  "유튜브 채널 광고 문의드립니다",
  "블로그 협찬 문의",
  "광고 집행 관련 단가 문의",
  "제품 협찬 제안드려요",
  "인스타그램 공동구매 제안",
  "브랜디드 콘텐츠 제작 문의",
  "뉴스레터 광고 게재 문의드립니다",
  "무료 체험 제품 제공 및 리뷰 제안",
  "제휴 마케팅 제안의 건",
];

const PROMOTIONS: Array<[string, Partial<TidyMail>]> = [
  ["Winter sale: 40% off everything", {}],
  ["Last chance: free shipping ends tonight", {}],
  ["Your exclusive coupon is inside", {}],
  ["New arrivals picked for you", {}],
  ["Buy one, get one free", {}],
  ["Upgrade to Pro and save 50%", {}],
  ["Black Friday starts now", {}],
  ["Flash deal: 3 hours only", {}],
  ["Members save more this week", {}],
  ["Book now: flights from $49", {}],
  ["주말 특가 최대 70% 할인", {}],
  ["신규 회원 할인 쿠폰 도착", { labels: ["INBOX"] }],
  ["첫 달 무료 체험을 시작하세요", { labels: ["INBOX"] }],
  ["(광고) 겨울 정기 세일 안내", { labels: ["INBOX"], hasListHeader: false }],
  ["[광고] 오늘만 1+1", { labels: ["INBOX"], hasListHeader: false }],
  ["(광고)포인트 2배 적립", { labels: ["INBOX"], hasListHeader: false }],
  [" (광고) 신상품 출시 기념 할인", { labels: ["INBOX"], hasListHeader: false }],
  ["[광고][알림] 멤버십 특별 할인", { labels: ["INBOX"], hasListHeader: false }],
  ["Spring collection: view in browser", { labels: ["INBOX"] }],
  ["Clearance: up to 80% off", { hasListHeader: false }],
];

describe("ad and sponsorship inquiries stay", () => {
  it("covers 20 of them", () => expect(new Set(INQUIRIES).size).toBe(20));

  it.each(INQUIRIES)("a person's mail: %s", (subject) => {
    const written = {
      subject,
      from: "Mina Park <mina@brand.example>",
      labels: ["INBOX"],
      hasListHeader: false,
    };
    // Even when the judge silenced it and nothing else protects it.
    expect(kept(written, { facts: null })).toBe("no_bulk_evidence");
  });

  it.each(INQUIRIES)("sent through a mailing tool: %s", (subject) => {
    const ask = { kind: "reply" as const, object: "ad", due: null, evidence: subject };
    expect(outcome({ subject }, { facts: facts({ asks: [ask] }) })).toBe("keep");
    expect(outcome({ subject }, { facts: facts({ addressedTo: "me_direct" }) })).not.toBe("match");
  });
});

describe("pure promotions go", () => {
  it("covers 20 of them", () => expect(PROMOTIONS).toHaveLength(20));

  it.each(PROMOTIONS)("%s", (subject, over) => {
    expect(outcome({ subject, ...over })).toBe("match");
  });
});

describe("the legal ad marker", () => {
  it.each(["(광고) 세일", "[광고] 세일", "  (광고)세일"])("counts at the start: %s", (subject) => {
    expect(hasAdMarker(subject)).toBe(true);
  });

  it.each([
    "Re: (광고) 세일",
    "Fwd: [광고] 세일",
    "FW: (광고) 세일",
    "문의: (광고) 단가",
    "광고 문의",
  ])("does not count: %s", (subject) => {
    expect(hasAdMarker(subject)).toBe(false);
    expect(outcome({ subject, labels: ["INBOX"], hasListHeader: false })).toBe("keep");
  });

  it("is both evidences by itself, even when the facts read it as written to the user", () => {
    const bare = { subject: "(광고) 세일", labels: ["INBOX"], hasListHeader: false };
    expect(outcome(bare, { facts: facts({ addressedTo: "me_direct" }) })).toBe("match");
  });
});

describe("a record that came as a promotion stays", () => {
  it.each([
    "송금 1건 완료",
    "결제 완료 안내",
    "주문 확인: 겨울 코트",
    "배송 출발 안내",
    "예약 확인 메일입니다",
    "무료체험 확정됨",
    "Your receipt from Shop",
    "Your refund is on its way",
    "Payment received",
    "Your order has shipped",
    "Order confirmation",
    "Out for delivery today",
    "Your booking in January",
    "Here's your one-year warranty",
    "Your subscription was cancelled",
    "Please verify your account",
    "Your Acme Personal account is almost ready",
    "Welcome to Acme",
    "Mina, welcome! Here is how to start",
    "Acme에 오신 것을 환영합니다",
    "회원가입을 축하드립니다",
    "Your test results are ready",
    "Your appointment on Friday",
    "건강검진 결과 안내",
  ])("%s", (subject) => expect(kept({ subject })).toBe("record_subject"));

  it.each([
    "Take $10 off your next order",
    "Pay less this week",
    "Free delivery all weekend",
    "Welcome back: 20% off for you",
  ])("but a sale that only mentions one goes: %s", (subject) =>
    expect(outcome({ subject })).toBe("match"));
});

describe("what a service must tell its users stays, even under the ad label", () => {
  const NOTICES = [
    "요금제 가격 인상 안내",
    "구독이 곧 만료됩니다",
    "멤버십 갱신 예정 안내",
    "무료체험이 내일 종료됩니다",
    "이용약관 개정 안내",
    "개인정보 처리방침 변경",
    "회원 탈퇴 처리 안내",
    "휴면 계정 전환 예정",
    "계정이 일시 정지되었습니다",
    "서비스 종료 안내",
    "비밀번호 변경 안내",
    "개인정보 유출 관련 공지",
    "보안 점검 안내",
    "12월 청구 금액",
    "정기 결제 예정",
    "We're changing our prices",
    "Changes to your plan",
    "Your subscription price is increasing",
    "An update to our pricing",
    "Your subscription renews on Friday",
    "Your trial ends tomorrow",
    "Your plan expires in 3 days",
    "Invoice 1042",
    "Payment due December 30",
    "We've updated our Terms of Service",
    "Updates to our privacy policy",
    "Policy update",
    "Your account will be closed",
    "We suspended your account",
    "We are discontinuing Photos",
    "Reset your password",
    "Notice of a data breach",
    "Security alert for your account",
    "Suspicious activity",
    "New sign-in from Chrome",
  ];
  it.each(NOTICES)("%s", (subject) => {
    expect(kept({ subject })).toBe("service_notice");
    expect(kept({ subject: `(광고) ${subject}` })).toBe("service_notice");
    expect(kept({ subject: `[광고] ${subject}` })).toBe("service_notice");
  });

  it.each([
    "(광고) 겨울 세일 오늘 종료",
    "가격 인하! 최대 70%",
    "신상품 입고 소식",
    "우리 동네 모임 소식",
    "New: dark mode is here",
    "Your coupon expires tonight",
    "Prices so low they won't last",
    "Plan your winter trip",
    "Save big on home security cameras",
  ])("but this is no notice: %s", (subject) => expect(outcome({ subject })).toBe("match"));
});

describe("what keeps a mail", () => {
  const notice = { subject: "[알림] 배송이 시작되었습니다", labels: ["INBOX"] };

  it.each<[string, Partial<TidyMail>, Partial<TidyContext>]>([
    ["lane", {}, { tier: "QUEUE" }],
    ["lane", {}, { tier: null }],
    ["starred", { isStarred: true }, {}],
    ["read", { isRead: true }, {}],
    ["raised_sender", {}, { raisedSender: true }],
    ["wrote_to_sender", {}, { wroteToSender: true }],
    ["replied_in_thread", {}, { repliedInThread: true }],
    ["replied_in_thread", { repliedAt: new Date(0) }, {}],
    ["autonomy_grant", {}, { hasAutonomyGrant: true }],
    ["file_attachment", {}, { hasFileAttachment: true }],
    [
      "transaction",
      {},
      { facts: facts({ transaction: { kind: "receipt", actionRequired: false } }) },
    ],
    [
      "transaction",
      {},
      { facts: facts({ transaction: { kind: "invoice", actionRequired: true } }) },
    ],
    ["newsletter", { subject: "The weekly digest" }, {}],
    ["newsletter", { from: "Acme Newsletter <hi@acme.example>" }, {}],
    ["newsletter", { subject: "12월 뉴스레터" }, {}],
    [
      "newsletter",
      { labels: ["INBOX"], subject: "할인 쿠폰" },
      { facts: facts({ kind: "newsletter" }) },
    ],
    ["reply", { subject: "Re: Winter sale" }, {}],
    ["reply", { subject: "답장: 겨울 세일" }, {}],
    ["spam_or_trash", { labels: ["SPAM", "CATEGORY_PROMOTIONS"] }, {}],
    ["not_marketing", notice, {}],
    ["not_marketing", { subject: "Your account summary", labels: ["INBOX"] }, {}],
  ])("%s", (reason, m, c) => {
    expect(kept(m, c)).toBe(reason);
  });

  it("a read by Klorn's own mark does not protect", () => {
    expect(outcome({ isRead: true, autoReadAt: new Date(0) })).toBe("match");
  });

  it("missing facts keep it; a promotion written to the user is told apart", () => {
    expect(kept({}, { facts: null })).toBe("no_facts");
    expect(outcome({}, { facts: facts({ addressedTo: "group" }) })).toBe("not_bulk");
  });
});

/**
 * Paid copy guard (launch audit 2026-12-05, A5). Every in-app line that sells
 * Pro must be something the server gives Pro and not Free, worded as the
 * pricing page words it; no paid list may promise what has not shipped; and
 * every line exists in en, ko and zh. Run from the api suite because the web
 * package has no unit-test runner.
 */

import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { BILLING_PLANS } from "../../../web/src/lib/billing-plans";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { PRO_VALUE_PROPS } from "../../../web/src/lib/pro-value-props";

const LOCALES = { en, ko, zh } as const;
const ORIGINAL_PAYWALL = process.env.PAYWALL_ENABLED;

afterAll(() => {
  if (ORIGINAL_PAYWALL === undefined) delete process.env.PAYWALL_ENABLED;
  else process.env.PAYWALL_ENABLED = ORIGINAL_PAYWALL;
  vi.resetModules();
});

/** What the server grants an entitled user and not a FREE one, with the paywall on. */
async function serverProOnly(): Promise<Set<string>> {
  process.env.PAYWALL_ENABLED = "true";
  vi.resetModules();
  const stripe = await import("../billing/stripe.js");
  const config = await import("../config.js");
  const only = new Set<string>(
    [...stripe.PLAN_FEATURES.PRO].filter((f) => !stripe.PLAN_FEATURES.FREE.has(f)),
  );
  if (config.DAILY_COST_CAP_CENTS > config.FREE_DAILY_COST_CAP_CENTS) {
    only.add("larger_ai_budget");
  }
  if (stripe.isEntitled("PRO") && !stripe.isEntitled("FREE")) only.add("byok");
  return only;
}

const planByKey = (key: string) => {
  const plan = BILLING_PLANS.find((p) => p.key === key);
  if (!plan) throw new Error(`no ${key} plan`);
  return plan;
};

const PRO_VALUE_KEYS = PRO_VALUE_PROPS.map((p) => p.key);
const EVERYTHING_IN_FREE = "billing.plan.pro.feature.everythingFree";

/** Every line a paid surface shows: the Pro and company cards, the Settings list, the FAQ. */
const PAID_KEYS = [
  ...PRO_VALUE_KEYS,
  ...planByKey("PRO").featureKeys,
  ...planByKey("ENTERPRISE").featureKeys,
  "billing.plan.enterprise.name",
  "billing.plan.enterprise.price",
  "billing.plan.pro.limit",
  "billing.faq.freeVsPro.a",
  "billing.faq.enterprise.q",
  "billing.faq.enterprise.a",
  "billing.enterpriseBilling",
  "billing.contactSales",
  "billing.subtitle",
  "billing.decisions",
];

describe("Pro value props", () => {
  it("each one is something the server gives Pro and not Free", async () => {
    const only = await serverProOnly();
    for (const prop of PRO_VALUE_PROPS) {
      expect(only.has(prop.capability), `${prop.key} → ${prop.capability}`).toBe(true);
    }
  });

  it("match the pricing page's Pro list, in order", () => {
    expect(PRO_VALUE_KEYS.map((k) => en[k])).toEqual([
      "More than one mail account",
      "A larger daily AI budget",
      "Inviting guests, and saving drafts into Gmail",
      "Bring your own AI key",
    ]);
    expect(PRO_VALUE_KEYS.map((k) => ko[k])).toEqual([
      "메일 계정 여러 개",
      "더 넉넉한 하루 AI 사용량",
      "다른 사람 초대, Gmail에 초안 저장",
      "내 AI 키로도 사용 가능",
    ]);
    expect(PRO_VALUE_KEYS.map((k) => zh[k])).toEqual([
      "多个邮箱账户",
      "更高的每日 AI 预算",
      "邀请他人，以及把草稿保存到 Gmail",
      "可使用你自己的 AI 密钥",
    ]);
  });

  it("the /billing Pro card lists only those (after 'Everything in Free')", () => {
    const pro = planByKey("PRO").featureKeys;
    expect(pro[0]).toBe(EVERYTHING_IN_FREE);
    for (const key of pro.slice(1)) expect(PRO_VALUE_KEYS, key).toContain(key);
  });

  it("the Settings upsell uses the same list, not Free features", () => {
    const source = readFileSync(
      new URL("../../../web/src/components/subscription-section.tsx", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(/PRO_VALUE_PROPS/);
    expect(source).not.toMatch(/subscription\.valueProp\./);
    for (const table of Object.values(LOCALES)) {
      expect(table["subscription.valueProp.push"]).toBeUndefined();
      expect(table["subscription.valueProp.noise"]).toBeUndefined();
    }
  });
});

describe("paid copy", () => {
  it("reply drafts are listed under Free, and sold by no paid line", () => {
    expect(planByKey("FREE").featureKeys).toContain("billing.plan.free.feature.replyDrafts");
    const DRAFTS = /repl(y|ies)|답장|回复/i;
    for (const [code, table] of Object.entries(LOCALES)) {
      for (const key of PAID_KEYS.filter((k) => k !== "billing.faq.freeVsPro.a")) {
        expect(table[key], `${code} ${key}`).not.toMatch(DRAFTS);
      }
    }
  });

  it("every paid line exists in en, ko and zh", () => {
    for (const [code, table] of Object.entries(LOCALES)) {
      for (const key of PAID_KEYS) expect(table[key], `${code} ${key}`).toBeTruthy();
    }
  });

  it("no paid line promises something that has not shipped", () => {
    const SOON = /coming soon|as they ship|준비 중|출시 예정|출시되는 대로|即将|陆续上线/i;
    for (const [code, table] of Object.entries(LOCALES)) {
      for (const key of PAID_KEYS) expect(table[key], `${code} ${key}`).not.toMatch(SOON);
    }
  });

  it("the company plan is 'For companies' and claims no SLA", () => {
    expect(en["billing.plan.enterprise.name"]).toBe("For companies");
    expect(ko["billing.plan.enterprise.name"]).toBe("회사용");
    expect(zh["billing.plan.enterprise.name"]).toBe("企业版");
    for (const [code, table] of Object.entries(LOCALES)) {
      for (const key of PAID_KEYS) expect(table[key], `${code} ${key}`).not.toMatch(/SLA/);
      expect(table["billing.plan.enterprise.feature.sla"], code).toBeUndefined();
    }
  });

  it("the usage counter says what it counts (chat messages), and the subtitle sells no 'decision limits'", () => {
    expect(en["billing.decisions"]).toBe("Chat messages");
    expect(ko["billing.decisions"]).toBe("채팅 메시지");
    expect(zh["billing.decisions"]).toBe("聊天消息");
    expect(en["billing.subtitle"]).not.toMatch(/decision|team/i);
    expect(ko["billing.subtitle"]).not.toMatch(/결정|팀/);
    expect(zh["billing.subtitle"]).not.toMatch(/决策|团队/);
  });
});

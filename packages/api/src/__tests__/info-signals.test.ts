/**
 * JUDGE_INFO_V2 (default OFF): the wider "this is a record" signal and its
 * "the user must act" veto. Synthetic mail only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasMachineRole,
  infoSignal,
  isJudgeInfoV2Enabled,
  saysUserMustAct,
} from "../judge/info-signals.js";
import { detectTransactionalNotice } from "../judge/keyword-policy.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flag", () => {
  it("is off by default and listed in the flag report", () => {
    expect(isJudgeInfoV2Enabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_INFO_V2).toBe(false);
    vi.stubEnv("JUDGE_INFO_V2", "true");
    expect(isJudgeInfoV2Enabled()).toBe(true);
  });
});

describe("hasMachineRole", () => {
  it.each([
    "Render <billing@render.example>",
    "Stripe <receipts@stripe.example>",
    "Hana Bank <service@hanabank.example>",
    "Paylane <notices@paylane.example>",
    "Datadog <alert@dtdg.example>",
    "Hourglass <reports@hourglass.example>",
    "阿里云 <system@notice.aliyun.example>",
    "Shop <e-receipts@shop.example>",
    "KT <account_service@kt.example>",
  ])("reads %s as a machine role", (from) => {
    expect(hasMachineRole(from)).toBe(true);
  });

  it.each([
    "Dana Whitfield <dana@northwind.example>",
    "Bill Carter <bill.carter@northwind.example>",
    "Alerta Gómez <alertag@northwind.example>",
    "Sam <sam@servicedesk.example>",
    "Reporter <jreporter@ledger.example>",
  ])("does not read %s as one", (from) => {
    expect(hasMachineRole(from)).toBe(false);
  });

  it("matches the role as a token, so billcarter@ is not billing", () => {
    expect(hasMachineRole("billcarter@northwind.example")).toBe(false);
    expect(hasMachineRole("servicenow.user@northwind.example")).toBe(false);
  });
});

describe("saysUserMustAct", () => {
  it.each([
    ["Invoice #311 for $2,400 is due on the 30th", "Pay by bank transfer."],
    ["Payment failed", "We could not charge your card. Update your payment method."],
    ["Delivery Status Notification (Failure)", "Your message could not be delivered."],
    ["Failed production deployment", "There was an error deploying to production."],
    ["Please verify your email address", "Almost done."],
    ["[호스팅] 자동결제 실패 안내", "등록된 카드로 결제되지 않았습니다."],
    ["배송 보류 안내", "주소가 불명확하여 배송이 보류되었습니다."],
    ["장기 미이용 계정 휴면 전환 사전 안내", "30일 후 휴면 전환됩니다."],
    ["【云】自动续费扣款失败通知", "请及时续费。"],
    ["【快递】您的快件因地址不详暂时无法派送", "请补充地址。"],
    ["域名到期提醒", "您的域名将于 7 天后到期。"],
  ])("reads %s", (subject, body) => {
    expect(saysUserMustAct({ subject, body })).toBe(true);
  });

  it.each([
    ["Your invoice #8842 was paid", "No action needed."],
    ["Payment processed for June", "Your card was charged $14.00."],
    ["Your package was delivered", "Delivered to the front door."],
    ["Deployment completed: production", "Finished in 42s."],
    ["Your one-time code is 482913", "It expires in 3 minutes."],
    ["Reset your password", "This link expires in 1 hour."],
    ["[카드] 결제 승인 48,000원", "이용해 주셔서 감사합니다."],
    ["2단계 인증 사용 설정됨", "본인이 설정한 것이 맞다면 조치가 필요 없습니다."],
    ["付款成功通知", "您已成功付款 128 元。"],
  ])("does not read %s", (subject, body) => {
    expect(saysUserMustAct({ subject, body })).toBe(false);
  });
});

describe("infoSignal", () => {
  const paid = { subject: "Payment processed for June", body: "Your card was charged $14.00." };
  const unpaid = { subject: "Invoice #311 is due on the 30th", body: "Pay by bank transfer." };

  it("adds machine roles the first signal does not know", () => {
    const mail = { from: "Render <billing@render.example>", ...paid };
    expect(detectTransactionalNotice(mail)).toBe(false);
    expect(infoSignal(mail)).toBe(true);
  });

  it("keeps every calm positive of the first signal", () => {
    const mail = { from: "Stripe <noreply@stripe.example>", ...paid };
    expect(detectTransactionalNotice(mail)).toBe(true);
    expect(infoSignal(mail)).toBe(true);
  });

  it("vetoes mail that says the user must act, whatever the sender", () => {
    const mail = { from: "Vendor <noreply@vendor.example>", ...unpaid };
    expect(detectTransactionalNotice(mail)).toBe(true);
    expect(infoSignal(mail)).toBe(false);
    expect(infoSignal({ from: "Vendor <billing@vendor.example>", ...unpaid })).toBe(false);
  });

  it("stays out of bulk mail and of mail from a person", () => {
    expect(
      infoSignal({ from: "News <notices@news.example>", hasListUnsubscribe: true, ...paid }),
    ).toBe(false);
    expect(infoSignal({ from: "Dana <dana@northwind.example>", ...paid })).toBe(false);
  });
});

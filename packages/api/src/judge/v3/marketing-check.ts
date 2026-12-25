/**
 * Policy v3.5: which "clear marketing" mail still gets its facts read.
 *
 * The marketing fast path (Gmail's Promotions tab, a "(광고)" subject) files a
 * mail SILENT before anything looks at it, and a scam dressed as a promotion
 * lands in the same tab. Mail with a failed sender check, or whose text asks
 * for a login, a payment, a code or personal data, is therefore judged like any
 * other. This only decides who is looked at, never a lane: a genuine promotion
 * that says "log in" is read as a promotion and stays SILENT.
 */

import { type PolicyVersion, policyRules } from "./policy.js";

const HANDOVER_RE = new RegExp(
  [
    String.raw`\b(?:sign|log)(?:ging)?[ -]?in\b|\blogin\b|\bpassword\b|\bpasscode\b|\bverif(?:y|ication)\b`,
    String.raw`\bconfirm your (?:\w+ )?(?:account|identity|details|address|email)\b`,
    String.raw`\b(?:card|bank|account) (?:number|details|information)\b|\b(?:one[- ]time|security|verification) code\b`,
    String.raw`\b(?:fee|deposit|wire|bank transfer)\b`,
    "로그인|비밀번호|인증|본인 ?확인|카드 ?(?:번호|정보)|계좌|수수료|송금|입금|주민등록|개인 ?정보를? ?입력",
    "登录|登入|登錄|密码|密碼|验证|驗證|银行卡|銀行卡|信用卡|卡号|卡號|账户信息|帳戶資料|手续费|手續費|转账|轉帳|身份证|身分證",
  ].join("|"),
  "i",
);

export const MARKETING_SOURCE = "fast-path";
const TEXT_CAP = 4000;

export interface MarketingMail {
  subject: string;
  snippet?: string | null;
  body?: string | null;
}

export function marketingNeedsFacts(
  version: PolicyVersion,
  mail: MarketingMail,
  senderAuthenticated: boolean | null | undefined,
): boolean {
  if (!policyRules(version).scamNeverHidden) return false;
  if (senderAuthenticated === false) return true;
  const text = `${mail.subject}\n${(mail.body || mail.snippet || "").slice(0, TEXT_CAP)}`;
  return HANDOVER_RE.test(text);
}

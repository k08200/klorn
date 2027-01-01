/**
 * The two Pro lifecycle mails Klorn sends itself (paid-launch B5): "Pro is on"
 * and "your trial ends in two days". Pure builders — no I/O — in the user's
 * notification language (en/ko/zh).
 *
 * What Paddle already sends, so these do not repeat it
 * (https://www.paddle.com/help/manage/your-customers/which-emails-will-customers-receive-on-paddle-billing):
 * "Free trial confirmed" when a trial starts, "Subscription confirmed" and
 * "Payment confirmed" receipts, and a "Trial ending soon" reminder only for
 * trials longer than 7 days ("For trials that are 7 days or less, this Trial
 * End Reminder will not be sent"). Klorn's trial is TRIAL_DAYS (7), so nothing
 * from Paddle warns the customer before the first charge — that is the gap
 * the trial-ending mail fills. The welcome is about the product (what Pro adds
 * and where), never a receipt: billing confirmations stay Paddle's.
 */

import { ADVERTISED_PRO_PRICE_WEB } from "../billing/advertised-price.js";
import { OLD_PRO_PRICE } from "../billing/plan-prices.js";
import { forPlan } from "../billing/plan-words.js";
import type { NotificationLanguage } from "../notify/notification-strings.js";
import { escapeHtml, greetingName } from "./email.js";

export interface ProLifecycleEmail {
  subject: string;
  html: string;
  text: string;
}

interface LifecycleCopy {
  greeting: (first: string) => string;
  endingSubject: (date: string) => string;
  endingLead: (date: string) => string;
  endingKeep: (price: string) => string;
  endingCancel: (date: string) => string;
  endingFree: string;
  welcomeSubject: string;
  welcomeLead: string;
  /** Mirrors the web's billing.plan.pro.feature.* lines. */
  welcomeFeatures: readonly string[];
  /** The same under the plans of 31 Dec 2026 (PLANS_V2_ENABLED): work done for the person. */
  welcomeFeaturesV2: readonly string[];
  welcomeTrial: (date: string) => string;
  welcomeReceipts: string;
  manage: string;
  signoff: string;
  /** The trial without a card (billing/pro-trial.ts): nothing is ever charged. */
  freeBegunSubject: string;
  freeBegunLead: (date: string) => string;
  freeBegunThen: string;
  freeBegunOpen: string;
  freeEndingThenV2: string;
  freeEndingLead: (date: string) => string;
  freeEndingThen: string;
  freeEndingKeep: string;
}

export const LIFECYCLE_COPY: Record<NotificationLanguage, LifecycleCopy> = {
  en: {
    greeting: (first) => `Hi ${first},`,
    endingSubject: (date) => `Your Klorn Pro trial ends ${date}`,
    endingLead: (date) => `Your Klorn Pro free trial ends on ${date}.`,
    endingKeep: (price) =>
      `To keep Pro, you don't need to do anything. From then on, Paddle, our payment provider, charges ${price}/month.`,
    endingCancel: (date) =>
      `If you don't want Pro, cancel in Billing before ${date} and you won't be charged:`,
    endingFree: "After a cancellation you stay on Free: one mail account and a daily AI allowance.",
    welcomeSubject: "Klorn Pro is on",
    welcomeLead: "Pro is now on for your Klorn account. What it adds:",
    welcomeFeatures: [
      "Reply drafts you approve and send",
      "More than one mail account (Settings → Accounts)",
      "A larger daily AI budget",
      "Bring your own AI key",
    ],
    welcomeFeaturesV2: [
      "Reply drafts and questions without a weekly count",
      "Advertising tidied away by itself, if you switch it on",
      "All your mail accounts in one place (Settings → Accounts)",
      "What went up on a bill, and why",
    ],
    welcomeTrial: (date) => `Your free trial runs until ${date}.`,
    welcomeReceipts: "Paddle, our payment provider, emails your receipts.",
    manage: "Manage or cancel anytime in Billing:",
    signoff: "— Klorn",
    freeBegunSubject: "Klorn Pro is free for you for now",
    freeBegunLead: (date) => `You have Klorn Pro free until ${date}. What it adds:`,
    freeBegunThen:
      "Every account gets this once. No card is needed and nothing is charged. After that your account is Free again, and nothing is deleted.",
    freeBegunOpen: "See your plan:",
    freeEndingLead: (date) => `Your free days of Klorn Pro end on ${date}.`,
    freeEndingThen:
      "You don't need to do anything, and nothing is charged. Your account becomes Free: Klorn goes on sorting your mail and writing the morning briefing. Reply drafts stop, and so do automatic replies if you switched them on. The daily AI budget becomes smaller. Nothing is deleted, and mail accounts you connected stay connected.",
    freeEndingThenV2:
      "You don't need to do anything, and nothing is charged. Your account becomes Free: Klorn goes on sorting your mail, telling you what is urgent and warning you about scams, and you have a few AI drafts and questions every week.",
    freeEndingKeep: "If you want to keep Pro, choose it here:",
  },
  ko: {
    greeting: (first) => `${first}님, 안녕하세요.`,
    endingSubject: (date) => `Klorn Pro 무료 체험이 ${date}에 끝납니다`,
    endingLead: (date) => `Klorn Pro 무료 체험이 ${date}에 끝납니다.`,
    endingKeep: (price) =>
      `Pro를 계속 쓰시려면 따로 하실 일은 없습니다. 그때부터 결제 대행사 Paddle이 월 ${price}를 청구합니다.`,
    endingCancel: (date) =>
      `Pro가 필요 없으시면 ${date} 전에 결제 화면에서 해지하세요. 요금은 청구되지 않습니다:`,
    endingFree:
      "해지하면 무료 요금제로 계속 쓸 수 있습니다. 메일 계정 하나와 하루 AI 사용량이 포함됩니다.",
    welcomeSubject: "Klorn Pro가 켜졌습니다",
    welcomeLead: "이제 Klorn 계정에서 Pro를 쓸 수 있습니다. Pro에 더해지는 기능:",
    welcomeFeatures: [
      "승인 후 보내는 답장 초안",
      "메일 계정 여러 개 (설정 → 계정)",
      "더 넉넉한 하루 AI 사용량",
      "내 AI 키로도 사용 가능",
    ],
    welcomeFeaturesV2: [
      "답장 초안과 질문을 횟수 제한 없이",
      "켜 두면 광고 메일을 알아서 정리",
      "여러 메일 계정을 한곳에서 (설정 → 계정)",
      "청구서 금액이 얼마나, 왜 올랐는지",
    ],
    welcomeTrial: (date) => `무료 체험은 ${date}까지입니다.`,
    welcomeReceipts: "영수증은 결제 대행사 Paddle이 이메일로 보내 드립니다.",
    manage: "결제 화면에서 언제든 관리하거나 해지할 수 있습니다:",
    signoff: "— Klorn",
    freeBegunSubject: "지금부터 Klorn Pro를 무료로 쓰실 수 있습니다",
    freeBegunLead: (date) =>
      `${date}까지 Klorn Pro를 무료로 쓰실 수 있습니다. Pro에 더해지는 기능:`,
    freeBegunThen:
      "모든 계정에 한 번 드립니다. 카드는 필요 없고 요금도 청구되지 않습니다. 이후에는 다시 무료 요금제로 돌아가며, 삭제되는 것은 없습니다.",
    freeBegunOpen: "내 요금제 보기:",
    freeEndingLead: (date) => `Klorn Pro를 무료로 쓰는 기간이 ${date}에 끝납니다.`,
    freeEndingThen:
      "따로 하실 일은 없고 요금도 청구되지 않습니다. 계정은 무료 요금제로 바뀝니다. 메일 분류와 아침 브리핑은 계속됩니다. 답장 초안은 멈추고, 자동 답장을 켜 두셨다면 그것도 멈춥니다. 하루 AI 사용량은 줄어듭니다. 삭제되는 것은 없고, 연결한 메일 계정도 그대로 연결되어 있습니다.",
    freeEndingThenV2:
      "따로 하실 일은 없고 요금도 청구되지 않습니다. 계정은 무료 요금제로 바뀝니다. 메일 분류, 급한 메일 알림, 사기 메일 경고는 그대로이고, AI 답장 초안과 질문은 매주 조금씩 쓸 수 있습니다.",
    freeEndingKeep: "Pro를 계속 쓰시려면 여기에서 고르세요:",
  },
  zh: {
    greeting: (first) => `${first}，你好：`,
    endingSubject: (date) => `你的 Klorn Pro 试用将于 ${date} 结束`,
    endingLead: (date) => `你的 Klorn Pro 免费试用将于 ${date} 结束。`,
    endingKeep: (price) =>
      `如需继续使用 Pro，无需任何操作。届时我们的支付服务商 Paddle 将按每月 ${price} 收费。`,
    endingCancel: (date) => `如果不需要 Pro，请在 ${date} 之前在“账单”页面取消，不会产生费用：`,
    endingFree: "取消后你仍在 Free 方案：一个邮箱账户和每日 AI 额度。",
    welcomeSubject: "Klorn Pro 已开通",
    welcomeLead: "你的 Klorn 账户已开通 Pro。Pro 增加的功能：",
    welcomeFeatures: [
      "由你批准后发送的回复草稿",
      "多个邮箱账户（设置 → 账户）",
      "更高的每日 AI 预算",
      "可使用你自己的 AI 密钥",
    ],
    welcomeFeaturesV2: [
      "回复草稿和提问不计每周次数",
      "开启后自动清理广告邮件",
      "所有邮箱账户集中在一处（设置 → 账户）",
      "账单涨了多少、为什么涨",
    ],
    welcomeTrial: (date) => `你的免费试用期至 ${date}。`,
    welcomeReceipts: "收据由我们的支付服务商 Paddle 通过邮件发送。",
    manage: "可随时在“账单”页面管理或取消：",
    signoff: "— Klorn",
    freeBegunSubject: "你现在可以免费使用 Klorn Pro",
    freeBegunLead: (date) => `你可以免费使用 Klorn Pro 至 ${date}。Pro 增加的功能：`,
    freeBegunThen:
      "每个账户都有一次。无需银行卡，也不会产生费用。之后账户恢复为 Free，不会删除任何内容。",
    freeBegunOpen: "查看你的方案：",
    freeEndingLead: (date) => `你的 Klorn Pro 免费使用期将于 ${date} 结束。`,
    freeEndingThen:
      "你无需做任何事，也不会产生费用。账户会变为 Free：Klorn 继续为你分类邮件、撰写晨间简报。回复草稿会停止；如果你开启了自动回复，它也会停止。每日 AI 预算会变小。不会删除任何内容，已连接的邮箱账户仍保持连接。",
    freeEndingThenV2:
      "你无需做任何事，也不会产生费用。账户会变为 Free：Klorn 继续为你分类邮件、提醒紧急邮件、警告诈骗邮件，每周还有少量 AI 草稿和提问。",
    freeEndingKeep: "如果想继续使用 Pro，请在这里选择：",
  },
};

const DATE_LOCALE: Record<NotificationLanguage, string> = {
  en: "en-US",
  ko: "ko-KR",
  zh: "zh-CN",
};

/**
 * The moment, to the minute, in the user's zone and language, with the zone
 * named: "cancel before" a bare date is ambiguous across a day boundary.
 */
export function formatLifecycleMoment(
  at: Date,
  language: NotificationLanguage,
  timeZone: string,
): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[language], {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short",
  }).format(at);
}

interface Recipient {
  language: NotificationLanguage;
  email: string;
  name: string | null;
  /** IANA zone, already normalized (time-zone.ts normalizeTimeZone). */
  timeZone: string;
  /** Absolute https URL of the Billing page. */
  billingUrl: string;
}

const SHELL_OPEN =
  `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;` +
  `margin:0 auto;padding:32px 20px;color:#1f2937;font-size:16px;line-height:1.6">`;

function paragraph(text: string): string {
  return `<p>${escapeHtml(text)}</p>`;
}

function linkParagraph(lead: string, url: string): string {
  const safe = escapeHtml(url);
  return `<p>${escapeHtml(lead)}<br /><a href="${safe}" style="color:#8a5a22">${safe}</a></p>`;
}

/** The mail two days before the first charge. Only for a trial that will renew. */
export function buildTrialEndingEmail(to: Recipient, trialEndsAt: Date): ProLifecycleEmail {
  const copy = LIFECYCLE_COPY[to.language];
  const first = greetingName(to.name, to.email);
  const when = formatLifecycleMoment(trialEndsAt, to.language, to.timeZone);
  const text = [
    copy.greeting(first),
    "",
    copy.endingLead(when),
    "",
    copy.endingKeep(OLD_PRO_PRICE),
    "",
    copy.endingCancel(when),
    to.billingUrl,
    "",
    copy.endingFree,
    "",
    copy.signoff,
  ].join("\n");
  const html =
    SHELL_OPEN +
    paragraph(copy.greeting(first)) +
    paragraph(copy.endingLead(when)) +
    paragraph(copy.endingKeep(OLD_PRO_PRICE)) +
    linkParagraph(copy.endingCancel(when), to.billingUrl) +
    paragraph(copy.endingFree) +
    `<p style="color:#6b7280">${escapeHtml(copy.signoff)}</p></div>`;
  return { subject: copy.endingSubject(when), html, text };
}

/** The mail when the trial without a card begins: until when, what it adds, nothing to pay. */
export function buildFreeTrialBegunEmail(
  to: Recipient,
  trialEndsAt: Date,
  newPlans = false,
): ProLifecycleEmail {
  const copy = LIFECYCLE_COPY[to.language];
  const features = newPlans ? copy.welcomeFeaturesV2 : copy.welcomeFeatures;
  const first = greetingName(to.name, to.email);
  const lead = copy.freeBegunLead(formatLifecycleMoment(trialEndsAt, to.language, to.timeZone));
  const text = [
    copy.greeting(first),
    "",
    lead,
    ...features.map((feature) => `- ${feature}`),
    "",
    copy.freeBegunThen,
    "",
    copy.freeBegunOpen,
    to.billingUrl,
    "",
    copy.signoff,
  ].join("\n");
  const html =
    SHELL_OPEN +
    paragraph(copy.greeting(first)) +
    paragraph(lead) +
    `<ul>${features.map((feature) => `<li>${escapeHtml(feature)}</li>`).join("")}</ul>` +
    paragraph(copy.freeBegunThen) +
    linkParagraph(copy.freeBegunOpen, to.billingUrl) +
    `<p style="color:#6b7280">${escapeHtml(copy.signoff)}</p></div>`;
  return { subject: copy.freeBegunSubject, html, text };
}

/** The mail two days before the trial without a card ends (billing/pro-trial.ts). */
export function buildFreeTrialEndingEmail(
  to: Recipient,
  trialEndsAt: Date,
  newPlans = false,
): ProLifecycleEmail {
  const copy = LIFECYCLE_COPY[to.language];
  const then = newPlans ? copy.freeEndingThenV2 : copy.freeEndingThen;
  const first = greetingName(to.name, to.email);
  const when = formatLifecycleMoment(trialEndsAt, to.language, to.timeZone);
  const text = [
    copy.greeting(first),
    "",
    copy.freeEndingLead(when),
    "",
    then,
    "",
    copy.freeEndingKeep,
    to.billingUrl,
    "",
    copy.signoff,
  ].join("\n");
  const html =
    SHELL_OPEN +
    paragraph(copy.greeting(first)) +
    paragraph(copy.freeEndingLead(when)) +
    paragraph(then) +
    linkParagraph(copy.freeEndingKeep, to.billingUrl) +
    `<p style="color:#6b7280">${escapeHtml(copy.signoff)}</p></div>`;
  return { subject: copy.endingSubject(when), html, text };
}

/** "Pro is on": what Pro adds and where, plus the trial end when trialing. */
export function buildProWelcomeEmail(
  to: Recipient,
  trialEndsAt: Date | null,
  plan = "PRO",
  newPlans = false,
): ProLifecycleEmail {
  const words = LIFECYCLE_COPY[to.language];
  const copy = {
    ...words,
    welcomeSubject: forPlan(words.welcomeSubject, plan),
    welcomeLead: forPlan(words.welcomeLead, plan),
    welcomeFeatures: newPlans ? words.welcomeFeaturesV2 : words.welcomeFeatures,
  };
  const first = greetingName(to.name, to.email);
  const trialLine = trialEndsAt
    ? copy.welcomeTrial(formatLifecycleMoment(trialEndsAt, to.language, to.timeZone))
    : null;
  const textLines = [
    copy.greeting(first),
    "",
    copy.welcomeLead,
    ...copy.welcomeFeatures.map((feature) => `- ${feature}`),
    "",
  ];
  if (trialLine) textLines.push(trialLine);
  textLines.push(copy.welcomeReceipts, copy.manage, to.billingUrl, "", copy.signoff);
  const html =
    SHELL_OPEN +
    paragraph(copy.greeting(first)) +
    paragraph(copy.welcomeLead) +
    `<ul>${copy.welcomeFeatures.map((feature) => `<li>${escapeHtml(feature)}</li>`).join("")}</ul>` +
    (trialLine ? paragraph(trialLine) : "") +
    paragraph(copy.welcomeReceipts) +
    linkParagraph(copy.manage, to.billingUrl) +
    `<p style="color:#6b7280">${escapeHtml(copy.signoff)}</p></div>`;
  return { subject: copy.welcomeSubject, html, text: textLines.join("\n") };
}

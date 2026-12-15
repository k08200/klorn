/**
 * Notification copy, per language.
 *
 * This is Klorn's own voice — "Draft ready", "2 urgent emails" — so it follows
 * the user's chosen language. That is a different rule from a reply, which
 * follows the language of the mail it answers (email-reply.ts). Mixing the two
 * up produces a Korean reply announced by an English banner.
 *
 * Ships en / ko / zh, matching the languages the clients offer. An unknown language
 * falls back to English rather than throwing: a missing translation must never
 * cost the user a notification.
 */

import { prisma } from "../db.js";
import {
  SHIPPED_LANGUAGES,
  type ShippedLanguage,
  toShippedLanguage,
} from "../shipped-languages.js";

/**
 * Notification languages = the shipped languages, en / ko / zh (founder
 * decision 2026-11-17; shipped-languages.ts). `resolveNotificationLanguage`
 * folds regional tags onto these (zh-Hans/zh-TW → zh) and reads anything else
 * — a retired ja/es/fr/de stored before the cut, pt-BR — as English. Every
 * copy table is typed by this union, so a table missing one fails the build.
 */
export const NOTIFICATION_LANGUAGES = SHIPPED_LANGUAGES;
export type NotificationLanguage = ShippedLanguage;

const DEFAULT_LANGUAGE: NotificationLanguage = "en";

/** Narrow an arbitrary stored/requested language to one we actually ship. */
export function resolveNotificationLanguage(raw: string | null | undefined): NotificationLanguage {
  return toShippedLanguage(raw);
}

interface BillingCopy {
  welcomeTitle: string;
  /** First activation of a subscription that starts with the free trial. */
  welcomeTrialBody: string;
  /** First activation of a subscription that is paid from day one. */
  welcomeBody: string;
  canceledTitle: string;
  canceledBody: string;
  paymentFailedTitle: string;
  /** transaction.payment_failed: one payment attempt failed. */
  paymentFailedBody: string;
  /** subscription past_due: the webhook has moved the account to FREE. */
  pastDueBody: string;
  pausedTitle: string;
  pausedBody: string;
  /** RevenueCat BILLING_ISSUE: the app store holds the payment method and a grace period runs. */
  storePaymentIssueBody: string;
  teamPaymentFailedTitle: string;
  teamPaymentFailedBody: string;
}

interface NotificationCopy {
  unknownSender: string;
  newMail: string;
  verificationEmail: string;
  /**
   * Bell/live title of an urgent-mail interrupt: the firewall PUSH/MEETING
   * ring and the urgent sweep. Also part of their shared dedupe key, which
   * matches every language through URGENT_EMAIL_TITLES.
   */
  urgentMailTitle: string;
  /** Stand-in for a mail with an empty subject. */
  noSubject: string;
  /** Multi-mail summary, e.g. "3 urgent emails. Latest: Alice - Subject". */
  urgentDigest: (count: number, who: string, what: string) => string;
  /**
   * Title of the Windows desktop shell's catch-up summary toast (decision N6):
   * two or more urgent mails arrived while Klorn was closed. Always 2+.
   */
  missedWhileClosed: (count: number | string) => string;
  /**
   * Title of the server's quiet-hours summary push (quiet-hours-summary.ts):
   * two or more urgent mails were held during quiet hours. Always 2+. Worded as
   * the Mac app's `push.heldSummary.title` (#1650), so every surface reads alike.
   * The Windows shell's catch-up uses it too, with `{count}` for N
   * (desktop-catchup.ts), for mail that rang live during quiet hours.
   */
  heldDuringQuietHours: (count: number | string) => string;
  /**
   * The Windows shell's catch-up summary when a held Slack PUSH is among the
   * toasted (desktop-catchup.ts): "urgent messages", since not all are mail.
   * The closed / quiet-hours pick is the same as for the two mail titles.
   */
  messagesWhileClosed: (count: number | string) => string;
  messagesDuringQuietHours: (count: number | string) => string;
  actionComplete: { title: string; body: (action: string) => string };
  /**
   * Billing notices from the payment webhooks (routes/webhook.ts). Their links
   * land on /billing, which shows "Update payment method" for a past_due
   * subscription (web lib/subscription.ts planAction), never the trial upsell.
   */
  billing: BillingCopy;
  tools: Record<
    string,
    {
      title: string;
      body: (v: { subject: string; to: string; title: string; query: string }) => string;
    }
  >;
}

const EN: NotificationCopy = {
  unknownSender: "Unknown sender",
  newMail: "New mail",
  verificationEmail: "Verification email",
  urgentMailTitle: "Urgent email",
  noSubject: "(no subject)",
  urgentDigest: (count, who, what) => `${count} urgent emails. Latest: ${who} - ${what}`,
  missedWhileClosed: (count) => `${count} urgent emails while Klorn was closed`,
  heldDuringQuietHours: (count) => `${count} urgent emails during quiet hours`,
  messagesWhileClosed: (count) => `${count} urgent messages while Klorn was closed`,
  messagesDuringQuietHours: (count) => `${count} urgent messages during quiet hours`,
  actionComplete: { title: "Action complete", body: (action) => `${action} finished.` },
  billing: {
    welcomeTitle: "Welcome to Klorn Pro",
    welcomeTrialBody:
      "Your free trial has started. Cancel from Billing before it ends and you won't be charged.",
    welcomeBody: "Pro is active. You can manage your subscription from Billing at any time.",
    canceledTitle: "Subscription cancelled",
    canceledBody:
      "Your Klorn Pro subscription has ended, and your account is now on the Free plan.",
    paymentFailedTitle: "Payment failed",
    paymentFailedBody:
      "Your latest Klorn Pro payment didn't go through. Update your payment method in Billing.",
    pastDueBody:
      "A Klorn Pro payment didn't go through, so your account is on the Free plan until it does. Update your payment method in Billing to restore Pro.",
    pausedTitle: "Subscription paused",
    pausedBody:
      "Your Klorn Pro subscription is paused, so your account is on the Free plan. Manage it from Billing.",
    storePaymentIssueBody:
      "Your Klorn Pro payment through the app store didn't go through. Update the payment method in your app store account to keep Pro.",
    teamPaymentFailedTitle: "Team payment failed",
    teamPaymentFailedBody:
      "The latest payment for your team's seats failed. Update the payment method to keep the seats.",
  },
  tools: {
    send_email: { title: "Email sent", body: (v) => `Sent "${v.subject}" to ${v.to}.` },
    draft_email: {
      title: "Draft ready",
      body: (v) => `Prepared a draft for ${v.to}. Review it before sending.`,
    },
    classify_emails: {
      title: "Mail prioritized",
      body: () => "Inbox priority has been refreshed.",
    },
    trash_email: {
      title: "Mail cleaned up",
      body: (v) => `Moved ${v.subject ? `"${v.subject}" ` : "a low-priority message "}to trash.`,
    },
    create_task: { title: "Task added", body: (v) => `Added "${v.title}" to tasks.` },
    update_task: { title: "Task updated", body: () => "Task status was updated." },
    complete_task: {
      title: "Task complete",
      body: (v) => (v.title ? `Completed "${v.title}".` : "Completed a task."),
    },
    create_reminder: {
      title: "Reminder set",
      body: (v) => `A reminder is set for "${v.title}".`,
    },
    create_event: {
      title: "Calendar event added",
      body: (v) => `Added "${v.title}" to the calendar.`,
    },
    create_note: { title: "Note saved", body: (v) => `Saved note "${v.title}".` },
    update_note: { title: "Note updated", body: () => "The note was updated." },
    search_web: {
      title: "Web search complete",
      body: (v) => (v.query ? `Searched "${v.query}".` : "Web search is complete."),
    },
  },
};

const KO: NotificationCopy = {
  unknownSender: "발신자 불명",
  newMail: "새 메일",
  verificationEmail: "인증 메일",
  urgentMailTitle: "긴급 메일",
  noSubject: "(제목 없음)",
  urgentDigest: (count, who, what) => `긴급 메일 ${count}건. 최신: ${who} - ${what}`,
  missedWhileClosed: (count) => `Klorn이 꺼져 있는 동안 긴급 메일 ${count}건`,
  heldDuringQuietHours: (count) => `방해 금지 시간 동안 긴급 메일 ${count}건`,
  messagesWhileClosed: (count) => `Klorn이 꺼져 있는 동안 긴급 메시지 ${count}건`,
  messagesDuringQuietHours: (count) => `방해 금지 시간 동안 긴급 메시지 ${count}건`,
  actionComplete: { title: "작업 완료", body: (action) => `${action} 작업을 마쳤습니다.` },
  billing: {
    welcomeTitle: "Klorn Pro에 오신 것을 환영합니다",
    welcomeTrialBody:
      "무료 체험이 시작되었습니다. 체험이 끝나기 전에 결제 화면에서 취소하면 요금이 청구되지 않습니다.",
    welcomeBody: "Pro가 활성화되었습니다. 결제 화면에서 언제든 구독을 관리할 수 있습니다.",
    canceledTitle: "구독이 취소되었습니다",
    canceledBody: "Klorn Pro 구독이 종료되어 계정이 무료 플랜으로 전환되었습니다.",
    paymentFailedTitle: "결제 실패",
    paymentFailedBody:
      "최근 Klorn Pro 결제가 처리되지 않았습니다. 결제 화면에서 결제 수단을 업데이트하세요.",
    pastDueBody:
      "Klorn Pro 결제가 처리되지 않아, 결제가 완료될 때까지 계정이 무료 플랜으로 전환되었습니다. 결제 화면에서 결제 수단을 업데이트하면 Pro가 복구됩니다.",
    pausedTitle: "구독이 일시중지되었습니다",
    pausedBody:
      "Klorn Pro 구독이 일시중지되어 계정이 무료 플랜으로 전환되었습니다. 결제 화면에서 관리하세요.",
    storePaymentIssueBody:
      "앱 스토어를 통한 Klorn Pro 결제가 처리되지 않았습니다. Pro를 유지하려면 앱 스토어 계정에서 결제 수단을 업데이트하세요.",
    teamPaymentFailedTitle: "팀 결제 실패",
    teamPaymentFailedBody:
      "팀 좌석의 최근 결제가 실패했습니다. 좌석을 유지하려면 결제 수단을 업데이트하세요.",
  },
  tools: {
    send_email: { title: "메일 보냄", body: (v) => `"${v.subject}"을(를) ${v.to}에게 보냈습니다.` },
    draft_email: {
      title: "초안 준비됨",
      body: (v) => `${v.to}에게 보낼 초안을 준비했습니다. 보내기 전에 확인하세요.`,
    },
    classify_emails: { title: "메일 정리됨", body: () => "받은편지함 우선순위를 갱신했습니다." },
    trash_email: {
      title: "메일 정리함",
      body: (v) =>
        `${v.subject ? `"${v.subject}"을(를) ` : "중요하지 않은 메일을 "}휴지통으로 옮겼습니다.`,
    },
    create_task: { title: "할 일 추가됨", body: (v) => `"${v.title}"을(를) 할 일에 추가했습니다.` },
    update_task: { title: "할 일 업데이트됨", body: () => "할 일 상태를 업데이트했습니다." },
    complete_task: {
      title: "할 일 완료",
      body: (v) => (v.title ? `"${v.title}"을(를) 완료했습니다.` : "할 일을 완료했습니다."),
    },
    create_reminder: { title: "알림 설정됨", body: (v) => `"${v.title}" 알림을 설정했습니다.` },
    create_event: {
      title: "일정 추가됨",
      body: (v) => `"${v.title}"을(를) 캘린더에 추가했습니다.`,
    },
    create_note: { title: "메모 저장됨", body: (v) => `"${v.title}" 메모를 저장했습니다.` },
    update_note: { title: "메모 업데이트됨", body: () => "메모를 업데이트했습니다." },
    search_web: {
      title: "웹 검색 완료",
      body: (v) => (v.query ? `"${v.query}"을(를) 검색했습니다.` : "웹 검색을 마쳤습니다."),
    },
  },
};

const ZH: NotificationCopy = {
  unknownSender: "发件人未知",
  newMail: "新邮件",
  verificationEmail: "验证邮件",
  urgentMailTitle: "紧急邮件",
  noSubject: "（无主题）",
  urgentDigest: (count, who, what) => `${count} 封紧急邮件。最新：${who} - ${what}`,
  missedWhileClosed: (count) => `Klorn 关闭期间有 ${count} 封紧急邮件`,
  heldDuringQuietHours: (count) => `免打扰时段内有 ${count} 封紧急邮件`,
  messagesWhileClosed: (count) => `Klorn 关闭期间有 ${count} 条紧急消息`,
  messagesDuringQuietHours: (count) => `免打扰时段内有 ${count} 条紧急消息`,
  actionComplete: { title: "操作完成", body: (action) => `${action} 已完成。` },
  billing: {
    welcomeTitle: "欢迎使用 Klorn Pro",
    welcomeTrialBody: "免费试用已开始。在试用结束前通过“账单”页面取消，就不会扣款。",
    welcomeBody: "Pro 已开通。你可以随时在“账单”页面管理订阅。",
    canceledTitle: "订阅已取消",
    canceledBody: "你的 Klorn Pro 订阅已结束，账户已转为免费版。",
    paymentFailedTitle: "付款失败",
    paymentFailedBody: "最近一次 Klorn Pro 付款未成功。请在“账单”页面更新支付方式。",
    pastDueBody:
      "一笔 Klorn Pro 付款未成功，付款完成前账户已转为免费版。请在“账单”页面更新支付方式以恢复 Pro。",
    pausedTitle: "订阅已暂停",
    pausedBody: "你的 Klorn Pro 订阅已暂停，账户已转为免费版。请在“账单”页面管理。",
    storePaymentIssueBody:
      "通过应用商店支付的 Klorn Pro 款项未成功。请在应用商店账户中更新支付方式，以继续使用 Pro。",
    teamPaymentFailedTitle: "团队付款失败",
    teamPaymentFailedBody: "团队席位的最近一次付款失败。请更新支付方式以保留席位。",
  },
  tools: {
    send_email: { title: "邮件已发送", body: (v) => `已将“${v.subject}”发送给 ${v.to}。` },
    draft_email: {
      title: "草稿已就绪",
      body: (v) => `已为 ${v.to} 准备草稿。发送前请先确认。`,
    },
    classify_emails: { title: "邮件已整理", body: () => "收件箱优先级已更新。" },
    trash_email: {
      title: "邮件已清理",
      body: (v) => `已将${v.subject ? `“${v.subject}”` : "一封低优先级邮件"}移到回收站。`,
    },
    create_task: { title: "已添加任务", body: (v) => `已将“${v.title}”添加到任务。` },
    update_task: { title: "任务已更新", body: () => "任务状态已更新。" },
    complete_task: {
      title: "任务完成",
      body: (v) => (v.title ? `已完成“${v.title}”。` : "已完成一项任务。"),
    },
    create_reminder: { title: "提醒已设置", body: (v) => `已为“${v.title}”设置提醒。` },
    create_event: {
      title: "已添加日程",
      body: (v) => `已将“${v.title}”添加到日历。`,
    },
    create_note: { title: "笔记已保存", body: (v) => `已保存笔记“${v.title}”。` },
    update_note: { title: "笔记已更新", body: () => "笔记已更新。" },
    search_web: {
      title: "网页搜索完成",
      body: (v) => (v.query ? `已搜索“${v.query}”。` : "网页搜索已完成。"),
    },
  },
};

const COPY: Record<NotificationLanguage, NotificationCopy> = {
  en: EN,
  ko: KO,
  zh: ZH,
};

export function notificationCopy(language: string | null | undefined): NotificationCopy {
  return COPY[resolveNotificationLanguage(language)];
}

/**
 * Titles an urgent-mail bell row was ever written under, for the dedupe reads
 * that find one by title plus its `[id]` marker (firewall-push.ts, the urgent
 * sweep, /today-actions). Every shipped language, so a user who switches
 * language is not rung again for a mail already announced, plus the titles
 * written before the title was localized: "Urgent email" (every user) and
 * "긴급 이메일" (an older Korean title), and the titles of the languages retired
 * on 2026-11-17 (ja, es, fr, de). Rows stay in the table, so a legacy title is
 * never dropped from this list.
 */
const LEGACY_URGENT_EMAIL_TITLES = [
  "Urgent email",
  "긴급 이메일",
  "緊急メール",
  "Correo urgente",
  "E-mail urgent",
  "Dringende Mail",
] as const;
export const URGENT_EMAIL_TITLES: readonly string[] = [
  ...new Set<string>([
    ...LEGACY_URGENT_EMAIL_TITLES,
    ...NOTIFICATION_LANGUAGES.map((lang) => COPY[lang].urgentMailTitle),
  ]),
];

/**
 * The user's notification language, for server-composed copy outside the
 * notification pipeline (e.g. the judge's tier reason).
 *
 * Fail-soft: a config read that throws must never stop an email from being
 * judged, so the English default is returned instead of propagating. Callers
 * that process many rows for one user should resolve this once and pass it
 * down rather than calling per row.
 */
export async function getUserNotificationLanguage(userId: string): Promise<NotificationLanguage> {
  try {
    const config = (await prisma.automationConfig.findUnique({
      where: { userId },
      select: { notificationLanguage: true },
    })) as { notificationLanguage?: string | null } | null;
    return resolveNotificationLanguage(config?.notificationLanguage);
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

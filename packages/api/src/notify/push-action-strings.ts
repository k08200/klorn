/**
 * Copy for the action buttons on a mail notification (decision N1,
 * 2026-11-08) and the reminder their "Later" sets, in the user's notification
 * language. Kept apart from notification-strings.ts so that table stays the
 * notification bodies only.
 */

import { type NotificationLanguage, resolveNotificationLanguage } from "./notification-strings.js";

export interface PushActionCopy {
  /** Opens the mail with the reply composer focused. Sending stays manual. */
  reply: string;
  /** Opens the page that shows the mail's sign-in code and copies it. */
  copyCode: string;
  /** A reminder about the mail, later today. */
  later: string;
  /** Moves the mail to QUEUE (phone only; the web keeps it in-app). */
  notUrgent: string;
  /** Title of the reminder "Later" sets. The subject stays as the mail wrote it. */
  laterReminderTitle: (subject: string) => string;
}

const COPY: Record<NotificationLanguage, PushActionCopy> = {
  en: {
    reply: "Reply",
    copyCode: "Copy code",
    later: "Later",
    notUrgent: "Not urgent",
    laterReminderTitle: (subject) => `Follow up: ${subject}`,
  },
  ko: {
    reply: "답장",
    copyCode: "번호 복사",
    later: "나중에",
    notUrgent: "급하지 않음",
    laterReminderTitle: (subject) => `다시 보기: ${subject}`,
  },
  zh: {
    reply: "回复",
    copyCode: "复制验证码",
    later: "稍后",
    notUrgent: "不紧急",
    laterReminderTitle: (subject) => `稍后处理：${subject}`,
  },
};

export function pushActionCopy(language: string | null | undefined): PushActionCopy {
  return COPY[resolveNotificationLanguage(language)];
}

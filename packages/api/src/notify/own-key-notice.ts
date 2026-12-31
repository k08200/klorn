/**
 * The one notice in the app that the user's own AI key has stopped working
 * (llm/own-key-status.ts decides when). It stays in the bell and rings nothing:
 * the work goes on, so it is no reason to interrupt. In the user's notification
 * language, in plain words, with nothing of the provider's text or the key.
 */

import { prisma } from "../db.js";
import type { OwnKeyFailure } from "../llm/own-key-failure.js";
import { pushNotification } from "../websocket.js";
import { getUserNotificationLanguage, type NotificationLanguage } from "./notification-strings.js";

/** Where the key is (web Settings → Assistant). */
export const OWN_KEY_LINK = "/settings/assistant";
const TYPE = "billing";

interface OwnKeyCopy {
  title: string;
  why: Record<OwnKeyFailure, string>;
  /** What happens meanwhile. */
  meanwhile: string;
  next: Record<OwnKeyFailure, string>;
}

export const OWN_KEY_COPY: Record<NotificationLanguage, OwnKeyCopy> = {
  en: {
    title: "Your own AI key has stopped working",
    why: {
      rejected: "Your key is no longer accepted. It may have been deleted or replaced.",
      no_credit: "The account behind your key has no credit left.",
      limit: "Your key has reached the limit set for it.",
    },
    meanwhile: "Your mail is still being sorted: Klorn's AI takes over, within your plan's limit.",
    next: {
      rejected: "To use your own key again, save a new one in Settings → Assistant.",
      no_credit: "Once you have added credit there, Klorn uses your key again by itself.",
      limit: "Once the limit is lifted or starts over, Klorn uses your key again by itself.",
    },
  },
  ko: {
    title: "내 AI 키가 작동하지 않습니다",
    why: {
      rejected: "키가 더 이상 받아들여지지 않습니다. 삭제되었거나 새 키로 바뀌었을 수 있습니다.",
      no_credit: "키가 연결된 계정에 남은 금액이 없습니다.",
      limit: "키에 정해 둔 한도를 다 썼습니다.",
    },
    meanwhile: "메일 분류는 계속됩니다. 그동안 요금제 한도 안에서 Klorn의 AI가 대신합니다.",
    next: {
      rejected: "내 키를 다시 쓰려면 설정 → 어시스턴트에서 새 키를 저장하세요.",
      no_credit: "금액을 충전하면 Klorn이 알아서 내 키를 다시 씁니다.",
      limit: "한도를 늘리거나 한도가 새로 시작되면 Klorn이 알아서 내 키를 다시 씁니다.",
    },
  },
  zh: {
    title: "你自己的 AI 密钥已无法使用",
    why: {
      rejected: "密钥不再被接受，可能已被删除或更换。",
      no_credit: "密钥所属账户的余额已用完。",
      limit: "密钥已达到为它设定的上限。",
    },
    meanwhile: "邮件分类不会中断：在此期间由 Klorn 的 AI 在你的套餐额度内代为处理。",
    next: {
      rejected: "要重新使用自己的密钥，请在“设置 → 助理”中保存新密钥。",
      no_credit: "充值后，Klorn 会自动重新使用你的密钥。",
      limit: "上限提高或重新开始计算后，Klorn 会自动重新使用你的密钥。",
    },
  },
};

export function ownKeyNoticeText(
  language: NotificationLanguage,
  failure: OwnKeyFailure,
): { title: string; message: string } {
  const copy = OWN_KEY_COPY[language];
  const gap = language === "zh" ? "" : " ";
  return {
    title: copy.title,
    message: [copy.why[failure], copy.meanwhile, copy.next[failure]].join(gap),
  };
}

/** Rejects when the bell row cannot be stored; the caller reports it. */
export async function announceOwnKeyFailure(userId: string, failure: OwnKeyFailure): Promise<void> {
  const { title, message } = ownKeyNoticeText(await getUserNotificationLanguage(userId), failure);
  const row = await prisma.notification.create({
    data: { userId, type: TYPE, title, message, link: OWN_KEY_LINK },
    select: { id: true, createdAt: true },
  });
  pushNotification(userId, {
    id: row.id,
    type: TYPE,
    title,
    message,
    createdAt: row.createdAt.toISOString(),
    link: OWN_KEY_LINK,
  });
}

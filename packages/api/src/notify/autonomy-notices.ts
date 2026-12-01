/**
 * Bell notices for per-contact consent (epic #1844), in the user's notification
 * language (en / ko / zh; notification-strings.ts).
 *
 *  - noteGrantCreated: every new approval rings the bell, so an approval made
 *    from a stolen session is visible to the user right away.
 *  - noteConsentRollout: once per user (only a full data wipe, which starts
 *    the account over, resets it), when auto mode is on, nobody is approved
 *    yet and the user can act on it: auto mode sends nothing until the user
 *    approves someone. "Clear all" keeps the row (hidden), or the next sweep
 *    would post it again.
 *
 * The text names the web app: the Mac app shows these too, opens no link from
 * them and has no approvals screen.
 *
 * Fail-soft: a notice that cannot be written is logged, never thrown, so it
 * can never undo the approval or break the sweep.
 */

import { autoSendStatus } from "../agentcore/auto-send-status.js";
import { listReplyInboxes } from "../agentcore/autonomy-inboxes.js";
import { loadSuggestions } from "../agentcore/autonomy-suggestions.js";
import { prisma } from "../db.js";
import { logDbFailure } from "../report-db-failure.js";
import { CONSENT_ROLLOUT_DEDUPE_KEY } from "./autonomy-rollout-key.js";
import type { NotificationLanguage } from "./notification-strings.js";
import { getUserNotificationLanguage } from "./notification-strings.js";

export { CONSENT_ROLLOUT_DEDUPE_KEY };

/** Where the user manages approvals (web settings → Assistant, the replies panel). */
export const AUTONOMY_SETTINGS_LINK = "/settings/assistant";

interface AutonomyCopy {
  grantTitle: (address: string) => string;
  grantBody: (address: string, inboxAddress: string) => string;
  rolloutTitle: string;
  rolloutBody: (suggested: number) => string;
}

export const AUTONOMY_COPY: Record<NotificationLanguage, AutonomyCopy> = {
  en: {
    grantTitle: (address) => `Klorn may now reply to ${address}`,
    grantBody: (address, inboxAddress) =>
      `You approved automatic replies to ${address} for mail on ${inboxAddress}. If this wasn't you, remove it in the Klorn web app, under Settings → Assistant.`,
    rolloutTitle: "Choose who Klorn may reply to",
    rolloutBody: (suggested) =>
      suggested > 0
        ? `Auto mode now replies only to people you approve. ${suggested} suggested from your sent mail. Auto mode sends nothing until you approve someone in the Klorn web app, under Settings → Assistant.`
        : "Auto mode now replies only to people you approve. Auto mode sends nothing until you approve someone in the Klorn web app, under Settings → Assistant.",
  },
  ko: {
    grantTitle: (address) => `이제 Klorn이 ${address}에게 답장할 수 있어요`,
    grantBody: (address, inboxAddress) =>
      `${address}에게 자동 답장을 허락했어요(받은 메일함: ${inboxAddress}). 직접 하신 게 아니라면 Klorn 웹 앱의 설정 → 어시스턴트에서 해제하세요.`,
    rolloutTitle: "Klorn이 답장할 사람을 골라 주세요",
    rolloutBody: (suggested) =>
      suggested > 0
        ? `이제 자동 모드는 허락한 사람에게만 답장해요. 보낸 메일을 바탕으로 ${suggested}명을 추천했어요. Klorn 웹 앱의 설정 → 어시스턴트에서 누군가를 허락하기 전까지 자동 모드는 아무것도 보내지 않아요.`
        : "이제 자동 모드는 허락한 사람에게만 답장해요. Klorn 웹 앱의 설정 → 어시스턴트에서 누군가를 허락하기 전까지 자동 모드는 아무것도 보내지 않아요.",
  },
  zh: {
    grantTitle: (address) => `Klorn 现在可以回复 ${address}`,
    grantBody: (address, inboxAddress) =>
      `你已允许对 ${inboxAddress} 收到的来自 ${address} 的邮件自动回复。如果不是你本人操作，请在 Klorn 网页版的“设置 → 助理”中取消。`,
    rolloutTitle: "请选择 Klorn 可以回复的人",
    rolloutBody: (suggested) =>
      suggested > 0
        ? `自动模式现在只回复你允许的人。我们根据你发过的邮件推荐了 ${suggested} 人。在 Klorn 网页版的“设置 → 助理”中允许某人之前，自动模式不会发送任何邮件。`
        : "自动模式现在只回复你允许的人。在 Klorn 网页版的“设置 → 助理”中允许某人之前，自动模式不会发送任何邮件。",
  },
};

export async function noteGrantCreated(
  userId: string,
  grant: { address: string; inboxAddress: string },
): Promise<void> {
  try {
    const copy = AUTONOMY_COPY[await getUserNotificationLanguage(userId)];
    await prisma.notification.create({
      data: {
        userId,
        type: "email",
        isRead: false,
        title: copy.grantTitle(grant.address),
        message: copy.grantBody(grant.address, grant.inboxAddress),
        link: AUTONOMY_SETTINGS_LINK,
      },
    });
  } catch (err) {
    logDbFailure("[AUTONOMY] grant notice failed", err);
  }
}

/** Already posted? (cheap check before computing suggestions). */
export async function consentRolloutNoted(userId: string): Promise<boolean> {
  const row = await prisma.notification.findFirst({
    where: { userId, dedupeKey: CONSENT_ROLLOUT_DEDUPE_KEY },
    select: { id: true },
  });
  return row !== null;
}

export async function noteConsentRollout(userId: string, suggested: number): Promise<void> {
  try {
    const copy = AUTONOMY_COPY[await getUserNotificationLanguage(userId)];
    await prisma.notification.create({
      data: {
        userId,
        type: "email",
        isRead: false,
        dedupeKey: CONSENT_ROLLOUT_DEDUPE_KEY,
        title: copy.rolloutTitle,
        message: copy.rolloutBody(suggested),
        link: AUTONOMY_SETTINGS_LINK,
      },
    });
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code !== "P2002") logDbFailure("[AUTONOMY] consent rollout notice failed", err);
  }
}

/**
 * Can the user act on the notice now: automatic replies can be sent for them
 * (not stopped by their organization, their plan or the pause), and there is
 * an inbox to approve someone on? What the approvals screen shows.
 */
async function canChooseNow(userId: string): Promise<boolean> {
  if ((await autoSendStatus(userId)) !== "on") return false;
  return (await listReplyInboxes(userId)).some((inbox) => inbox.status === "ready");
}

/**
 * Auto mode is on but nobody is approved: tell the user once, with how many
 * contacts their sent mail suggests. Posted only when they can act on it, so
 * the one notice is never spent on someone who cannot; the next sweep asks
 * again. Fail-soft (logged, never thrown).
 */
export async function announceConsentRolloutOnce(userId: string): Promise<void> {
  try {
    if (await consentRolloutNoted(userId)) return;
    if (!(await canChooseNow(userId))) return;
    const suggested = (await loadSuggestions(userId)).length;
    await noteConsentRollout(userId, suggested);
  } catch (err) {
    logDbFailure("[AUTONOMY] consent rollout check failed", err);
  }
}

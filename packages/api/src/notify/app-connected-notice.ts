/**
 * Tells the user that an app was connected to their account through MCP OAuth
 * (step A7 PR 5, docs/mcp/oauth-authorization-server.md), in their notification
 * language. Someone can send a person a consent link for an app they control;
 * this notice and the connected-apps list are how the user finds out, so it
 * reaches the bell, open clients and their devices.
 *
 * The text has to make sense on its own and name the web app: the Mac app
 * opens no link from a notification, and a push tapped in the phone app opens
 * Today. The type is none of the ones clients route by ("email" would open
 * Mail on the Mac).
 *
 * Fail-soft: a notice that cannot be stored is retried, then reported, never
 * thrown, so it can never undo the connection it is about. A device push
 * follows the user's quiet hours, like every other.
 */

import type { ApiKeyPermissionWire } from "@klorn/contract";
import { prisma } from "../db.js";
import { effectivePermission } from "../mcp/principal.js";
import { isDataWipeFenceError } from "../privacy/data-wipe-fence-error.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { pushNotification } from "../websocket.js";
import { getUserNotificationLanguage, type NotificationLanguage } from "./notification-strings.js";
import { sendPushNotification } from "./push.js";

/** Where the user sees and disconnects apps (web settings). */
export const CONNECTED_APPS_LINK = "/settings/integrations";

const TYPE = "security";
const UNIQUE_VIOLATION = "P2002";
/** Waits before the second and the third attempt to store the notice. */
const RETRY_DELAYS_MS = [1_000, 30_000];

interface AppConnectedCopy {
  title: (app: string) => string;
  /** `canWrite` as the consent screen describes it (mcpConsent.permission.readWrite). */
  body: (canWrite: boolean) => string;
}

export const APP_CONNECTED_COPY: Record<NotificationLanguage, AppConnectedCopy> = {
  en: {
    title: (app) => `${app} is now connected to Klorn`,
    body: (canWrite) =>
      `It can read your mail and calendar through Klorn.${
        canWrite
          ? " It can also mark mail read, create reply drafts and change how mail is sorted."
          : ""
      } If you didn't connect it, disconnect it in the Klorn web app, under Settings → Integrations.`,
  },
  ko: {
    title: (app) => `${app} 앱이 Klorn에 연결됐어요`,
    body: (canWrite) =>
      `이제 이 앱이 Klorn을 통해 메일과 캘린더를 읽을 수 있어요.${
        canWrite
          ? " 메일을 읽음으로 표시하고, 답장 초안을 만들고, 메일 분류를 바꿀 수도 있어요."
          : ""
      } 직접 연결한 게 아니라면 Klorn 웹 앱의 설정 → 연동에서 연결을 해제하세요.`,
  },
  zh: {
    title: (app) => `${app} 已连接到 Klorn`,
    body: (canWrite) =>
      `该应用现在可以通过 Klorn 读取你的邮件和日历。${
        canWrite ? "它还可以将邮件标记为已读、创建回复草稿并更改分类。" : ""
      }如果不是你本人连接的，请在 Klorn 网页版的“设置 → 集成”中断开连接。`,
  },
};

export interface ConnectedApp {
  readonly userId: string;
  readonly grantId: string;
  readonly name: string;
  /** As stored; the text says what it allows now. */
  readonly permission: ApiKeyPermissionWire;
}

/** The bell row, or null when this connection already has one. */
async function createNotice(app: ConnectedApp, title: string, message: string) {
  try {
    return await prisma.notification.create({
      data: {
        userId: app.userId,
        type: TYPE,
        dedupeKey: `mcp-oauth-grant:${app.grantId}`,
        title,
        message,
        link: CONNECTED_APPS_LINK,
      },
      select: { id: true, createdAt: true },
    });
  } catch (err) {
    if ((err as { code?: string })?.code === UNIQUE_VIOLATION) return null;
    throw err;
  }
}

/** Open clients and devices, each best effort: the bell row is already stored. */
function tellClients(
  app: ConnectedApp,
  notice: { id: string; createdAt: Date },
  title: string,
  message: string,
): void {
  const ids = { grantId: app.grantId };
  void sendPushNotification(
    app.userId,
    { title, body: message, url: CONNECTED_APPS_LINK, notificationId: notice.id },
    "system",
  ).catch((err: unknown) => logDbFailure("[MCP-OAUTH] connected-app push failed", err, { ids }));
  try {
    pushNotification(app.userId, {
      id: notice.id,
      type: TYPE,
      title,
      message,
      createdAt: notice.createdAt.toISOString(),
      link: CONNECTED_APPS_LINK,
    });
  } catch (err) {
    logDbFailure("[MCP-OAUTH] connected-app live update failed", err, { ids });
  }
}

async function announce(app: ConnectedApp): Promise<void> {
  const copy = APP_CONNECTED_COPY[await getUserNotificationLanguage(app.userId)];
  const title = copy.title(app.name);
  const message = copy.body(effectivePermission(app.permission) === "read_write");
  const notice = await createNotice(app, title, message);
  if (notice) tellClients(app, notice, title, message);
}

/** Unref'd, so a pending retry never holds up a shutdown. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref?.());

/**
 * Never rejects, and can take as long as its retries, so callers do not await
 * it. A notice lost to the last attempt is reported to Sentry: the list in
 * Settings is then the only sign of the connection.
 *
 * A retry does not check whether the connection has ended meanwhile: the app
 * can end it too, and one that read mail and left is what the user most needs
 * to hear about. A data wipe stops the retries: its fence refuses the notice,
 * as it refuses everything from before the wipe.
 */
export async function noteAppConnected(app: ConnectedApp): Promise<void> {
  for (const retryInMs of [...RETRY_DELAYS_MS, null]) {
    try {
      await announce(app);
      return;
    } catch (err) {
      if (isDataWipeFenceError(err)) return;
      if (retryInMs === null) {
        captureDbFailure("[MCP-OAUTH] connected-app notice failed", err, {
          tags: { scope: "mcp-oauth.connected-notice" },
          extra: { grantId: app.grantId },
        });
        return;
      }
      logDbFailure("[MCP-OAUTH] connected-app notice failed, retrying", err, {
        ids: { grantId: app.grantId },
      });
      await wait(retryInMs);
    }
  }
}

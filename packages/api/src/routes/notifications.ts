import type { CodeEnterResponse, NotificationListResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requestSessionId, requireAuth } from "../auth.js";
import {
  clearNotifications,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../background.js";
import { verifyTierOverrideToken } from "../billing/tier-override-token.js";
import { CODE_ENTER_FLAGS, checklistOpenTo, codeEnterLive, codeEnterOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { overrideAttentionTier } from "../judge/attention-override.js";
import type { Tier } from "../judge/tiers.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { parseClientPlatform } from "../notify/alert-endpoints.js";
import { noteCodeEnterMismatch } from "../notify/code-enter-sites.js";
import { isReceiptAction } from "../notify/delivery-lifecycle.js";
import { desktopAlertState } from "../notify/desktop-alert.js";
import { desktopCatchUp, parseCatchUpIds } from "../notify/desktop-catchup.js";
import {
  listDesktopVerificationCodes,
  readCodeEnterSites,
  readDesktopVerificationCode,
  withCodeEnter,
} from "../notify/desktop-verification-codes.js";
import { noteEmailBellRowsRead } from "../notify/email-bell.js";
import { isSafePushEndpoint } from "../notify/is-safe-push-endpoint.js";
import {
  enrichNotifications,
  notificationBudget,
  notificationDelivery,
} from "../notify/notification-center.js";
import { getVapidPublicKey, sendPushNotification } from "../notify/push.js";
import { getPushDeliveryStats, recordPushReceipt } from "../notify/push-delivery.js";
import { sendDevicePush } from "../notify/push-device.js";
import { remindLaterFromPush } from "../notify/push-later.js";
import { verifyPushLaterToken } from "../notify/push-later-token.js";
import { isAllowedPushOrigin } from "../notify/push-origin-allowlist.js";
import { isPushTaskAction, verifyPushTaskToken } from "../notify/push-task-token.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { changeItem, remindLater } from "../pim/checklist/items.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

const listNotificationsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    unread: { type: "string", maxLength: 500 },
    limit: { type: "string", maxLength: 500 },
    // The language reasons render in (lang → Accept-Language → the stored
    // notification language), as on the firewall list.
    lang: LANG_QUERY_PROPERTY,
  },
} as const;

// Bell row ids are Prisma uuids: reject anything else before a query runs.
const notificationIdParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", pattern: "^[0-9a-fA-F-]{36}$" } },
} as const;

const desktopCatchUpQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ids: { type: "string", maxLength: 2000 },
  },
} as const;

// Delivery ids are Prisma uuids: reject anything else before a query runs.
const receiptParamsSchema = {
  type: "object",
  required: ["deliveryId"],
  properties: { deliveryId: { type: "string", pattern: "^[0-9a-fA-F-]{36}$" } },
} as const;

const pushDeliveryStatsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    hours: { type: "string", maxLength: 500 },
    limit: { type: "string", maxLength: 500 },
  },
} as const;

export async function notificationRoutes(app: FastifyInstance) {
  // POST /api/notifications/push/receipts/:deliveryId — public, high-entropy
  // receipt from the service worker (which has no session cookie). The 128-bit
  // deliveryId IS the capability: it is only ever delivered inside the recipient's
  // own push payload, and the write is a one-way, idempotent flag flip (received/
  // clicked) that returns no user data. Rate-limited like the sibling
  // tier-override endpoint so a leaked id can't be used to hammer receipt writes.
  app.post(
    "/push/receipts/:deliveryId",
    {
      schema: { params: receiptParamsSchema },
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { deliveryId } = request.params as { deliveryId: string };
      const { event, action } = (request.body || {}) as { event?: unknown; action?: unknown };
      if (event !== "received" && event !== "clicked" && event !== "actioned") {
        return reply.code(400).send({ error: "Invalid receipt event" });
      }
      // "actioned" names the action button used (Copy code / Reply / Later); nothing else
      // carries one. An older service worker still reports a button as "clicked".
      if (event === "actioned" ? !isReceiptAction(action) : action !== undefined) {
        return reply.code(400).send({ error: "Invalid receipt action" });
      }
      await recordPushReceipt(
        deliveryId,
        event,
        new Date(),
        event === "actioned" && isReceiptAction(action) ? action : undefined,
      );
      return reply.code(204).send();
    },
  );

  // POST /api/notifications/push/tier-override — public, capability-authenticated
  // one-tap retier. Web pushes carried it as "Later" → QUEUE / "Mute" → SILENT
  // until decision N1 (2026-11-08) replaced those buttons with Reply / Later
  // (POST /push/later); it stays for tokens already delivered (7-day TTL). The signed token (NOT a session cookie — the service
  // worker has none) is the authorization; it is scoped to exactly one
  // (userId, itemId). Only the safe, reversible tiers are accepted here, so a
  // capability can never escalate an item to PUSH/AUTO.
  app.post(
    "/push/tier-override",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { token, tier } = (request.body || {}) as { token?: string; tier?: string };
      if (typeof token !== "string" || typeof tier !== "string") {
        return reply.code(400).send({ error: "Invalid override request" });
      }
      const grant = verifyTierOverrideToken(token);
      if (!grant) {
        return reply.code(401).send({ error: "Invalid or expired token" });
      }
      // Tier is enforced from the TOKEN's permitted set, not just a route
      // allowlist — a capability can only ever apply what it was minted for.
      if (!grant.tiers.includes(tier)) {
        return reply.code(403).send({ error: "Token not permitted to apply this tier" });
      }
      const result = await overrideAttentionTier(grant.userId, grant.itemId, tier as Tier);
      if (!result.ok) {
        return reply.code(404).send({ error: "Attention item not found" });
      }
      return reply.code(200).send({ ok: true, tier: result.tier });
    },
  );

  // POST /api/notifications/push/later — public, capability-authenticated
  // "Later" from a web push action (decision N1): the mail's later-today
  // reminder. The signed token names exactly one (user, email); the service
  // checks the mail is that user's own, and a repeat sets no second reminder.
  app.post(
    "/push/later",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { token } = (request.body || {}) as { token?: unknown };
      if (typeof token !== "string" || token.length === 0) {
        return reply.code(400).send({ error: "Invalid later request" });
      }
      const grant = verifyPushLaterToken(token);
      if (!grant) {
        return reply.code(401).send({ error: "Invalid or expired token" });
      }
      const result = await remindLaterFromPush(grant);
      if (!result.ok) {
        return reply.code(404).send({ error: "Email not found" });
      }
      // The user tapped Later on the notification: same signal as in-app Later.
      noteEmailOutcome(grant.userId, grant.emailId, "SNOOZED");
      return reply.code(200).send({ ok: true });
    },
  );

  // POST /api/notifications/push/task — public, capability-authenticated Done / In 1
  // hour / Tomorrow from a checklist notification. The signed token names exactly one
  // (user, item). A finished or deleted item, or one with a new time, is left alone.
  app.post(
    "/push/task",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { token, action } = (request.body || {}) as { token?: unknown; action?: unknown };
      if (typeof token !== "string" || !token || !isPushTaskAction(action)) {
        return reply.code(400).send({ error: "Invalid request" });
      }
      const grant = verifyPushTaskToken(token);
      if (!grant) return reply.code(401).send({ error: "Invalid or expired token" });
      const { userId, taskId } = grant;
      const item = !checklistOpenTo(userId)
        ? null
        : action === "task-done"
          ? await changeItem(userId, taskId, { state: "done" })
          : await remindLater(
              userId,
              taskId,
              action === "task-hour" ? "hour" : "tomorrow",
              new Date(),
              true,
            );
      if (!item) return reply.code(404).send({ error: "Not found" });
      return reply.code(200).send({ ok: true });
    },
  );

  app.addHook("preHandler", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (
      path.startsWith("/push/receipts/") ||
      path.startsWith("/api/notifications/push/receipts/") ||
      // One-tap tier override from a notification action: authenticated by the
      // signed capability token in the body, not a session (the SW has none).
      path.startsWith("/push/tier-override") ||
      path.startsWith("/api/notifications/push/tier-override") ||
      // "Later" from a notification action: the signed push-later token in the
      // body is the credential, as for the tier override.
      path === "/push/later" ||
      path === "/api/notifications/push/later" ||
      // A checklist notification's buttons: the signed push-task token, likewise.
      path === "/push/task" ||
      path === "/api/notifications/push/task" ||
      // The SW's pushsubscriptionchange handler has no auth token; the
      // rotate route authenticates by matching the OLD endpoint (a
      // high-entropy capability URL) against an existing row instead.
      path.startsWith("/push/rotate") ||
      path.startsWith("/api/notifications/push/rotate")
    ) {
      return;
    }
    return requireAuth(request, reply);
  });

  // GET /api/notifications — Get notifications (supports ?unread=true&limit=50).
  // Each row also carries the notification center's optional fields (lane,
  // reason, held, group; @klorn/contract notification-center.ts), and the list
  // carries `budget` when the interrupt budget applies to the user. All
  // additive: when an enrichment read fails the list goes out as before.
  app.get(
    "/",
    { schema: { querystring: listNotificationsQuerySchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { unread, limit } = request.query as { unread?: string; limit?: string };
      const notifs = await getNotifications(userId, {
        unreadOnly: unread === "true",
        limit: listLimit(limit),
      });
      const [rows, budget] = await Promise.all([
        withCenterFields(userId, notifs, () => readerLanguageFor(request, reply, userId)),
        budgetIfApplies(userId),
      ]);
      const response: NotificationListResponse = {
        notifications: rows,
        count: rows.length,
        unread: rows.filter((n) => !n.isRead).length,
        ...(budget ? { budget } : {}),
      };
      return response;
    },
  );

  // GET /api/notifications/:id/delivery — where this bell row's alert landed:
  // { deliveredTo, channels } (notify/notification-center.ts). 404 when the
  // row is not the caller's.
  app.get(
    "/:id/delivery",
    {
      schema: { params: notificationIdParamsSchema },
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const delivery = await notificationDelivery(userId, id);
      if (!delivery) return reply.code(404).send({ error: "Notification not found" });
      return delivery;
    },
  );

  // GET /api/notifications/desktop-catchup?ids=a,b — Windows desktop shell:
  // of these bell rows, the urgent mails missed while it was closed that still
  // deserve a toast (decision N6, notify/desktop-catchup.ts).
  app.get(
    "/desktop-catchup",
    {
      schema: { querystring: desktopCatchUpQuerySchema },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const ids = parseCatchUpIds((request.query as { ids?: unknown }).ids ?? "");
      if (!ids) return reply.code(400).send({ error: "Invalid ids" });
      return desktopCatchUp(userId, ids);
    },
  );

  // The Mac discovers only opaque ids. The copy action (Mac, web /code) gets the
  // secret on a fresh authenticated request, with neither preview nor code in the URL.
  // `for=enter`: the app would type it, which CODE_ENTER decides. Without it the
  // code is for copying, which no flag closes.
  //
  // An app that names itself (`?app=mac`) also gets `enter: true` on each code
  // it may offer Enter for, so that its notification can have both buttons from
  // the start. Without a name, or while CODE_ENTER is closed to that app, the
  // answer has no such field.
  app.get(
    "/desktop-verification-codes",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const userId = getUserId(request);
      const { app: name } = request.query as { app?: unknown };
      const items = await listDesktopVerificationCodes(userId);
      if (name === undefined || !codeEnterOpenTo(userId, name)) return { items };
      return { items: await Promise.all(items.map((item) => withCodeEnter(userId, item))) };
    },
  );

  app.post(
    "/desktop-verification-codes/:id",
    {
      schema: { params: notificationIdParamsSchema },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { id } = request.params as { id: string };
      const use = request.query as { for?: unknown; app?: unknown };
      const userId = getUserId(request);
      const allowed =
        use.for === undefined || (use.for === "enter" && codeEnterOpenTo(userId, use.app));
      const read = allowed ? await readDesktopVerificationCode(userId, id) : null;
      if (read === null) return reply.code(404).send({ error: "Verification code unavailable" });
      noteEmailBellRowsRead(userId, read.mail);
      return { code: read.code, expiresAt: read.expiresAt };
    },
  );

  // GET …/desktop-verification-codes/:id/enter — may the notification offer
  // "Enter", and on which hosts may it type by itself (CODE_ENTER; the default
  // 404 while closed, so the button can be withdrawn without a release). `app`
  // names the asking app: each one is opened on its own.
  app.get(
    "/desktop-verification-codes/:id/enter",
    {
      onRequest: darkRouteGate(codeEnterLive),
      preHandler: async (request, reply) => {
        const { app: name } = request.query as { app?: unknown };
        if (!codeEnterOpenTo(getUserId(request), name)) return replyRouteNotFound(request, reply);
      },
      schema: { params: notificationIdParamsSchema },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply): Promise<CodeEnterResponse> => {
      reply.header("Cache-Control", "private, no-store");
      const { id } = request.params as { id: string };
      const sites = await readCodeEnterSites(getUserId(request), id);
      if (sites === null) {
        return reply.code(404).send({ error: "Verification code unavailable" } as never);
      }
      return sites;
    },
  );

  // POST …/desktop-verification-codes/enter-mismatch — an app did not type
  // because the page was another site. It names no mail, site or title.
  app.post(
    "/desktop-verification-codes/enter-mismatch",
    {
      onRequest: darkRouteGate(codeEnterLive),
      preHandler: cohortGate(CODE_ENTER_FLAGS),
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (_request, reply) => {
      noteCodeEnterMismatch();
      return reply.code(204).send();
    },
  );

  // PATCH /api/notifications/:id/read — Mark single notification as read.
  // The write is scoped to the caller's own bell rows, so another user's row,
  // a missing one, a hidden claim and a row cleared from the bell all get the
  // same 404: the answer never says whether someone else's id exists. A
  // "Clear all" landing mid-request gets that 404 too, not a 500.
  app.patch(
    "/:id/read",
    { schema: { params: notificationIdParamsSchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const marked = await markNotificationRead(userId, id);
      if (!marked) return reply.code(404).send({ error: "Notification not found" });
      return reply.code(204).send();
    },
  );

  // PATCH /api/notifications/read-all — Mark all as read
  app.patch("/read-all", async (request, reply) => {
    const userId = getUserId(request);
    await markAllNotificationsRead(userId);
    return reply.code(204).send();
  });

  // DELETE /api/notifications — Clear all notifications
  app.delete("/", async (request, reply) => {
    const userId = getUserId(request);
    await clearNotifications(userId);
    return reply.code(204).send();
  });

  // GET /api/notifications/alert-state — may a desktop banner interrupt now?
  // The native Mac app polls for mail and meetings, so it never sees the
  // `alert` tag the Windows shell reads off real-time frames. It asks here
  // before posting a banner and gets the same gate (category opt-outs, quiet
  // hours in the user's zone, focus rule): { alerts: { push, meeting } }, each
  // { allowed: true } or { allowed: false, reason }. On any failure the Mac
  // fails closed: it rings nothing unverified and holds new PUSH mail until a
  // later read answers, so a 503 here delays a banner but never loses the mail.
  app.get("/alert-state", async (request, reply) => {
    const userId = getUserId(request);
    try {
      return { alerts: await desktopAlertState(userId) };
    } catch (err) {
      logDbFailure("[NOTIFY] alert-state gate failed", err, { level: "error", ids: { userId } });
      captureDbFailure("[NOTIFY] alert-state gate failed", err, {
        tags: { scope: "notify.alert-state" },
        extra: { userId },
      });
      return reply.code(503).send({ error: "Alert state unavailable" });
    }
  });

  // GET /api/notifications/vapid-key — Get public VAPID key for push subscription
  app.get("/vapid-key", async () => {
    return { publicKey: getVapidPublicKey() };
  });

  // POST /api/notifications/push/subscribe — Register push subscription
  app.post("/push/subscribe", async (request, reply) => {
    const userId = getUserId(request);
    const {
      endpoint,
      keys,
      origin: bodyOrigin,
      deviceId: rawDeviceId,
      resubscribed,
    } = request.body as {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      origin?: string;
      deviceId?: string;
      resubscribed?: unknown;
    };

    if (!endpoint || !keys?.p256dh || !keys?.auth) {
      return reply.code(400).send({ error: "Invalid push subscription" });
    }

    // The SW's web origin determines where a notificationclick openWindow()
    // lands. Reject subs whose origin is not in the current allowlist so we
    // never silently keep delivering to a retired domain (see
    // push-origin-allowlist.ts).
    const claimedOrigin = bodyOrigin || (request.headers.origin as string | undefined);
    if (!claimedOrigin || !isAllowedPushOrigin(claimedOrigin)) {
      return reply.code(400).send({ error: "Push subscription origin not allowed" });
    }
    const normalizedOrigin = new URL(claimedOrigin).origin;

    // Single source of truth for the SSRF check — shared with delivery time
    // (notify/is-safe-push-endpoint.ts), which has the complete 127/8 + IPv6 +
    // IPv4-mapped coverage a second local copy kept drifting from.
    if (!isSafePushEndpoint(endpoint)) {
      return reply.code(400).send({ error: "Invalid or disallowed push endpoint" });
    }

    // A client-generated stable browser id (localStorage UUID, ~36 chars).
    // Bound the length so a malicious client can't stuff the column; anything
    // unexpected is treated as a legacy client (no prune) rather than rejected,
    // so a quirky browser still receives push — it just can't self-dedupe.
    const DEVICE_ID_MAX_LEN = 128;
    const deviceId =
      typeof rawDeviceId === "string" &&
      rawDeviceId.length > 0 &&
      rawDeviceId.length <= DEVICE_ID_MAX_LEN
        ? rawDeviceId
        : undefined;

    const safeEndpointForLog = endpoint.replace(/[\r\n]/g, "").slice(0, 60);
    console.log(
      `[PUSH-SUB] Registering push subscription for user ${userId}: ${safeEndpointForLog}...`,
    );

    // Collapse this browser to a single server-side subscription so one
    // notification can't fan out to a stale duplicate (the "Daily Briefing
    // arrives twice" bug). Delete this device's previous endpoint rows, plus any
    // LEGACY rows on this origin that predate deviceId (deviceId IS NULL) —
    // those are almost always this same browser's pre-migration orphans. A
    // legacy row that actually belonged to a different browser self-heals: that
    // browser re-registers with its own deviceId on its next app open. Once
    // every client carries a deviceId, the NULL branch is inert. Scoped to the
    // caller's userId so it can never touch another user's subscriptions.
    if (deviceId) {
      await prisma.pushSubscription.deleteMany({
        where: {
          userId,
          endpoint: { not: endpoint },
          OR: [{ deviceId }, { deviceId: null, origin: normalizedOrigin }],
        },
      });
    }

    // Label for settings → "Where you get alerts": derived browser/OS only.
    const { browser, os } = parseClientPlatform(request.headers["user-agent"]);

    const sessionId = await requestSessionId(request);
    await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: {
        userId,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        origin: normalizedOrigin,
        deviceId,
        browser,
        os,
        sessionId,
      },
      update: {
        userId,
        sessionId,
        p256dh: keys.p256dh,
        auth: keys.auth,
        origin: normalizedOrigin,
        deviceId,
        browser,
        os,
        // The web app's "turn alerts back on" (a click) says so: restart the
        // zombie run and lift the flag even if the browser handed back the same
        // endpoint. The routine re-registration on every app load does not, so
        // it cannot wipe out the evidence (notify/push-zombie.ts).
        ...(resubscribed === true
          ? {
              endpointSince: new Date(),
              needsResubscribeAt: null,
              failureCount: 0,
              lastFailedAt: null,
            }
          : {}),
      },
    });
    console.log(`[PUSH-SUB] Successfully registered push subscription for user ${userId}`);

    return reply.code(201).send({ success: true });
  });

  // POST /api/notifications/push/rotate — Swap a rotated subscription.
  // Called by the service worker's pushsubscriptionchange handler, which has
  // no auth token. The OLD endpoint is the credential: it is an unguessable
  // capability URL that must match an existing row. Rows are only ever
  // UPDATED in place (same user, same origin) — this route can never create
  // a subscription for an attacker-chosen user.
  app.post("/push/rotate", async (request, reply) => {
    const rotate = parseRotateBody(request.body);
    if (!rotate) return reply.code(400).send({ error: "Invalid rotate payload" });
    const { oldEndpoint, endpoint, keys } = rotate;
    // Single source of truth for the SSRF check — shared with delivery time
    // (notify/is-safe-push-endpoint.ts), which has the complete 127/8 + IPv6 +
    // IPv4-mapped coverage a second local copy kept drifting from.
    if (!isSafePushEndpoint(endpoint)) {
      return reply.code(400).send({ error: "Invalid or disallowed push endpoint" });
    }

    const existing = await prisma.pushSubscription.findUnique({
      where: { endpoint: oldEndpoint },
      select: { id: true, userId: true },
    });
    if (!existing) {
      // Unknown old endpoint — nothing to rotate (and nothing to leak).
      return reply.code(404).send({ error: "Unknown subscription" });
    }

    // The new endpoint may already exist (double-fired event) — clear it
    // first so the unique constraint can't fail the swap.
    await prisma.pushSubscription.deleteMany({
      where: { endpoint, id: { not: existing.id } },
    });
    await prisma.pushSubscription.update({
      where: { id: existing.id },
      // A new endpoint is new evidence: the zombie run (notify/push-zombie.ts)
      // restarts from now and any flag on the old endpoint is lifted, as are
      // its consecutive failures.
      data: {
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        endpointSince: new Date(),
        needsResubscribeAt: null,
        failureCount: 0,
        lastFailedAt: null,
      },
    });
    console.log(`[PUSH-SUB] Rotated subscription for user ${existing.userId}`);
    return reply.code(204).send();
  });

  // POST /api/notifications/push/test — Send a test push notification
  app.post("/push/test", async (request) => {
    const userId = getUserId(request);
    const result = await sendPushNotification(userId, {
      title: "Klorn test",
      body: "Push notifications are working.",
      url: "/chat",
    });
    return { sent: result.status === "sent" && result.accepted > 0, result };
  });

  // GET /api/notifications/push/delivery-stats — Push delivery observability
  app.get(
    "/push/delivery-stats",
    { schema: { querystring: pushDeliveryStatsQuerySchema } },
    async (request) => {
      const userId = getUserId(request);
      const { hours, limit } = request.query as { hours?: string; limit?: string };
      return getPushDeliveryStats(userId, {
        hours: parseOptionalInteger(hours),
        limit: parseOptionalInteger(limit),
      });
    },
  );

  // DELETE /api/notifications/push/unsubscribe — Remove push subscription
  app.delete("/push/unsubscribe", async (request, reply) => {
    const userId = getUserId(request);
    const { endpoint } = request.body as { endpoint: string };
    if (!endpoint) {
      return reply.code(400).send({ error: "Endpoint required" });
    }

    await prisma.pushSubscription.deleteMany({ where: { endpoint, userId } });
    return reply.code(204).send();
  });

  // --- Native device push (Capacitor mobile shell, FCM/APNs) ---

  const FCM_TOKEN_MAX_LEN = 512;

  // POST /api/notifications/push/device-token/register — Register a native push
  // token. The shell calls this on launch after sign-in. Upsert by the unique
  // token so a re-registration (or a token claimed by a new account) moves the
  // row to the current user instead of duplicating it.
  app.post("/push/device-token/register", async (request, reply) => {
    const userId = getUserId(request);
    const { token, platform, dataMessages, codeActions } = request.body as {
      token?: string;
      platform?: string;
      dataMessages?: unknown;
      codeActions?: unknown;
    };

    if (platform !== "android" && platform !== "ios") {
      return reply.code(400).send({ error: "platform must be 'android' or 'ios'" });
    }
    // Validate token shape per platform so garbage is rejected at registration,
    // not silently at send. FCM tokens are ~150-200 URL-safe chars; APNs tokens
    // are hex (64 today; Apple doesn't guarantee the length, so allow a range).
    const tokenOk =
      typeof token === "string" &&
      (platform === "ios"
        ? /^[0-9a-fA-F]{64,256}$/.test(token)
        : token.length <= FCM_TOKEN_MAX_LEN && /^[\w:.%-]+$/.test(token));
    if (!token || !tokenOk) {
      return reply.code(400).send({ error: "Invalid device push token" });
    }
    if (dataMessages !== undefined && typeof dataMessages !== "boolean") {
      return reply.code(400).send({ error: "dataMessages must be a boolean" });
    }
    if (codeActions !== undefined && typeof codeActions !== "boolean") {
      return reply.code(400).send({ error: "codeActions must be a boolean" });
    }
    // Android builds that post data-only pushes themselves say so; anything else
    // (iOS, an older Android build that omits the field) keeps notification messages.
    // Re-registration overwrites it, so a downgraded build falls back on its next launch.
    const posts = platform === "android" && dataMessages === true;
    // The same for an iOS build that has the Copy code buttons (KLORN_PUSH_CODE).
    const copiesCodes = platform === "ios" && codeActions === true;

    // A token is a stable device identifier. If it currently belongs to another
    // user (shared/MDM device, or a client sending a stale token), the upsert
    // below migrates it to the caller — log it so a hijack-shaped pattern is
    // visible rather than silent.
    const existing = await prisma.devicePushToken.findUnique({
      where: { token },
      select: { userId: true },
    });
    if (existing && existing.userId !== userId) {
      console.warn(
        `[PUSH-DEVICE] Device token reassigned from user ${existing.userId} to ${userId}`,
      );
    }

    const row = {
      userId,
      platform,
      dataMessages: posts,
      codeActions: copiesCodes,
      sessionId: await requestSessionId(request),
    };
    await prisma.devicePushToken.upsert({
      where: { token },
      create: { token, ...row },
      update: row,
    });
    console.log(`[PUSH-DEVICE] Registered ${platform} token for user ${userId}`);
    return reply.code(201).send({ success: true });
  });

  // DELETE /api/notifications/push/device-token — Unregister a token (sign-out).
  // Scoped to the caller so one user cannot drop another's.
  app.delete("/push/device-token", async (request, reply) => {
    const userId = getUserId(request);
    const { token } = request.body as { token?: string };
    if (!token) {
      return reply.code(400).send({ error: "Token required" });
    }
    await prisma.devicePushToken.deleteMany({ where: { token, userId } });
    return reply.code(204).send();
  });

  // POST /api/notifications/push/device-test — Ring the caller's device(s) via
  // FCM (Android). Proving path independent of the gated web-push pipeline.
  app.post("/push/device-test", async (request) => {
    const userId = getUserId(request);
    const result = await sendDevicePush(userId, {
      title: "Klorn test",
      body: "Native push is working.",
      url: "/chat",
    });
    return { sent: result.status === "sent" && result.accepted > 0, result };
  });
}

const DEFAULT_LIST_LIMIT = 50;
/** Every page is enriched (notify/notification-center.ts), so its size is bounded. */
export const MAX_LIST_LIMIT = 100;

/** `?limit`: 1..MAX_LIST_LIMIT; absent, unreadable or below 1 → the default. */
export function listLimit(raw: string | undefined): number {
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIST_LIMIT;
  return Math.min(parsed, MAX_LIST_LIMIT);
}

function parseOptionalInteger(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

interface RotateBody {
  oldEndpoint: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * POST /push/rotate's body, or null for anything else: no body at all (the
 * request then reached the handler with `body` undefined and destructuring it
 * threw a 500), JSON null, or a field of the wrong type (an object where the
 * endpoint string goes would have reached the database query).
 */
function parseRotateBody(body: unknown): RotateBody | null {
  if (typeof body !== "object" || body === null) return null;
  const { oldEndpoint, endpoint, keys } = body as Record<string, unknown>;
  if (!nonEmptyString(oldEndpoint) || !nonEmptyString(endpoint)) return null;
  if (typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (!nonEmptyString(p256dh) || !nonEmptyString(auth)) return null;
  return { oldEndpoint, endpoint, keys: { p256dh, auth } };
}

/**
 * The notification center fields on a page of bell rows. Additive: a failed
 * enrichment read is reported and the plain rows are returned, so the bell
 * never breaks because of it.
 */
async function withCenterFields(
  userId: string,
  rows: Awaited<ReturnType<typeof getNotifications>>,
  language: () => Promise<string>,
) {
  try {
    return await enrichNotifications(userId, rows, { language });
  } catch (err) {
    logDbFailure("[NOTIFY] notification center enrichment failed", err, {
      level: "error",
      ids: { userId },
    });
    captureDbFailure("[NOTIFY] notification center enrichment failed", err, {
      tags: { scope: "notify.center-enrich" },
      extra: { userId },
    });
    return rows;
  }
}

/** The day's interrupt budget, or null (does not apply, or the read failed: reported). */
async function budgetIfApplies(userId: string) {
  try {
    return await notificationBudget(userId);
  } catch (err) {
    logDbFailure("[NOTIFY] interrupt budget read failed", err, {
      level: "error",
      ids: { userId },
    });
    captureDbFailure("[NOTIFY] interrupt budget read failed", err, {
      tags: { scope: "notify.center-budget" },
      extra: { userId },
    });
    return null;
  }
}

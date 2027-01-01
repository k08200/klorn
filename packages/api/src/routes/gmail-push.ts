/**
 * Gmail Pub/Sub push endpoint.
 *
 * Flow:
 *   Gmail mailbox change → Google publishes to Pub/Sub topic →
 *   Pub/Sub push subscription posts here → we resolve the user and sync.
 *
 * Setup (ops):
 *   1. Create a Pub/Sub topic, e.g. projects/<proj>/topics/gmail-push.
 *   2. Grant roles/pubsub.publisher to gmail-api-push@system.gserviceaccount.com.
 *   3. Create a push subscription targeting POST /api/gmail/push.
 *      Configure either:
 *        (a) Authentication: enable OIDC token with the Pub/Sub service
 *            account; we accept tokens signed by Google and verify the
 *            email matches GMAIL_PUSH_OIDC_EMAIL (preferred), OR
 *        (b) Shared secret via Authorization: Bearer <GMAIL_PUSH_TOKEN>
 *            header — never via URL query (leaks into logs/Referer).
 *   4. Each user with Gmail connected calls POST /api/gmail/watch/enable
 *      to register their mailbox against the topic. Watches expire in 7
 *      days and need to be renewed (tracked as follow-up work).
 */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { MULTI_INBOX_SYNC_ENABLED } from "../config.js";
import { prisma } from "../db.js";
import { verifyGoogleOidcToken } from "../google-oidc.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { stoppable } from "../handover/stop-signal.js";
import { syncEmails } from "../mail/email-sync.js";
import { getAuthedInboxClient, registerGmailWatch, stopGmailWatch } from "../mail/gmail.js";
import { createSingleFlight } from "../mail/sync-single-flight.js";
import { usableGoogleTokenWhere } from "../mail/usable-google-token.js";
import { notifyConversationsUpdated } from "../notify/conversations-updated.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { addressLogTag } from "../security/address-log-tag.js";
import { captureError } from "../sentry.js";
import { timingSafeEqualStr } from "../timing-safe-equal.js";

function extractBearerToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

async function authorizePushRequest(
  req: FastifyRequest,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const oidcEmail = process.env.GMAIL_PUSH_OIDC_EMAIL;
  const shared = process.env.GMAIL_PUSH_TOKEN;
  const token = extractBearerToken(req);

  if (oidcEmail) {
    // Fail closed: without an audience, google-auth-library skips audience
    // binding entirely (audience: undefined), so ANY Google-signed token whose
    // email matches would be accepted. Require the audience to be configured
    // whenever OIDC auth is enabled, so verifyGoogleOidcToken always binds it.
    if (!process.env.GMAIL_PUSH_OIDC_AUDIENCE) {
      return { ok: false, reason: "OIDC audience not configured" };
    }
    if (!token) return { ok: false, reason: "missing OIDC token" };
    // Signature, expiry, and issuer are verified against Google's certs —
    // claims from an unverified decode are attacker-controlled and must
    // never be trusted on their own.
    const claims = await verifyGoogleOidcToken(token);
    if (!claims) return { ok: false, reason: "OIDC token failed verification" };
    if (claims.email_verified !== true) {
      return { ok: false, reason: "OIDC email not verified" };
    }
    if (claims.email?.toLowerCase() !== oidcEmail.toLowerCase()) {
      return { ok: false, reason: "OIDC email mismatch" };
    }
    return { ok: true };
  }

  if (shared) {
    if (token && timingSafeEqualStr(token, shared)) return { ok: true };
    return { ok: false, reason: "bearer token mismatch" };
  }

  return { ok: false, reason: "no auth configured" };
}

interface PubSubPushBody {
  message?: {
    data?: string;
    messageId?: string;
    publishTime?: string;
    attributes?: Record<string, string>;
  };
  subscription?: string;
}

interface GmailPushPayload {
  emailAddress: string;
  historyId: string | number;
}

// One sync per inbox at a time: pushes that land mid-sync fold into a single
// re-run instead of each starting its own concurrent sync (see
// sync-single-flight.ts). Keyed per inbox, so a user's linked inboxes still
// sync independently.
const pushSyncs = createSingleFlight<Awaited<ReturnType<typeof syncEmails>>>();

interface PushTarget {
  /** Single-flight key; also names the mailbox in logs ("user:<id>" or "linked:<id>"). */
  key: string;
  userId: string;
  sync: () => ReturnType<typeof syncEmails>;
}

interface PushTargets {
  targets: PushTarget[];
  /** Some row has this address, usable or not: the address is known. */
  matched: boolean;
  /** The first client lookup that threw; the other mailboxes are still in `targets`. */
  failure: { error: unknown } | null;
}

/**
 * Every mailbox a pushed address belongs to, usable connections only, each at
 * most once. `email` is lowercased, and every write path stores User.email and
 * LinkedInboxAccount.email via normalizeEmail, so an EXACT match finds them and
 * can use the indexes (this is the hottest path). We NEVER resolve a session
 * user by this address, only the rows' own user ids.
 */
async function resolvePushTargets(email: string): Promise<PushTargets> {
  const targets: PushTarget[] = [];
  let failure: PushTargets["failure"] = null;

  const user = await prisma.user.findFirst({ where: { email }, select: { id: true } });
  // One sync per user and address: the same mailbox can be a user's login and
  // also linked to it, or linked twice; syncing it twice is duplicate work.
  const syncedUsers = new Set<string>();
  if (user) {
    const uid = user.id;
    const token = await prisma.userToken.findFirst({
      where: usableGoogleTokenWhere([uid], new Date()),
      select: { userId: true },
    });
    if (token) {
      syncedUsers.add(uid);
      targets.push({ key: `user:${uid}`, userId: uid, sync: () => syncEmails(uid, 30) });
    } else {
      console.warn(
        `[GMAIL-PUSH] Skipped real-time sync for user ${uid} — no usable Google token (needs reconnect)`,
      );
    }
  }

  // Linked secondary inboxes. Gated so nothing routes while the feature is off.
  // provider: GOOGLE — only a Google row can be the target of a Gmail push; a
  // same-address IMAP row is another connection.
  const linkedRows = MULTI_INBOX_SYNC_ENABLED
    ? await prisma.linkedInboxAccount.findMany({
        where: { email, provider: "GOOGLE" },
        select: { id: true, userId: true },
        orderBy: { id: "asc" },
      })
    : [];
  for (const { id, userId } of linkedRows) {
    if (syncedUsers.has(userId)) continue;
    try {
      const client = await getAuthedInboxClient(userId, id);
      if (client) {
        syncedUsers.add(userId);
        targets.push({
          key: `linked:${id}`,
          userId,
          sync: () => syncEmails(userId, 30, undefined, { id, email, client }),
        });
        continue;
      }
      // Known linked inbox but its token is unusable (revoked/undecryptable):
      // getAuthedInboxClient already flags it needsReconnect, but the push sync
      // is skipped here — surface it so a stalled real-time inbox is observable.
      console.warn(
        `[GMAIL-PUSH] Skipped real-time sync for linked inbox ${id} — client unavailable (needs reconnect)`,
      );
      captureError(new Error("Linked inbox client unavailable on push"), {
        tags: { scope: "gmail-push.linked-inbox" },
        extra: { linkedInboxAccountId: id, userId },
      });
    } catch (error) {
      logDbFailure("[GMAIL-PUSH] linked inbox client lookup failed", error, {
        ids: { userId, linkedInboxAccountId: id },
      });
      failure ??= { error };
    }
  }

  return { targets, matched: user !== null || linkedRows.length > 0, failure };
}

export async function gmailPushRoutes(app: FastifyInstance) {
  // ── Public Pub/Sub push target ────────────────────────────────────────
  // No requireAuth here — Pub/Sub posts as Google, not as the user. The auth
  // boundary is a signature-verified Google OIDC token (or the GMAIL_PUSH_TOKEN
  // shared secret via Authorization header).
  app.post("/push", async (request, reply) => {
    if (!process.env.GMAIL_PUSH_TOKEN && !process.env.GMAIL_PUSH_OIDC_EMAIL) {
      return reply.code(503).send({ error: "Gmail push not configured" });
    }
    const result = await authorizePushRequest(request);
    if (!result.ok) {
      return reply.code(401).send({ error: "Unauthorized" });
    }

    // Not live (an update is under way): the live process polls the same mailbox,
    // so this one does not. Pub/Sub sends the push again, and it goes there.
    if (!mayStartBackgroundWork()) return reply.code(503).send({ error: "Not live" });

    const body = request.body as PubSubPushBody;
    const dataB64 = body?.message?.data;
    if (!dataB64) {
      // Ack empty pushes so Pub/Sub does not retry.
      return reply.code(204).send();
    }

    let payload: GmailPushPayload;
    try {
      const decoded = Buffer.from(dataB64, "base64").toString("utf-8");
      payload = JSON.parse(decoded);
    } catch {
      // Malformed payload — ack so Pub/Sub stops retrying, but log.
      console.warn("[GMAIL-PUSH] Dropping malformed Pub/Sub payload");
      return reply.code(204).send();
    }

    // payload is JSON.parse output (effectively untyped): a non-string
    // emailAddress (e.g. a number) would throw on .toLowerCase() and 500 the
    // public webhook. Guard the type, then ack-drain anything malformed.
    const rawEmail = payload.emailAddress;
    const email = typeof rawEmail === "string" ? rawEmail.toLowerCase() : "";
    if (!email) {
      return reply.code(204).send();
    }

    // Fire-and-forget the sync so we return fast and Pub/Sub does not time out.
    // The 1-minute polling fallback will catch up, so this is non-fatal — but a
    // consistently failing sync (DB down, quota, expired auth) must still reach
    // error tracking, not just dyno logs. console.warn keeps a signal when
    // Sentry is not configured; captureError preserves the stack + context.
    // On new mail, tell every open client to refetch (conversations-updated is
    // the app-wide refresh signal that NotificationBell bridges to a window
    // event) instead of making the user press "Sync". Shared helper so the
    // poll/IMAP fallbacks and the post-judge wake send the identical envelope,
    // with one per-user throttle across all of them.
    const runSyncAndNotify = (
      uid: string,
      syncKey: string,
      syncPromise: Promise<{ newCount: number }>,
    ) => {
      void track("gmail-push-sync", syncPromise)
        .then((result) => {
          if (result.newCount > 0) {
            notifyConversationsUpdated(uid);
          }
        })
        .catch((err) => {
          logDbFailure("[GMAIL-PUSH] sync failed", err, { ids: { userId: uid, syncKey } });
          captureDbFailure("[GMAIL-PUSH] sync failed", err, {
            tags: { scope: "gmail-push.sync" },
            extra: { userId: uid, syncKey },
          });
        });
    };

    // One address can be connected in more than one place: the login address of
    // one account and a linked inbox of another. Every matching mailbox with a
    // usable connection gets the push. Stopping at the first match starved the
    // others of real-time sync, always when that first account was disconnected.
    const { targets, matched, failure } = await resolvePushTargets(email);
    if (targets.length > 1) {
      console.log(
        `[GMAIL-PUSH] one address, ${targets.length} mailboxes: ${targets.map((t) => t.key).join(", ")}`,
      );
    }
    for (const { key, userId, sync } of targets) {
      runSyncAndNotify(
        userId,
        key,
        pushSyncs.run(key, () => stoppable(sync)),
      );
    }
    // A mailbox whose client lookup threw (database down) still answers 500, so
    // Pub/Sub redelivers, but only after the healthy mailboxes have started.
    if (failure) throw failure.error;
    if (matched) return reply.code(204).send();

    // Unknown address — ack to drain the subscription, but LOG: if a lookup
    // bug (normalization, unmigrated column) ever lands here for a real
    // account, every realtime push for that user is discarded forever and only
    // the polling fallback remains. This line is the only signal. No row
    // matched, so there is no id to name: the address goes out as a keyed tag
    // (repeats of one mailbox line up; addressLogTag(candidate) computed with
    // the server's JWT_SECRET tells whether a given address is the one).
    console.warn(`[GMAIL-PUSH] no user/linked inbox for address ${addressLogTag(email)}, draining`);
    return reply.code(204).send();
  });

  // ── Authenticated management endpoints ────────────────────────────────
  app.post("/watch/enable", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    const result = await registerGmailWatch(userId);
    if ("error" in result) {
      return reply.code(400).send(result);
    }
    return reply.send(result);
  });

  app.post("/watch/disable", { preHandler: requireAuth }, async (request, reply) => {
    const userId = getUserId(request);
    const result = await stopGmailWatch(userId);
    if (!result.ok) {
      return reply.code(400).send({ error: result.error || "Failed to stop watch" });
    }
    return reply.send({ ok: true });
  });
}

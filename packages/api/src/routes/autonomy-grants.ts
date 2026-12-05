/**
 * Per-contact consent routes (epic #1844, "per-contact consent"): the user
 * approves, per inbox and per address, that Klorn may answer that person
 * unattended, and revokes it. Session-authenticated only (requireAuth; API
 * keys never pass it), rate limited. These are the ONLY routes that write a
 * ContactAutonomyGrant (autonomy-grant-write-guard.test.ts).
 *
 * Registered at /api/autonomy.
 */

import type { FastifyInstance } from "fastify";
import { autoSendStatus } from "../agentcore/auto-send-status.js";
import {
  currentInboxAddress,
  grantContact,
  InboxAddressUnknownError,
  InvalidGrantAddressError,
  listActiveReplyGrants,
  NeverAnsweredAddressError,
  normalizeGrantAddress,
  PRIMARY_INBOX,
  revokeGrant,
} from "../agentcore/autonomy-grants.js";
import { listReplyInboxes } from "../agentcore/autonomy-inboxes.js";
import { loadSuggestions } from "../agentcore/autonomy-suggestions.js";
import { getUserId, requireAuth } from "../auth.js";
import { noteGrantCreated } from "../notify/autonomy-notices.js";

/** Approvals and revokes per user per minute: a person, not a script. */
const WRITE_RATE_LIMIT = { max: 30, timeWindow: "1 minute" } as const;

const GRANT_BODY = {
  type: "object",
  additionalProperties: false,
  required: ["address"],
  properties: {
    address: { type: "string", minLength: 3, maxLength: 320 },
    inbox: { type: "string", minLength: 1, maxLength: 64 },
    via: { type: "string", enum: ["SETTINGS", "SUGGESTION"] },
  },
} as const;

export async function autonomyGrantRoutes(app: FastifyInstance) {
  app.get("/contacts", { preHandler: requireAuth }, async (request) => {
    const userId = getUserId(request);
    const [grants, suggestions, inboxes, autoSend] = await Promise.all([
      listActiveReplyGrants(userId),
      loadSuggestions(userId),
      listReplyInboxes(userId),
      autoSendStatus(userId),
    ]);
    // What consentFor() will honour: the inbox can be used now, as the account
    // the approval was given on (the same connections mailboxFor() reads).
    const usable = new Map(
      inboxes
        .filter((i) => i.status === "ready")
        .flatMap((i) => i.connections.map((connection) => [connection, i.address] as const)),
    );
    // An approval on any connection to a mailbox is listed under that mailbox.
    // One on a connection that is gone keeps its own id, so it reads as gone.
    const listedAs = new Map(
      inboxes.flatMap((i) => i.connections.map((connection) => [connection, i.inbox] as const)),
    );
    return {
      grants: grants.map((g) => ({
        id: g.id,
        inbox: listedAs.get(g.inbox) ?? g.inbox,
        inboxAddress: g.inboxAddress,
        address: g.address,
        grantedAt: g.grantedAt.toISOString(),
        grantedVia: g.grantedVia,
        expiresAt: g.expiresAt ? g.expiresAt.toISOString() : null,
        inEffect: usable.get(g.inbox) === g.inboxAddress,
      })),
      suggestions,
      inboxes: inboxes.map(({ inbox, address, status }) => ({ inbox, address, status })),
      autoSend,
    };
  });

  app.post(
    "/contacts",
    {
      preHandler: requireAuth,
      schema: { body: GRANT_BODY },
      config: { rateLimit: WRITE_RATE_LIMIT },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const body = request.body as { address: string; inbox?: string; via?: string };
      const inbox = body.inbox ?? PRIMARY_INBOX;
      // Client-asserted: where the click was, never evidence for anything.
      const via = body.via === "SUGGESTION" ? "SUGGESTION" : "SETTINGS";
      try {
        const result = await grantContact({
          userId,
          grantedBy: userId,
          inbox,
          address: body.address,
          via,
        });
        if (result.created) {
          const address = normalizeGrantAddress(body.address) ?? body.address;
          const inboxAddress =
            (await currentInboxAddress(userId, inbox === PRIMARY_INBOX ? null : inbox)) ?? inbox;
          await noteGrantCreated(userId, { address, inboxAddress });
        }
        return reply.code(result.created ? 201 : 200).send({
          success: true,
          grantId: result.id,
          created: result.created,
        });
      } catch (err) {
        if (err instanceof InvalidGrantAddressError) {
          return reply.code(400).send({
            success: false,
            code: "INVALID_ADDRESS",
            error: "Enter one email address (not a domain).",
          });
        }
        if (err instanceof NeverAnsweredAddressError) {
          return reply.code(400).send({
            success: false,
            code: "NEVER_ANSWERED",
            error: "Klorn never replies automatically to your own addresses or automated ones.",
          });
        }
        if (err instanceof InboxAddressUnknownError) {
          return reply.code(400).send({
            success: false,
            code: "INBOX_UNAVAILABLE",
            error:
              "Klorn cannot reply from that inbox: it is not a connected Google inbox, or its address is unknown.",
          });
        }
        throw err;
      }
    },
  );

  app.delete(
    "/contacts/:id",
    { preHandler: requireAuth, config: { rateLimit: WRITE_RATE_LIMIT } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };
      const revoked = await revokeGrant({ userId, grantId: id });
      if (!revoked) {
        // The app reads this code, never a bare 404, as "already removed".
        return reply
          .code(404)
          .send({ success: false, code: "NOT_FOUND", error: "No such approval" });
      }
      return { success: true };
    },
  );
}

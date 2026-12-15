/**
 * GET /api/email/recipients?q=&limit= — the compose screen's recipient
 * autocomplete (COMPOSE_V2_ENABLED, mobile stage 2b). Dark while the flag is
 * off (darkRouteGate: Fastify's default 404, which is how the apps learn to hide
 * the Cc / Bcc fields), and cohort-gated per user.
 *
 * Read-only and the caller's own rows only. Suggestions come from three
 * sources, in rank order:
 *   1. people the user has written to (ContactEngagementScore, most-written first),
 *   2. the user's saved contacts (Contact),
 *   3. recent senders in the user's mail (EmailMessage, last 365 days).
 * Only plain addresses a send would accept are suggested: no-reply / system
 * senders are left out (checkSendRecipient would refuse them anyway).
 */

import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { COMPOSE_V2_FLAGS } from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { displayNameOf, extractEmailAddress } from "../mail/email-address.js";
import { checkSendRecipient } from "../mail/outbound-message.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

export const RECIPIENTS_DEFAULT_LIMIT = 6;
export const RECIPIENTS_MAX_LIMIT = 10;
const MAX_QUERY_CHARS = 100;
/** Rows read per source before merging; the merge keeps `limit`. */
const SOURCE_TAKE = 25;
const SENDER_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;

export interface RecipientSuggestion {
  name: string | null;
  address: string;
}

export type RecipientsQuery = { ok: true; q: string; limit: number } | { ok: false; error: string };

/** The query string, validated: q is trimmed, may be empty, at most 100 chars. */
export function parseRecipientsQuery(query: unknown): RecipientsQuery {
  const raw = (query ?? {}) as { q?: unknown; limit?: unknown };
  const q = raw.q === undefined ? "" : raw.q;
  if (typeof q !== "string") return { ok: false, error: "q must be a string." };
  const trimmed = q.trim();
  if (trimmed.length > MAX_QUERY_CHARS) return { ok: false, error: "q is too long." };
  let limit = RECIPIENTS_DEFAULT_LIMIT;
  if (raw.limit !== undefined) {
    const n = typeof raw.limit === "string" ? Number(raw.limit) : raw.limit;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > RECIPIENTS_MAX_LIMIT) {
      return { ok: false, error: `limit must be an integer from 1 to ${RECIPIENTS_MAX_LIMIT}.` };
    }
    limit = n;
  }
  return { ok: true, q: trimmed, limit };
}

/**
 * Merge the sources in rank order: first occurrence of an address wins its
 * place, a later source may only fill in a missing name. Unsendable addresses
 * (checkSendRecipient) and any the query does not match are dropped.
 */
export function mergeRecipients(
  sources: ReadonlyArray<ReadonlyArray<RecipientSuggestion>>,
  q: string,
  limit: number,
): RecipientSuggestion[] {
  const needle = q.toLowerCase();
  const byAddress = new Map<string, RecipientSuggestion>();
  for (const source of sources) {
    for (const row of source) {
      const address = row.address.trim().toLowerCase();
      if (!address || checkSendRecipient(address)) continue;
      const name = row.name?.trim() || null;
      if (needle && !address.includes(needle) && !name?.toLowerCase().includes(needle)) {
        continue;
      }
      const held = byAddress.get(address);
      if (held) {
        if (!held.name && name) held.name = name;
        continue;
      }
      byAddress.set(address, { name, address });
    }
  }
  return [...byAddress.values()].slice(0, limit);
}

export async function findRecipients(
  userId: string,
  q: string,
  limit: number,
  now: Date = new Date(),
): Promise<RecipientSuggestion[]> {
  const contains = q ? { contains: escapeLikePattern(q), mode: "insensitive" as const } : undefined;
  const [engaged, contacts, senders] = await Promise.all([
    prisma.contactEngagementScore.findMany({
      where: {
        userId,
        outboundCount: { gt: 0 },
        ...(contains ? { contactEmail: contains } : {}),
      },
      orderBy: [{ outboundCount: "desc" }, { lastEngagedAt: "desc" }],
      take: SOURCE_TAKE,
      select: { contactEmail: true },
    }),
    prisma.contact.findMany({
      where: {
        userId,
        email: { not: null },
        ...(contains ? { OR: [{ email: contains }, { name: contains }] } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: SOURCE_TAKE,
      select: { name: true, email: true },
    }),
    prisma.emailMessage.findMany({
      where: {
        userId,
        receivedAt: { gte: new Date(now.getTime() - SENDER_WINDOW_MS) },
        ...(contains ? { from: contains } : {}),
      },
      orderBy: { receivedAt: "desc" },
      take: SOURCE_TAKE * 2,
      select: { from: true },
    }),
  ]);
  return mergeRecipients(
    [
      engaged.map((r) => ({ name: null, address: r.contactEmail })),
      contacts.map((r) => ({ name: r.name, address: r.email ?? "" })),
      senders.map((r) => ({ name: displayNameOf(r.from), address: extractEmailAddress(r.from) })),
    ],
    q,
    limit,
  );
}

export function emailRecipientsRoutes(opts: {
  gate: () => boolean;
}): (app: FastifyInstance) => Promise<void> {
  return async function routes(app: FastifyInstance) {
    // Before any auth hook, so a probe cannot tell a dark route from a missing one.
    app.addHook("onRequest", darkRouteGate(opts.gate));

    app.get(
      "/recipients",
      {
        preHandler: [requireAuth, cohortGate(COMPOSE_V2_FLAGS)],
        config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        const parsed = parseRecipientsQuery(request.query);
        if (!parsed.ok) return reply.code(400).send({ error: parsed.error });
        const recipients = await findRecipients(getUserId(request), parsed.q, parsed.limit);
        return { recipients };
      },
    );
  };
}

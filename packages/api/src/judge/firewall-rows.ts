/**
 * Everything GET /api/inbox/firewall reads for its cards, kept in memory while
 * the database says that none of it changed (kept-answers.ts): the Mac asks for
 * this list every minute, all day, and most of the time nothing did. What depends
 * on the clock (Today's window, holds, deadlines) is worked out by the route, on
 * every request.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { keptAnswer, rowsVersion } from "../kept-answers.js";
import { readTrustRows, type TrustScoreRow } from "../learning/trust-score.js";
import {
  accountFactsSelect,
  attachmentLookupWhere,
  type LinkedAccountFact,
} from "../mail/firewall-account-facts.js";
import { senderLabelsFor, type UserLabelCategory } from "../mail/sender-labels.js";
import { senderEmail } from "../notify/notification-format.js";
import { withoutHiddenCalendarItems } from "../pim/attention-calendar-visibility.js";
import { captureDbFailure } from "../report-db-failure.js";
import { type DueInputsResult, dueInputsFor, isDueHorizonOpenTo } from "./v3/due-source.js";
import { FIREWALL_V3_SELECT } from "./v3/firewall-v3.js";

const MAX_ITEMS = 200;

// Tool args that carry a Gmail message id we can map back to a stored
// EmailMessage row. Other tools (create_event, send_email, etc.) carry
// the user-meaningful payload directly in toolArgs and don't need a join.
const EMAIL_ID_TOOLS = new Set([
  "read_email",
  "mark_read",
  "archive_email",
  "delete_email",
  "reply_to_email",
]);

const ITEM_SELECT = {
  id: true,
  source: true,
  sourceId: true,
  type: true,
  title: true,
  tier: true,
  tierReason: true,
  priority: true,
  surfacedAt: true,
  createdAt: true,
  inputHash: true,
  agentTierSetAt: true,
  isManualOverride: true,
  updatedAt: true,
} satisfies Prisma.AttentionItemSelect;

const MAIL_SELECT = {
  id: true,
  gmailId: true,
  subject: true,
  from: true,
  snippet: true,
  // One of the four hashed fields (attention-input-hash.ts).
  labels: true,
  receivedAt: true,
  category: true,
  needsReply: true,
  repliedAt: true,
  proactiveDraft: true,
  // The provider thread id: the preview's `threadId` (NT0), and what collapses
  // a conversation of several mails to one card.
  threadId: true,
  updatedAt: true,
  // The mailbox (also the `inbox=` scope) and the read flag.
  ...accountFactsSelect,
} satisfies Prisma.EmailMessageSelect;

type V3Columns = Prisma.AttentionItemGetPayload<{ select: typeof FIREWALL_V3_SELECT }>;
/** The v3 columns are read only for a user under policy v3. */
export type FirewallItemRow = Prisma.AttentionItemGetPayload<{ select: typeof ITEM_SELECT }> &
  Partial<V3Columns>;
export type FirewallMailRow = Prisma.EmailMessageGetPayload<{ select: typeof MAIL_SELECT }>;

export interface FirewallRows {
  /** OPEN items, newest first; tier null = not judged yet. */
  items: FirewallItemRow[];
  pendingActions: { id: string; toolName: string; toolArgs: unknown }[];
  /** The mail a pending action names, by provider id. */
  actionMails: FirewallMailRow[];
  /** The mail of the EMAIL items. */
  itemMails: FirewallMailRow[];
  /** null: could not be read, as for the other nullable parts. */
  linkedAccounts: Map<string, LinkedAccountFact> | null;
  withAttachment: Set<string> | null;
  trust: Map<string, TrustScoreRow>;
  /** Mails sent to an address. */
  replied: Map<string, number> | null;
  companyDomains: string[];
  primaryEmail: string | null;
  userLabels: Map<string, UserLabelCategory>;
  /** Deadline inputs of the EMAIL items; null while DUE_HORIZON is closed to the user. */
  due: DueInputsResult | null;
}

export function safeRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function extractEmailId(
  toolName: string,
  toolArgs: Record<string, unknown> | undefined,
): string | undefined {
  if (!toolArgs || !EMAIL_ID_TOOLS.has(toolName)) return undefined;
  const raw = toolArgs.email_id ?? toolArgs.emailId ?? toolArgs.gmail_id;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

/** Every row the list is made of, and when each was last written. */
const versionOf = (userId: string): Prisma.Sql => {
  const ofUser = (table: Prisma.Sql) => Prisma.sql`${table} t WHERE t."userId" = ${userId}`;
  const stamp = [Prisma.sql`t."id"`, Prisma.sql`t."updatedAt"`];
  return Prisma.sql`
    WITH i AS (
      SELECT "id", "source", "sourceId", "updatedAt" FROM "AttentionItem"
      WHERE "userId" = ${userId} AND "status" = 'OPEN'
      ORDER BY "surfacedAt" DESC LIMIT ${MAX_ITEMS}
    )
    SELECT concat_ws('|',
      (SELECT string_agg(concat_ws(' ', i."id", i."updatedAt", e."updatedAt", f."updatedAt", c."id", c."provider", c."sourceAccountId"), ',' ORDER BY i."id")
        FROM i
        LEFT JOIN "EmailMessage" e
          ON i."source" = 'EMAIL' AND e."id" = i."sourceId" AND e."userId" = ${userId}
        LEFT JOIN "AttentionFacts" f
          ON f."userId" = ${userId} AND f."source" = i."source" AND f."sourceId" = i."sourceId"
            AND i."source" = 'EMAIL'
        LEFT JOIN "CalendarEvent" c
          ON i."source" = 'CALENDAR_EVENT' AND c."id" = i."sourceId" AND c."userId" = ${userId}),
      (SELECT string_agg(concat_ws(' ', p."id", p."updatedAt", e."id", e."updatedAt"), ',' ORDER BY p."id")
        FROM i
        JOIN "PendingAction" p ON i."source" = 'PENDING_ACTION' AND p."id" = i."sourceId"
        LEFT JOIN "EmailMessage" e ON e."userId" = ${userId} AND e."gmailId" = btrim(
          COALESCE(p."toolArgs"->>'email_id', p."toolArgs"->>'emailId', p."toolArgs"->>'gmail_id'))),
      (SELECT string_agg(concat_ws(' ', "id", "provider", "email"), ',' ORDER BY "id")
        FROM "LinkedInboxAccount" WHERE "userId" = ${userId}),
      (${rowsVersion(
        Prisma.sql`i JOIN "EmailAttachment" t ON t."userId" = ${userId} AND t."emailId" = i."sourceId"`,
        stamp,
      )}),
      (${rowsVersion(ofUser(Prisma.sql`"ContactTrustScore"`), stamp)}),
      (${rowsVersion(ofUser(Prisma.sql`"ContactEngagementScore"`), stamp)}),
      (${rowsVersion(ofUser(Prisma.sql`"SenderLabel"`), stamp)}),
      (${rowsVersion(ofUser(Prisma.sql`"Commitment"`), stamp)}),
      (SELECT concat_ws(' ', "email", array_to_string("companyDomains", ','))
        FROM "User" WHERE "id" = ${userId}),
      (SELECT "timezone" FROM "AutomationConfig" WHERE "userId" = ${userId})
    )`;
};

/** The rows of `refs` in their order, those already known taken from `known`. */
async function unchangedOr<Row extends { id: string; updatedAt: Date }>(
  refs: readonly { id: string; updatedAt: Date }[],
  known: readonly Row[],
  read: (ids: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const byId = new Map(known.map((row) => [row.id, row]));
  const missing = refs.filter(
    ({ id, updatedAt }) => byId.get(id)?.updatedAt.getTime() !== updatedAt.getTime(),
  );
  for (const { id } of missing) byId.delete(id);
  const rows = missing.length ? await read(missing.map(({ id }) => id)) : [];
  for (const row of rows) byId.set(row.id, row);
  return refs.flatMap(({ id }) => byId.get(id) ?? []);
}

/**
 * The OPEN items only: resolved and dismissed don't belong in the live queue.
 * Windowed by RECENCY. Windowing by priority was the board-freeze bug: email
 * items are never auto-resolved, so once the OPEN pool passed 200 the query
 * returned the same high-priority set forever and every newer mail was
 * invisible in all lanes (production 2026-08-07, frozen at 07-21).
 */
async function readItems(
  userId: string,
  policyUser: boolean,
  known: readonly FirewallItemRow[] | undefined,
): Promise<FirewallItemRow[]> {
  const where = { userId, status: "OPEN" } as const;
  const orderBy = [{ surfacedAt: "desc" as const }];
  const select = { ...(policyUser ? FIREWALL_V3_SELECT : {}), ...ITEM_SELECT };
  if (!known) return prisma.attentionItem.findMany({ where, select, orderBy, take: MAX_ITEMS });
  const refs = await prisma.attentionItem.findMany({
    where,
    select: { id: true, updatedAt: true },
    orderBy,
    take: MAX_ITEMS,
  });
  return unchangedOr(refs, known, (ids) =>
    prisma.attentionItem.findMany({ where: { ...where, id: { in: ids } }, select }),
  );
}

async function readItemMails(
  userId: string,
  ids: string[],
  known: readonly FirewallMailRow[] | undefined,
): Promise<FirewallMailRow[]> {
  if (ids.length === 0) return [];
  const read = (wanted: string[]) =>
    prisma.emailMessage.findMany({
      where: { userId, id: { in: wanted } },
      select: MAIL_SELECT,
    });
  if (!known) return read(ids);
  const refs = await prisma.emailMessage.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, updatedAt: true },
  });
  return unchangedOr(refs, known, read);
}

async function load(
  userId: string,
  policyUser: boolean,
  previous: FirewallRows | undefined,
): Promise<{ answer: FirewallRows; whole: boolean }> {
  let whole = true;
  /** A chip's source that cannot be read shows no chip: never a 500, and not kept. */
  const orElse = async <T>(scope: string, fallback: T, read: () => Promise<T>) => {
    try {
      return await read();
    } catch (err) {
      whole = false;
      captureDbFailure("[FIREWALL] a part of the list not read", err, {
        tags: { scope: `firewall.${scope}` },
      });
      return fallback;
    }
  };

  // An event of a calendar that is switched off is not shown.
  const items = await withoutHiddenCalendarItems(
    userId,
    await readItems(userId, policyUser, previous?.items),
  );
  const actionIds = items.filter((r) => r.source === "PENDING_ACTION").map((r) => r.sourceId);
  // Gives us toolName / toolArgs to render in the card.
  const pendingActions = actionIds.length
    ? await prisma.pendingAction.findMany({
        where: { id: { in: actionIds } },
        select: { id: true, toolName: true, toolArgs: true },
      })
    : [];
  const gmailIds = new Set(
    pendingActions.flatMap((pa) => extractEmailId(pa.toolName, safeRecord(pa.toolArgs)) ?? []),
  );
  const mailIds = items.filter((r) => r.source === "EMAIL").map((r) => r.sourceId);
  const [actionMails, itemMails] = await Promise.all([
    gmailIds.size
      ? prisma.emailMessage.findMany({
          where: { userId, gmailId: { in: [...gmailIds] } },
          select: MAIL_SELECT,
        })
      : [],
    readItemMails(userId, mailIds, previous?.itemMails),
  ]);

  // Each lookup below is bounded by this page's ids and by userId (a stale or
  // foreign id resolves to nothing). No linked mail → no account lookup; no
  // mail → none at all.
  const mails = [...actionMails, ...itemMails];
  const linkedIds = [...new Set(mails.flatMap((e) => e.linkedInboxAccountId ?? []))];
  const pageMailIds = [...new Set(mails.map((e) => e.id))];
  const senders = [...new Set(mails.flatMap((e) => senderEmail(e.from) ?? []))];
  const dueIds = policyUser && isDueHorizonOpenTo(userId) ? itemMails.map((e) => e.id) : undefined;

  const [linkedAccounts, withAttachment, trust, replied, owner, userLabels, due] =
    await Promise.all([
      orElse("linkedAccounts", null, async () => {
        if (!linkedIds.length) return new Map<string, LinkedAccountFact>();
        const rows = await prisma.linkedInboxAccount.findMany({
          where: { userId, id: { in: linkedIds } },
          select: { id: true, provider: true, email: true },
        });
        return new Map(rows.map((a) => [a.id, { provider: a.provider, email: a.email }]));
      }),
      orElse("attachments", null, async () => {
        if (!pageMailIds.length) return new Set<string>();
        const groups = await prisma.emailAttachment.groupBy({
          by: ["emailId"],
          where: attachmentLookupWhere(userId, pageMailIds),
        });
        return new Set(groups.map((g) => g.emailId));
      }),
      orElse("trust", new Map<string, TrustScoreRow>(), () => readTrustRows(userId, senders)),
      // Reply history of the senders ("replied N times" / "first contact"). null
      // also nulls repliedCount: rowSignalFor treats a missing fact as no claim.
      orElse("rowSignals", null, async () => {
        if (!senders.length) return null;
        const rows = await prisma.contactEngagementScore.findMany({
          where: { userId, contactEmail: { in: senders } },
          select: { contactEmail: true, outboundCount: true },
        });
        return new Map(rows.map((r) => [r.contactEmail, r.outboundCount]));
      }),
      // Declared company domains: the 회사 chip is a recorded fact, never a
      // guess. The own address is the primary account's label on the badge.
      orElse("companyDomains", null, () =>
        prisma.user.findUnique({
          where: { id: userId },
          select: { companyDomains: true, email: true },
        }),
      ),
      // The user's own corrections ("this sender is a customer"): the top of
      // the evidence ladder.
      orElse("senderLabels", new Map<string, UserLabelCategory>(), () =>
        senderLabelsFor(userId, senders),
      ),
      dueIds ? dueInputsFor(userId, dueIds) : null,
    ]);
  // dueInputsFor reports its own failure and answers for no mail at all.
  if (due && dueIds?.length && due.byEmail.size === 0) whole = false;

  return {
    whole,
    answer: {
      items,
      pendingActions,
      actionMails,
      itemMails,
      linkedAccounts,
      withAttachment,
      trust,
      replied,
      companyDomains: owner?.companyDomains ?? [],
      primaryEmail: owner?.email ?? null,
      userLabels,
      due,
    },
  };
}

/**
 * The rows of every inbox of the user: the route narrows them to the one asked
 * for. Shared between readers: never change it in place.
 */
export const firewallRows = (userId: string, policyUser: boolean): Promise<FirewallRows> =>
  keptAnswer({
    userId,
    name: policyUser ? "firewall-v3" : "firewall",
    versions: [versionOf(userId)],
    load: (previous) => load(userId, policyUser, previous),
  });

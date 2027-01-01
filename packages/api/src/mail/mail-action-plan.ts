/**
 * Plans: a server-side dry run of a mail action over a selector
 * (docs/design/mail-cleanup-actions.md, PR2, design §3). The selector is resolved
 * here, over the caller's own mail only; the resolved ids are pinned (idsHash) in
 * a MailActionPlan that confirm runs exactly once, within 15 minutes. A selector
 * from chat (PR6) goes through the same rules, so a prompt-injected "everything"
 * is refused here, not trusted there.
 *
 * Rules: at least one narrowing filter (an account alone narrows nothing);
 * starred mail is excluded unless asked for; at most MAX_PLAN_IDS mails; a domain
 * filter is exact and never a public mailbox domain (gmail.com would be "everyone").
 * Every value is a bound parameter.
 */

import { createHash } from "node:crypto";
import type { LiveTier } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { inboxSql, lanesSql, resolveInboxScope } from "../judge/email-lanes.js";
import { standsForStrangers } from "../judge/v3/org-domain-fact.js";
import { senderEmail } from "../notify/notification-format.js";
import { MAIL_ACTIONS, type MailAction, type MailActionSource } from "./mail-action-ledger.js";
import { isPublicMailboxDomain } from "./public-mailbox-domains.js";

export const MAX_PLAN_IDS = 1000;
/** Unused plans a user may hold at once; making one more drops the oldest. */
export const MAX_OPEN_PLANS = 10;
export const PLAN_TTL_MS = 15 * 60_000;
const SAMPLE_SIZE = 5;
const TOP_SENDERS = 5;
const DAY_MS = 86_400_000;

export interface MailSelector {
  lanes?: LiveTier[];
  from?: string;
  /** A company domain: its own addresses and its subdomains' (see domainSql). */
  fromDomain?: string;
  olderThanDays?: number;
  receivedAfter?: string;
  receivedBefore?: string;
  listMail?: boolean;
  promotional?: boolean;
  /** "primary", "all", or one of the caller's linked inbox ids. Not a narrowing filter. */
  account?: string;
  includeStarred?: boolean;
  /**
   * Set only server-side, by the bulk unsubscribe (mail/sender-archive.ts), when one
   * plan pins the union of several senders' selections: the record of what was
   * selected. selectorSql never reads it, and no route accepts it (the plan
   * route's schema has no such property).
   */
  senders?: Array<{ from: string; account: string }>;
  /** Set only server-side: the plan of "Clear all advertising" (mail/clear-ads.ts). */
  ads?: true;
  /**
   * Set only server-side, by a chat plan (PR6, mail/chat-mail-propose.ts): what a
   * block plan writes when it is confirmed. selectorSql never reads it, and no
   * route accepts it.
   */
  block?: { scope: "SENDER" | "DOMAIN"; value: string; mode: string; applyToExisting: boolean };
  /** Same, for a chat unsubscribe plan: its senders (≤20, one-click) and the archive choice. */
  unsubscribe?: {
    alsoArchive: boolean;
    senders: Array<{ sender: string; linkedInboxAccountId: string | null }>;
  };
}

/**
 * What a plan does: a mail action, or (a chat plan only, PR6) a sender block or
 * an unsubscribe. Only a mail action runs through consumePlan / confirmPlan; the
 * other two only through mail/chat-mail-confirm.ts.
 */
export type PlanKind = MailAction | "block" | "unsubscribe";

export function isMailAction(kind: string): kind is MailAction {
  return (MAIL_ACTIONS as readonly string[]).includes(kind);
}

export type PlanRefusal =
  | "NOT_NARROWED"
  | "PUBLIC_DOMAIN"
  | "INVALID_SELECTOR"
  | "UNKNOWN_ACCOUNT"
  | "TOO_MANY";

export const PLAN_REFUSAL_MESSAGE: Record<PlanRefusal, string> = {
  NOT_NARROWED: "Narrow it down: add a lane, a sender, a date or a mail kind.",
  PUBLIC_DOMAIN: "A whole public mailbox domain cannot be selected. Pick the sender instead.",
  INVALID_SELECTOR: "The selection is not valid.",
  UNKNOWN_ACCOUNT: "That account is not connected.",
  TOO_MANY: `More than ${MAX_PLAN_IDS} mails match. Narrow it down.`,
};

function isNarrowed(selector: MailSelector): boolean {
  return Boolean(
    selector.lanes?.length ||
      selector.from ||
      selector.fromDomain ||
      selector.olderThanDays ||
      selector.receivedAfter ||
      selector.receivedBefore ||
      selector.listMail ||
      selector.promotional,
  );
}

const parseDate = (value: string | undefined): Date | null | undefined => {
  if (value === undefined) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Mail from a company's domain. Companies send from subdomains
 * (no-reply@rs.email.nextdoor.com), so those match too, on a label boundary:
 * notnextdoor.com does not. `exact` (a sender block, which itself matches by
 * equality) and a domain shared by strangers (co.kr, vercel.app) match only
 * themselves.
 */
function domainSql(domain: string, exact: boolean): Prisma.Sql {
  const sender = Prisma.sql`lower(split_part(e."fromAddress", '@', 2))`;
  if (exact || standsForStrangers(domain)) return Prisma.sql`AND ${sender} = ${domain}`;
  const suffix = `.${domain}`;
  return Prisma.sql`AND (${sender} = ${domain} OR right(${sender}, ${suffix.length}::int) = ${suffix})`;
}

/** The WHERE fragments of a selector, or why it is refused. */
function selectorSql(
  selector: MailSelector,
  action: MailAction,
  now: Date,
  exactDomain: boolean,
): { sql: Prisma.Sql[] } | { refused: PlanRefusal } {
  if (!isNarrowed(selector)) return { refused: "NOT_NARROWED" };
  const parts: Prisma.Sql[] = [];
  const from = selector.from?.trim().toLowerCase();
  if (selector.from !== undefined) {
    if (!from || !senderEmail(from)) return { refused: "INVALID_SELECTOR" };
    parts.push(Prisma.sql`AND lower(e."fromAddress") = ${from}`);
  }
  const domain = selector.fromDomain?.trim().toLowerCase().replace(/^@/, "");
  if (selector.fromDomain !== undefined) {
    if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return { refused: "INVALID_SELECTOR" };
    if (isPublicMailboxDomain(domain)) return { refused: "PUBLIC_DOMAIN" };
    parts.push(domainSql(domain, exactDomain));
  }
  if (selector.olderThanDays !== undefined) {
    parts.push(
      Prisma.sql`AND e."receivedAt" < ${new Date(now.getTime() - selector.olderThanDays * DAY_MS)}`,
    );
  }
  const after = parseDate(selector.receivedAfter);
  const before = parseDate(selector.receivedBefore);
  if (after === null || before === null) return { refused: "INVALID_SELECTOR" };
  if (after) parts.push(Prisma.sql`AND e."receivedAt" >= ${after}`);
  if (before) parts.push(Prisma.sql`AND e."receivedAt" < ${before}`);
  if (selector.listMail) {
    parts.push(
      Prisma.sql`AND (e."listUnsubscribeUrl" IS NOT NULL OR e."listUnsubscribeMailto" IS NOT NULL)`,
    );
  }
  if (selector.promotional) parts.push(Prisma.sql`AND 'CATEGORY_PROMOTIONS' = ANY(e."labels")`);
  if (!selector.includeStarred) parts.push(Prisma.sql`AND e."isStarred" = false`);
  // Not spam acts on spam-lane mail only; every other action never on it.
  parts.push(
    action === "not_spam"
      ? Prisma.sql`AND 'SPAM' = ANY(e."labels")`
      : Prisma.sql`AND NOT ('SPAM' = ANY(e."labels"))`,
  );
  return { sql: parts };
}

export type ResolvedSelection =
  | { ok: true; ids: string[]; truncated?: boolean }
  | { ok: false; refused: PlanRefusal; matched?: number };

/**
 * The caller's mail the selector names, newest first, at most MAX_PLAN_IDS.
 * More is refused (TOO_MANY), unless `truncate` asks for the newest
 * MAX_PLAN_IDS instead (a sender block's apply-to-existing: running it again
 * reaches the rest). `exactDomain` leaves subdomains out, for a domain block.
 */
export async function resolveSelector(
  userId: string,
  selector: MailSelector,
  action: MailAction,
  now = new Date(),
  options: { truncate?: boolean; exactDomain?: boolean } = {},
): Promise<ResolvedSelection> {
  const where = selectorSql(selector, action, now, options.exactDomain === true);
  if ("refused" in where) return { ok: false, refused: where.refused };
  const scope = await resolveInboxScope(userId, selector.account);
  if (scope.kind === "unknown") return { ok: false, refused: "UNKNOWN_ACCOUNT" };
  const lanes = lanesSql(selector.lanes ?? []);
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT e."id" AS id
    FROM "EmailMessage" e
    ${lanes.join}
    WHERE e."userId" = ${userId}
      ${lanes.predicate}
      ${inboxSql(scope)}
      ${Prisma.join(where.sql, " ")}
    ORDER BY e."receivedAt" DESC, e."id" DESC
    LIMIT ${MAX_PLAN_IDS + 1}`);
  if (rows.length > MAX_PLAN_IDS) {
    if (!options.truncate) return { ok: false, refused: "TOO_MANY", matched: rows.length };
    return { ok: true, ids: rows.slice(0, MAX_PLAN_IDS).map((row) => row.id), truncated: true };
  }
  return { ok: true, ids: rows.map((row) => row.id) };
}

/**
 * The hash a plan pins: the action and its sorted ids. A chat block or
 * unsubscribe plan passes a key that also names what it writes.
 */
export function planIdsHash(key: string, ids: readonly string[]): string {
  return createHash("sha256")
    .update(`${key}\n${[...ids].sort().join("\n")}`)
    .digest("hex");
}

export interface PlanSummary {
  planId: string;
  action: PlanKind;
  count: number;
  idsHash: string;
  expiresAt: string;
  topSenders: Array<{ address: string; count: number }>;
  sample: Array<{ id: string; from: string; subject: string; receivedAt: string }>;
}

async function summarize(userId: string, ids: readonly string[]) {
  if (ids.length === 0) return { topSenders: [], sample: [] };
  const [senders, sample] = await Promise.all([
    prisma.emailMessage.groupBy({
      by: ["fromAddress"],
      where: { userId, id: { in: [...ids] } },
      _count: { _all: true },
      orderBy: { _count: { fromAddress: "desc" } },
      take: TOP_SENDERS,
    }),
    prisma.emailMessage.findMany({
      where: { userId, id: { in: [...ids] } },
      select: { id: true, from: true, subject: true, receivedAt: true },
      orderBy: { receivedAt: "desc" },
      take: SAMPLE_SIZE,
    }),
  ]);
  return {
    topSenders: senders.flatMap((row) =>
      row.fromAddress ? [{ address: row.fromAddress, count: row._count._all }] : [],
    ),
    sample: sample.map((row) => ({ ...row, receivedAt: row.receivedAt.toISOString() })),
  };
}

/**
 * Bound what a user's dry runs can store: expired unused plans go, and beyond
 * MAX_OPEN_PLANS - 1 unused ones the oldest go, before a new one is written.
 */
async function dropStalePlans(userId: string, now: Date): Promise<void> {
  await prisma.mailActionPlan.deleteMany({
    where: { userId, consumedAt: null, expiresAt: { lt: now } },
  });
  const beyond = await prisma.mailActionPlan.findMany({
    where: { userId, consumedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true },
    skip: MAX_OPEN_PLANS - 1,
  });
  if (beyond.length > 0) {
    await prisma.mailActionPlan.deleteMany({
      where: { userId, id: { in: beyond.map((plan) => plan.id) } },
    });
  }
}

export async function createPlan(input: {
  userId: string;
  action: PlanKind;
  source: MailActionSource;
  selector: MailSelector;
  ids: string[];
  /** What the hash pins besides the ids; the action when absent. */
  hashKey?: string;
  conversationId?: string | null;
  now?: Date;
}): Promise<PlanSummary> {
  const now = input.now ?? new Date();
  await dropStalePlans(input.userId, now);
  const idsHash = planIdsHash(input.hashKey ?? input.action, input.ids);
  const expiresAt = new Date(now.getTime() + PLAN_TTL_MS);
  const plan = await prisma.mailActionPlan.create({
    data: {
      userId: input.userId,
      action: input.action,
      selector: input.selector as Prisma.InputJsonValue,
      emailIds: input.ids,
      idsHash,
      count: input.ids.length,
      source: input.source,
      conversationId: input.conversationId ?? null,
      expiresAt,
    },
    select: { id: true },
  });
  const summary = await summarize(input.userId, input.ids);
  return {
    planId: plan.id,
    action: input.action,
    count: input.ids.length,
    idsHash,
    expiresAt: expiresAt.toISOString(),
    ...summary,
  };
}

export type PlanClaim =
  | {
      ok: true;
      action: MailAction;
      ids: string[];
      source: MailActionSource;
      includeStarred: boolean;
      consumedAt: Date;
    }
  | {
      ok: false;
      code: "NOT_FOUND" | "PLAN_USED" | "PLAN_CANCELLED" | "PLAN_EXPIRED" | "PLAN_MISMATCH";
    };

const SOURCES: readonly string[] = ["UI", "CHAT", "TELEGRAM", "MAC"];

const sourceOf = (raw: string): MailActionSource =>
  (SOURCES.includes(raw) ? raw : "UI") as MailActionSource;

export type PlanTake =
  | {
      ok: true;
      kind: string;
      ids: string[];
      source: MailActionSource;
      selector: MailSelector;
      consumedAt: Date;
    }
  | { ok: false; code: Extract<PlanClaim, { ok: false }>["code"] };

/**
 * Take a plan for execution, once, if `accept` takes it (by its kind and source):
 * atomically marks it consumed. A plan of another user, or one `accept` refuses,
 * is NOT_FOUND, exactly like a missing one, and is left unconsumed.
 */
export async function takePlan(
  userId: string,
  planId: string,
  idsHash: string,
  accept: (plan: { kind: string; source: MailActionSource }) => boolean,
  now = new Date(),
): Promise<PlanTake> {
  const plan = await prisma.mailActionPlan.findFirst({
    where: { id: planId, userId },
    select: {
      action: true,
      emailIds: true,
      idsHash: true,
      expiresAt: true,
      consumedAt: true,
      cancelledAt: true,
      source: true,
      selector: true,
    },
  });
  if (!plan || !accept({ kind: plan.action, source: sourceOf(plan.source) })) {
    return { ok: false, code: "NOT_FOUND" };
  }
  if (plan.cancelledAt) return { ok: false, code: "PLAN_CANCELLED" };
  if (plan.consumedAt) return { ok: false, code: "PLAN_USED" };
  if (plan.expiresAt <= now) return { ok: false, code: "PLAN_EXPIRED" };
  if (plan.idsHash !== idsHash) return { ok: false, code: "PLAN_MISMATCH" };
  const taken = await prisma.mailActionPlan.updateMany({
    where: { id: planId, userId, consumedAt: null, cancelledAt: null, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (taken.count !== 1) return { ok: false, code: "PLAN_USED" };
  return {
    ok: true,
    kind: plan.action,
    ids: plan.emailIds,
    source: sourceOf(plan.source),
    selector: (plan.selector ?? {}) as MailSelector,
    consumedAt: now,
  };
}

/**
 * Take a mail-action plan for execution, once. A plan of another user, one whose
 * action `canRun` refuses now (its flag is off, or the caller does not run plans
 * of that source), or a chat block / unsubscribe plan is NOT_FOUND, exactly like
 * a missing one, and is left unconsumed.
 */
export async function consumePlan(
  userId: string,
  planId: string,
  idsHash: string,
  canRun: (action: MailAction, source: MailActionSource) => boolean,
  now = new Date(),
): Promise<PlanClaim> {
  const taken = await takePlan(
    userId,
    planId,
    idsHash,
    (plan) => isMailAction(plan.kind) && canRun(plan.kind, plan.source),
    now,
  );
  if (!taken.ok) return taken;
  return {
    ok: true,
    action: taken.kind as MailAction,
    ids: taken.ids,
    source: taken.source,
    includeStarred: taken.selector.includeStarred === true,
    consumedAt: taken.consumedAt,
  };
}

/** Give a consumed plan back (its run failed before anything was written), so it can be confirmed again. */
export async function releasePlan(userId: string, planId: string, consumedAt: Date): Promise<void> {
  await prisma.mailActionPlan.updateMany({
    where: { id: planId, userId, consumedAt },
    data: { consumedAt: null },
  });
}

export async function linkPlanBatch(
  userId: string,
  planId: string,
  batchId: string,
): Promise<void> {
  await prisma.mailActionPlan.updateMany({ where: { id: planId, userId }, data: { batchId } });
}

/** Cancel an unused plan. NOT_FOUND for a missing or foreign one; PLAN_USED once it ran. */
export async function cancelPlan(
  userId: string,
  planId: string,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: "NOT_FOUND" | "PLAN_USED" }> {
  const plan = await prisma.mailActionPlan.findFirst({
    where: { id: planId, userId },
    select: { consumedAt: true },
  });
  if (!plan) return { ok: false, code: "NOT_FOUND" };
  if (plan.consumedAt) return { ok: false, code: "PLAN_USED" };
  await prisma.mailActionPlan.updateMany({
    where: { id: planId, userId, consumedAt: null },
    data: { cancelledAt: now },
  });
  return { ok: true };
}

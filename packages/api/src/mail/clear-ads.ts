/**
 * "Clear all advertising" (docs/design/pricing-tiers.md): one press archives every
 * advertising mail Klorn holds, whatever its age, and unsubscribes from the senders
 * when the user asks for that too. Nothing here is a new engine: the pure promotion
 * rule of auto-tidy (auto-tidy-rule.ts) says what advertising is, a plan
 * (mail-action-plan.ts) pins the mails the user was shown, the archive is an
 * ordinary undoable batch in "recently cleaned", and the unsubscribe is the one of
 * the Subscriptions page (one-click only, its caps, its ledger).
 *
 * It asks less of a mail than auto-tidy does, because the user sees the senders and
 * presses the button, and it archives instead of deleting:
 *   - a mail the user has read goes too;
 *   - a mail without model facts goes when Gmail files it under promotions or it
 *     carries the legal ad label.
 * Everything else of the rule stands: nothing from a person or from a sender the
 * user ever wrote to, no order, bill, code, notice or newsletter. On top of it, a
 * coupon still kept and a bill still shown on Home keep their mail.
 */

import type { AdsFound, AdsPlan, ClearAdsResult } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { bulkSenderUnsubscribeOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { type InboxScope, inboxSql, lanesSql, resolveInboxScope } from "../judge/email-lanes.js";
import { contextReader } from "./auto-tidy-context.js";
import { decidePromotionTidy, hasAdMarker } from "./auto-tidy-rule.js";
import { displayNameOf, extractEmailAddress } from "./email-address.js";
import { INLINE_LIMIT } from "./mail-action-apply.js";
import {
  createPlan,
  MAX_PLAN_IDS,
  type MailSelector,
  releasePlan,
  takePlan,
} from "./mail-action-plan.js";
import { confirmPlan } from "./mail-action-plan-run.js";
import { hasBackgroundRun } from "./mail-actions.js";
import {
  type BulkSender,
  bulkUnsubscribeSenders,
  MAX_BULK_SENDERS,
} from "./sender-unsubscribe-bulk.js";
import { isVerificationSubject } from "./verification-code.js";

const CONTEXT_CHUNK = 200;

const AD_SELECT = {
  id: true,
  from: true,
  fromAddress: true,
  subject: true,
  labels: true,
  isStarred: true,
  repliedAt: true,
  threadId: true,
  linkedInboxAccountId: true,
  hasListHeader: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
  listUnsubscribeOneClick: true,
} satisfies Prisma.EmailMessageSelect;

type AdMail = Prisma.EmailMessageGetPayload<{ select: typeof AD_SELECT }>;

const addressOf = (mail: { from: string; fromAddress: string | null }) =>
  mail.fromAddress?.trim().toLowerCase() || extractEmailAddress(mail.from);

/**
 * The newest mail in the SILENT lane that was sent to many, at most `MAX_PLAN_IDS`,
 * and whether there is more behind it.
 */
async function candidatesFor(
  userId: string,
  scope: InboxScope,
): Promise<{ mails: AdMail[]; more: boolean }> {
  const lane = lanesSql(["SILENT"]);
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT e."id" AS id
    FROM "EmailMessage" e
    ${lane.join}
    WHERE e."userId" = ${userId}
      ${lane.predicate}
      ${inboxSql(scope)}
      AND e."isStarred" = false
      AND e."repliedAt" IS NULL
      AND NOT (e."labels" && ARRAY['SPAM', 'TRASH']::text[])
      AND (
        'CATEGORY_PROMOTIONS' = ANY(e."labels")
        OR e."hasListHeader" = true
        OR e."listUnsubscribeUrl" IS NOT NULL
        OR e."listUnsubscribeMailto" IS NOT NULL
        OR strpos(e."subject", '(광고)') > 0
        OR strpos(e."subject", '[광고]') > 0
      )
    ORDER BY e."receivedAt" DESC, e."id" DESC
    LIMIT ${MAX_PLAN_IDS + 1}`);
  const ids = rows.slice(0, MAX_PLAN_IDS).map((row) => row.id);
  return { mails: await readMails(userId, ids), more: rows.length > MAX_PLAN_IDS };
}

async function readMails(userId: string, ids: string[]): Promise<AdMail[]> {
  if (ids.length === 0) return [];
  return prisma.emailMessage.findMany({
    where: { userId, id: { in: ids } },
    select: AD_SELECT,
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
  });
}

/** Mails whose coupon is still kept or whose bill is still shown. */
async function keptMails(userId: string, ids: string[], now: Date): Promise<Set<string>> {
  // A day of slack: the last day is in the user's own calendar.
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const [coupons, bills] = await Promise.all([
    prisma.keptCoupon.findMany({
      where: {
        userId,
        emailId: { in: ids },
        closedAt: null,
        OR: [{ lastDay: null }, { lastDay: { gte: yesterday } }],
      },
      select: { emailId: true },
    }),
    prisma.keptBill.findMany({
      where: { userId, emailId: { in: ids }, closedAt: null },
      select: { emailId: true },
    }),
  ]);
  return new Set([...coupons, ...bills].map((row) => row.emailId));
}

/** Senders of these mails that the user answered at least once, in any mail Klorn holds. */
async function answeredSenders(userId: string, mails: readonly AdMail[]): Promise<Set<string>> {
  const addresses = [...new Set(mails.map(addressOf))].filter(Boolean);
  if (addresses.length === 0) return new Set();
  const rows = await prisma.emailMessage.findMany({
    where: { userId, fromAddress: { in: addresses }, repliedAt: { not: null } },
    select: { fromAddress: true },
    distinct: ["fromAddress"],
  });
  return new Set(rows.flatMap((row) => row.fromAddress ?? []));
}

/** The advertising among these mails, by the rule above. */
async function adsAmong(userId: string, mails: readonly AdMail[], now: Date): Promise<AdMail[]> {
  const ads: AdMail[] = [];
  for (let start = 0; start < mails.length; start += CONTEXT_CHUNK) {
    const chunk = mails.slice(start, start + CONTEXT_CHUNK);
    const [contextOf, kept, answered] = await Promise.all([
      contextReader(userId, chunk, now),
      keptMails(
        userId,
        chunk.map((mail) => mail.id),
        now,
      ),
      answeredSenders(userId, chunk),
    ]);
    for (const mail of chunk) {
      const address = addressOf(mail);
      if (!address || kept.has(mail.id) || answered.has(address)) continue;
      if (isVerificationSubject(mail.subject)) continue;
      const decision = decidePromotionTidy(
        {
          ...mail,
          isRead: false,
          autoReadAt: null,
          hasListHeader:
            mail.hasListHeader === true ||
            mail.listUnsubscribeUrl !== null ||
            mail.listUnsubscribeMailto !== null,
        },
        contextOf(mail),
      );
      const certainWithoutFacts =
        mail.labels.includes("CATEGORY_PROMOTIONS") || hasAdMarker(mail.subject);
      if (
        decision.outcome === "match" ||
        (decision.outcome === "keep" && decision.reason === "no_facts" && certainWithoutFacts)
      ) {
        ads.push(mail);
      }
    }
  }
  return ads;
}

/** Senders one POST each can unsubscribe, newest mail first, at most one request's worth. */
function oneClickSenders(mails: readonly AdMail[]): BulkSender[] {
  const seen = new Map<string, BulkSender>();
  for (const mail of mails) {
    if (!mail.listUnsubscribeOneClick || !mail.listUnsubscribeUrl) continue;
    const sender = addressOf(mail);
    const { linkedInboxAccountId } = mail;
    seen.set(`${linkedInboxAccountId ?? ""} ${sender}`, { sender, linkedInboxAccountId });
  }
  return [...seen.values()].slice(0, MAX_BULK_SENDERS);
}

function sendersOf(mails: readonly AdMail[], canUnsubscribe: boolean): AdsPlan["senders"] {
  const oneClick = new Set(canUnsubscribe ? oneClickSenders(mails).map((one) => one.sender) : []);
  const senders = new Map<string, AdsPlan["senders"][number]>();
  for (const mail of mails) {
    const address = addressOf(mail);
    const known = senders.get(address);
    if (known) known.count += 1;
    else {
      senders.set(address, {
        address,
        name: displayNameOf(mail.from)?.slice(0, 200) ?? null,
        count: 1,
        unsubscribable: oneClick.has(address),
      });
    }
  }
  return [...senders.values()].sort((a, b) => b.count - a.count);
}

async function findAds(
  userId: string,
  account: string | undefined,
  now: Date,
): Promise<{ ads: AdMail[]; more: boolean } | null> {
  const scope = await resolveInboxScope(userId, account);
  if (scope.kind === "unknown") return null;
  const { mails, more } = await candidatesFor(userId, scope);
  return { ads: await adsAmong(userId, mails, now), more };
}

/** How much advertising there is, for the button. Null when the account is not the caller's. */
export async function countAds(
  userId: string,
  account?: string,
  now = new Date(),
): Promise<AdsFound | null> {
  const found = await findAds(userId, account, now);
  if (!found) return null;
  return {
    count: found.ads.length,
    senders: new Set(found.ads.map(addressOf)).size,
    more: found.more,
  };
}

/** A plan over everything found, with every sender, for the user to look at. */
export async function planAds(
  userId: string,
  account?: string,
  now = new Date(),
): Promise<AdsPlan | null> {
  const found = await findAds(userId, account, now);
  if (!found) return null;
  const selector: MailSelector = { ads: true, ...(account ? { account } : {}) };
  const plan = await createPlan({
    userId,
    action: "archive",
    source: "UI",
    selector,
    ids: found.ads.map((mail) => mail.id),
    now,
  });
  return {
    planId: plan.planId,
    idsHash: plan.idsHash,
    count: plan.count,
    more: found.more,
    senders: sendersOf(found.ads, bulkSenderUnsubscribeOpenTo(userId)),
  };
}

export interface ClearAdsChoice {
  /** Sender addresses the user took out. */
  leaveOut: readonly string[];
  unsubscribe: boolean;
}

export type ClearAdsRun =
  | { ok: true; result: ClearAdsResult }
  | {
      ok: false;
      code:
        | "NOT_FOUND"
        | "PLAN_USED"
        | "PLAN_CANCELLED"
        | "PLAN_EXPIRED"
        | "PLAN_MISMATCH"
        | "BATCH_RUNNING";
    };

/** What the user's choice leaves of an advertising plan. Null for any other plan. */
export async function adsToClear(
  userId: string,
  planId: string,
  { leaveOut, unsubscribe }: ClearAdsChoice,
  now = new Date(),
): Promise<{ ids: string[]; unsubscribe: BulkSender[] } | null> {
  const plan = await prisma.mailActionPlan.findFirst({
    where: { id: planId, userId, action: "archive" },
    select: { emailIds: true, selector: true },
  });
  if (!plan || (plan.selector as MailSelector | null)?.ads !== true) return null;
  const rows = await readMails(userId, plan.emailIds);
  const out = new Set(leaveOut.map((address) => address.trim().toLowerCase()));
  // Asked again: since the user looked, a mail may have been starred, answered or moved.
  const mails = await adsAmong(
    userId,
    rows.filter((mail) => !out.has(addressOf(mail))),
    now,
  );
  const wantsUnsubscribe = unsubscribe && bulkSenderUnsubscribeOpenTo(userId);
  return {
    ids: mails.map((mail) => mail.id),
    unsubscribe: wantsUnsubscribe ? oneClickSenders(mails) : [],
  };
}

/**
 * Clear what adsToClear gave. The plan the user saw is taken first, once, so a
 * second press never unsubscribes twice; the unsubscribe runs before the archive,
 * which takes the mails that name its targets.
 */
export async function clearAds(
  userId: string,
  plan: { planId: string; idsHash: string },
  chosen: { ids: string[]; unsubscribe: BulkSender[] },
): Promise<ClearAdsRun> {
  if (chosen.ids.length > INLINE_LIMIT && (await hasBackgroundRun(userId))) {
    return { ok: false, code: "BATCH_RUNNING" };
  }
  const taken = await takePlan(userId, plan.planId, plan.idsHash, ({ kind }) => kind === "archive");
  if (!taken.ok) return taken;
  if (chosen.ids.length === 0) {
    const nothing = { batchId: null, status: "DONE" as const, requested: 0, succeeded: 0 };
    return { ok: true, result: { ...nothing, failed: [], unsubscribed: 0, unsubscribeFailed: 0 } };
  }
  let done = { unsubscribed: 0, unsubscribeFailed: 0 };
  if (chosen.unsubscribe.length > 0) {
    const { items } = await bulkUnsubscribeSenders(userId, chosen.unsubscribe, {
      alsoArchive: false,
    });
    const unsubscribed = items.filter((item) => item.status === "done").length;
    done = { unsubscribed, unsubscribeFailed: items.length - unsubscribed };
  }
  const archive = await createPlan({
    userId,
    action: "archive",
    source: "UI",
    selector: taken.selector,
    ids: chosen.ids,
  });
  const run = await confirmPlan(userId, archive.planId, archive.idsHash, () => true);
  if (!run.ok) {
    await releasePlan(userId, plan.planId, taken.consumedAt);
    return run;
  }
  return { ok: true, result: { ...run.result, ...done } };
}

/**
 * GET /api/today/needs-you?inbox= — Today's "Needs you" list and the app's one
 * number badge (docs/design/redesign-2026-12/shell-ia.md §4.2, §8.2). Dark
 * until SHELL_V3 (on top of UNIFIED_HOME); `cohort` opens it only to
 * ROLLOUT_COHORT_USER_IDS, with the default 404 for everyone else.
 *
 * Before this route the same question had five answers (shell-ia.md §2.2):
 * Today's header strip and lane blocks, Today's customer replies, the
 * Approvals page, the notification bell and the sidebar badges each counted
 * on their own. This route reads the SAME sources those surfaces read — it
 * reuses their queries, it does not restate them:
 *
 * - reply deadlines: mail/today-customer-replies.ts `todayCustomerReplies`
 *   (Today's customer replies block, `GET /api/inbox/customer-replies`);
 * - PUSH / MEETING mail: judge/email-lanes.ts `newestEmailIdsInLane` with Today's
 *   PUSH window (judge/today-push-window.ts) and the cross-device handled rule
 *   (`hideHandled`), as Today's lane blocks page `GET /api/email`;
 * - approvals: PendingAction PENDING, as `GET /api/chat/pending-actions`
 *   (Approvals, the bell, the sidebar badge) lists them;
 * - accounts: mail/account-health.ts `listAccountHealth`
 *   (`GET /api/email/accounts/health`).
 *
 * QUEUE is not listed: it is the default lane and would turn the badge into
 * the 99+ the redesign removes. The one exception is HOME_QUEUE_MINE_ENABLED on
 * the People home: at most five QUEUE mails that wait for the user's own answer
 * or decision (judge/queue-mine.ts). A row leaves the list only once handled:
 * answered, Done / Later, decided, or reconnected. Each source fails on its
 * own: a failed one is named in `incomplete` and the rest still answer.
 *
 * Multi-inbox: every item carries its account id (null = primary) and label
 * (the user's own account name when set, else the address),
 * and `?inbox=` narrows the whole list to one account. An id that is not one
 * of the caller's own accounts is a 404, never someone else's data.
 */

import type {
  AccountHealthEntry,
  NeedsYouAction,
  NeedsYouItem,
  NeedsYouKind,
  NeedsYouResponse,
} from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { resolveActionTarget } from "../agentcore/action-target.js";
import { isRetiredAgentMailTool } from "../agentcore/retired-agent-mail-tools.js";
import { isUndoProposal } from "../agentcore/undo-proposal.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import {
  fourStatesOpenTo,
  homeQueueMineOpenTo,
  peopleHomeOpenTo,
  SHELL_V3_FLAGS,
  shellV3Live,
} from "../config.js";
import { prisma } from "../db.js";
import {
  type InboxScope,
  listLaneInfoByEmail,
  newestEmailIdsInLane,
  resolveInboxScope,
} from "../judge/email-lanes.js";
import { QUEUE_MINE_LIMIT, queueMineMails, queueMineWhy } from "../judge/queue-mine.js";
import { resolveTierReason } from "../judge/tier-reason-strings.js";
import { endedMailIds } from "../judge/today-ended-mail.js";
import { todayPushCutoff } from "../judge/today-push-window.js";
import { offeredTimesByEmail } from "../judge/v3/offered-times.js";
import { listAccountHealth } from "../mail/account-health.js";
import { extractEmailAddress, splitAddressList } from "../mail/email-address.js";
import { customerThreadKey, todayCustomerReplies } from "../mail/today-customer-replies.js";
import { readUserAccounts, type SharedUserAccounts } from "../mail/user-accounts.js";
import { type HomeMatter, homeMatters } from "../mail-state/home.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { mailsWithPendingReminder } from "../pim/mail-reminder.js";
import { captureDbFailure } from "../report-db-failure.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

/** Lane mail read per lane before filtering; far above a day's PUSH / MEETING mail. */
export const NEEDS_YOU_LANE_SCAN = 200;
/** Pending actions read, as `GET /api/chat/pending-actions` reads them. */
export const NEEDS_YOU_APPROVAL_SCAN = 100;

// Polled by every badge (nav, bell, Dock, tray, tab title): well above one
// client's poll, well below a scripted loop. Same shape as lane-counts.
const NEEDS_YOU_RATE_LIMIT = { max: 120, timeWindow: "1 minute" } as const;

const needsYouQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    // "all" / absent, "primary", or one of the caller's LinkedInboxAccount ids.
    inbox: { type: "string", maxLength: 500 },
    // The client's UI language for lane reasons (request-language.ts).
    lang: LANG_QUERY_PROPERTY,
    // "1" from a client that can open a "queueMail" row. The Mac app and a tab
    // loaded before it do not know the kind, so they are never sent one.
    own: { type: "string", enum: ["1"] },
  },
} as const;

/** The rank of each group, lowest first (shell-ia.md §4.2). */
type RankGroup =
  | "datedDeadline"
  | "pushMail"
  | "meeting"
  | "approval"
  | "undatedDeadline"
  | "queueMail"
  | "account";
const RANK: Record<RankGroup, number> = {
  datedDeadline: 1,
  pushMail: 2,
  meeting: 3,
  approval: 4,
  undatedDeadline: 5,
  queueMail: 6,
  account: 7,
};

/** An item before ranking: the group it ranks in and its thread (mail only). */
export interface RankedCandidate {
  item: NeedsYouItem;
  group: RankGroup;
  /** today-customer-replies.ts `customerThreadKey`, so one mail or thread shows once. */
  threadKey: string | null;
}

function timeOf(item: NeedsYouItem): number {
  const at = item.at ? Date.parse(item.at) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
}

/**
 * Rank and dedupe. Pure. Groups in RANK order; inside a group a deadline sorts
 * soonest first, anything else newest first, then by id so the order is
 * stable. One row per mail thread: a thread that is both a reply deadline and
 * PUSH mail shows once, as its best-ranked row.
 */
export function rankNeedsYou(candidates: readonly RankedCandidate[]): NeedsYouItem[] {
  const sorted = [...candidates].sort((a, b) => {
    const byGroup = RANK[a.group] - RANK[b.group];
    if (byGroup) return byGroup;
    const byTime =
      a.group === "datedDeadline"
        ? timeOf(a.item) - timeOf(b.item)
        : timeOf(b.item) - timeOf(a.item);
    return byTime || a.item.id.localeCompare(b.item.id);
  });
  const threads = new Set<string>();
  const ids = new Set<string>();
  const items: NeedsYouItem[] = [];
  for (const { item, threadKey } of sorted) {
    if (ids.has(item.id)) continue;
    if (threadKey !== null && threads.has(threadKey)) continue;
    ids.add(item.id);
    if (threadKey !== null) threads.add(threadKey);
    items.push(item);
  }
  return items;
}

/** Whether a mail account id (null = primary) is inside the requested scope. */
function inScope(scope: InboxScope, accountId: string | null): boolean {
  if (scope.kind === "all") return true;
  if (scope.kind === "primary") return accountId === null;
  if (scope.kind === "linked") return accountId === scope.id;
  return false;
}

type Labels = ReadonlyMap<string | null, string>;
/** The mail sources run beside the account read; their rows get a label at the end. */
const NO_LABELS: Labels = new Map();

function makeItem(
  kind: NeedsYouKind,
  sourceId: string,
  fields: Omit<NeedsYouItem, "id" | "kind" | "sourceId" | "inboxLabel" | "overdue"> & {
    overdue?: boolean;
  },
  labels: Labels = NO_LABELS,
): NeedsYouItem {
  return {
    id: `${kind}:${sourceId}`,
    kind,
    sourceId,
    ...fields,
    inboxLabel: labels.get(fields.inboxAccountId) ?? null,
    overdue: fields.overdue ?? false,
  };
}

const SYNC_FAILURE_WHY: Record<NonNullable<AccountHealthEntry["errorCode"]>, string> = {
  auth: "Sign-in to this account failed. Check its password or app password.",
  unreachable: "Klorn can't reach this mail server. It keeps trying.",
  throttled: "The provider is limiting Klorn's requests. It keeps trying.",
  error: "Syncing this account failed. Klorn keeps trying.",
};

/** Accounts that need the user: credentials refused, or the last sync failed. Pure. */
export function accountCandidates(
  accounts: readonly AccountHealthEntry[],
  scope: InboxScope,
  labels: Labels,
): RankedCandidate[] {
  return accounts
    .filter(
      ({ status, id }) => (status === "reconnect" || status === "error") && inScope(scope, id),
    )
    .map((account) => {
      const reconnect = account.status === "reconnect";
      const action: NeedsYouAction = reconnect ? "reconnect" : "checkAccount";
      return {
        group: "account" as const,
        threadKey: null,
        item: makeItem(
          "account",
          account.id ?? "primary",
          {
            title: account.email ?? "Mail account",
            why: reconnect
              ? "The provider refused Klorn's access. Reconnect to keep this account syncing."
              : SYNC_FAILURE_WHY[account.errorCode ?? "error"],
            inboxAccountId: account.id,
            primaryAction: action,
            href: "/settings/accounts",
            at: account.errorAt,
          },
          labels,
        ),
      };
    });
}

/**
 * Account id → label; null keys the primary. The user's own name for the
 * account (MAIL_V3 account labels: `User.primaryInboxLabel`,
 * `LinkedInboxAccount.label`) when one is set, else the address. Pure.
 */
export function labelsOf(
  accounts: readonly AccountHealthEntry[],
  custom: ReadonlyMap<string | null, string> = new Map(),
): Map<string | null, string> {
  const labels = new Map<string | null, string>();
  for (const { id, email } of accounts) {
    const own = custom.get(id)?.trim();
    const label = own || email;
    if (label) labels.set(id, label);
  }
  return labels;
}

/**
 * The user's own account labels, keyed as `labelsOf` reads them. A failed read
 * is not a failed source: rows then fall back to the address.
 */
async function customLabelsOf(
  userId: string,
  shared: SharedUserAccounts,
): Promise<Map<string | null, string>> {
  const custom = new Map<string | null, string>();
  try {
    const known = await shared;
    const [user, linked] = known
      ? [known.user, known.linked]
      : await Promise.all([
          prisma.user.findUnique({ where: { id: userId }, select: { primaryInboxLabel: true } }),
          prisma.linkedInboxAccount.findMany({
            where: { userId },
            select: { id: true, label: true },
          }),
        ]);
    if (user?.primaryInboxLabel) custom.set(null, user.primaryInboxLabel);
    for (const { id, label } of linked) if (label) custom.set(id, label);
  } catch (err) {
    captureDbFailure("[NEEDS-YOU] account labels failed", err, {
      tags: { scope: "today.needsYou.labels" },
      extra: { userId },
    });
  }
  return custom;
}

async function replyDeadlineCandidates(
  userId: string,
  now: Date,
  scope: InboxScope,
  accounts: SharedUserAccounts,
  onAnswered: (mailIds: readonly string[]) => void,
): Promise<RankedCandidate[]> {
  // PEOPLE_HOME shows each mail's sender and lane; nobody else gets, or pays for, either.
  const people = peopleHomeOpenTo(userId);
  // Read as soon as it is known which mails may be listed, beside their checks.
  let reading: ReturnType<typeof listLaneInfoByEmail> | undefined;
  const { replies, undatedQuotes = [] } = await todayCustomerReplies(userId, now, undefined, {
    accounts,
    onAnswered,
    onPage: (ids) => {
      if (!people) return;
      reading = listLaneInfoByEmail(userId, [...ids]);
      // Awaited below; until then a failure must not count as unhandled.
      reading.catch(() => undefined);
    },
  });
  const listed = [...replies, ...undatedQuotes].map(({ emailId }) => emailId);
  const lanes = people ? await (reading ?? listLaneInfoByEmail(userId, listed)) : null;
  const dated = replies
    .filter(({ linkedInboxAccountId = null }) => inScope(scope, linkedInboxAccountId))
    .map((reply) => ({
      group: "datedDeadline" as const,
      threadKey: reply.threadKey,
      item: makeItem("replyDeadline", reply.emailId, {
        title: reply.subject || reply.from,
        why: reply.overdue ? `Overdue: ${reply.deadline}` : `Due ${reply.deadline}`,
        inboxAccountId: reply.linkedInboxAccountId ?? null,
        primaryAction: "reply",
        href: `/email/${encodeURIComponent(reply.emailId)}`,
        at: reply.dueAt,
        ...(reply.dueTimeKnown === false && { dueTimeKnown: false as const }),
        ...(people
          ? {
              from: reply.from,
              tier: lanes?.get(reply.emailId)?.tier,
              ...(reply.quoteStatus && { quoteStatus: reply.quoteStatus }),
            }
          : {}),
        overdue: reply.overdue,
      }),
    }));
  const undated = undatedQuotes
    .filter(({ linkedInboxAccountId = null }) => inScope(scope, linkedInboxAccountId))
    .map((quote) => ({
      group: "undatedDeadline" as const,
      threadKey: quote.threadKey,
      item: makeItem("replyDeadline", quote.emailId, {
        title: quote.subject || quote.from,
        why: "A quote request with no deadline yet. Set one so Klorn can remind you.",
        inboxAccountId: quote.linkedInboxAccountId ?? null,
        primaryAction: "setDeadline",
        href: `/email/${encodeURIComponent(quote.emailId)}`,
        at: null,
        ...(people
          ? {
              from: quote.from,
              tier: lanes?.get(quote.emailId)?.tier,
              ...(quote.quoteStatus && { quoteStatus: quote.quoteStatus }),
            }
          : {}),
      }),
    }));
  return [...dated, ...undated];
}

interface AnswerableMail {
  id: string;
  from: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
  receivedAt: Date;
}

/**
 * Which of these mails the user answered in Gmail itself: a later mail of theirs
 * in the same thread and account, to that sender. `repliedAt` knows only
 * Klorn's own sends. A forward to somebody else, an unattended reply and an
 * unsubscribe are no answer. The Sent scan brings such a mail in some minutes
 * after it was sent.
 */
async function answeredElsewhere(
  userId: string,
  mails: readonly AnswerableMail[],
): Promise<ReadonlySet<string>> {
  const threadIds = [...new Set(mails.flatMap(({ threadId }) => (threadId ? [threadId] : [])))];
  if (threadIds.length === 0) return new Set();
  const sent = await prisma.sentMessage.findMany({
    where: { userId, threadId: { in: threadIds } },
    select: { threadId: true, inbox: true, to: true, sentAt: true, origin: true },
  });
  const byThread = new Map<string, typeof sent>();
  for (const row of sent) {
    if (!row.threadId || row.origin === "auto_reply" || row.origin === "unsubscribe") continue;
    byThread.set(row.threadId, [...(byThread.get(row.threadId) ?? []), row]);
  }
  return new Set(
    mails
      .filter((mail) => {
        const sender = extractEmailAddress(mail.from);
        return (
          sender !== "" &&
          (byThread.get(mail.threadId ?? "") ?? []).some(
            (row) =>
              row.inbox === (mail.linkedInboxAccountId ?? "primary") &&
              row.sentAt > mail.receivedAt &&
              splitAddressList(row.to).map(extractEmailAddress).includes(sender),
          )
        );
      })
      .map(({ id }) => id),
  );
}

/**
 * PUSH or MEETING mail inside Today's window, not yet Done / Later on any
 * device, that is unread or still needs a reply. Read mail that needs no reply
 * is handled; read mail that still needs one is not (reading is not handling).
 */
async function laneCandidates(
  userId: string,
  lane: "PUSH" | "MEETING",
  now: Date,
  scope: InboxScope,
  language: string,
): Promise<RankedCandidate[]> {
  const since = todayPushCutoff(now);
  const lookup = { userId, lane, scope, hideHandled: true, receivedSince: since, skip: 0 } as const;
  // Read side by side, with room for the ended mail that is left out after.
  const room = 2 * NEEDS_YOU_LANE_SCAN;
  const [found, leaveOut] = await Promise.all([
    newestEmailIdsInLane({ ...lookup, take: room }),
    // Only PUSH can hold a sign-in code or a promotion.
    lane === "PUSH" ? endedMailIds(userId, since, now) : [],
  ]);
  const ended = new Set(leaveOut);
  let ids = found.filter((id) => !ended.has(id)).slice(0, NEEDS_YOU_LANE_SCAN);
  if (found.length === room && ids.length < NEEDS_YOU_LANE_SCAN) {
    ids = await newestEmailIdsInLane({ ...lookup, leaveOut, take: NEEDS_YOU_LANE_SCAN });
  }
  if (ids.length === 0) return [];
  const people = peopleHomeOpenTo(userId);
  const [rows, laneInfo, offered] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { userId, id: { in: ids } },
      select: {
        id: true,
        subject: true,
        from: true,
        isRead: true,
        needsReply: true,
        repliedAt: people,
        gmailCustomerReplyVerifiedAt: people,
        receivedAt: true,
        threadId: true,
        linkedInboxAccountId: true,
      },
    }),
    listLaneInfoByEmail(userId, ids),
    // Extra to the row: a failed read costs the outline in the calendar, not the list.
    people
      ? offeredTimesByEmail(userId, ids, now).catch((err) => {
          captureDbFailure("[NEEDS_YOU] offered times read failed", err, {
            tags: { scope: "needs-you.offered" },
          });
          return new Map<string, string[]>();
        })
      : new Map<string, string[]>(),
  ]);
  const kind: NeedsYouKind = lane === "PUSH" ? "pushMail" : "meeting";
  const fallbackWhy =
    lane === "PUSH" ? "Klorn put this in PUSH: it needs you now." : "A meeting request.";
  // PEOPLE_HOME: a mail the user answered leaves the list. The sync-time
  // `needsReply` never clears on a reply, so without this it stayed. So does a
  // customer's request that is closed: its quote went out, or the user said done.
  const elsewhere = people ? await answeredElsewhere(userId, rows) : new Set<string>();
  return rows
    .filter(
      ({ id, repliedAt, gmailCustomerReplyVerifiedAt }) =>
        !(people && (repliedAt || gmailCustomerReplyVerifiedAt || elsewhere.has(id))),
    )
    .filter(({ isRead, needsReply }) => !isRead || needsReply)
    .map((row) => {
      const action: NeedsYouAction =
        lane === "MEETING" ? "respond" : row.needsReply ? "reply" : "open";
      return {
        group: lane === "PUSH" ? ("pushMail" as const) : ("meeting" as const),
        threadKey: customerThreadKey(row),
        item: makeItem(kind, row.id, {
          title: row.subject || row.from,
          why: resolveTierReason(laneInfo.get(row.id)?.reason, language) ?? fallbackWhy,
          inboxAccountId: row.linkedInboxAccountId,
          primaryAction: action,
          href: `/email/${encodeURIComponent(row.id)}`,
          at: row.receivedAt.toISOString(),
          ...(people ? { from: row.from, tier: lane } : {}),
          ...(offered.has(row.id) ? { offeredTimes: offered.get(row.id) } : {}),
        }),
      };
    });
}

/**
 * The user's own matters in QUEUE, newest first and one per conversation, at
 * most QUEUE_MINE_LIMIT. Answered and put-off mail is dropped before the cut, so
 * it never takes another mail's place.
 */
async function queueMineCandidates(
  userId: string,
  now: Date,
  scope: InboxScope,
  language: string,
  putOff: Promise<ReadonlySet<string>>,
): Promise<RankedCandidate[]> {
  const [mine, later] = await Promise.all([
    queueMineMails(userId, now, scope, (mails) => answeredElsewhere(userId, mails)),
    putOff,
  ]);
  return mine
    .filter(({ id }) => !later.has(id))
    .slice(0, QUEUE_MINE_LIMIT)
    .map((mail) => ({
      group: "queueMail" as const,
      threadKey: customerThreadKey(mail),
      item: makeItem("queueMail", mail.id, {
        title: mail.subject || mail.from,
        why: queueMineWhy(mail.reason, language),
        inboxAccountId: mail.linkedInboxAccountId,
        primaryAction: mail.reason === "act" ? "open" : "reply",
        href: `/email/${encodeURIComponent(mail.id)}`,
        at: mail.receivedAt.toISOString(),
        from: mail.from,
        tier: "QUEUE",
      }),
    }));
}

/**
 * FOUR_STATES_ENABLED: what is the user's, as Mail's first list has it. The lanes, the
 * deadlines and the quote requests do not add rows of their own then, so that the number on
 * Home, in Mail and on the badge is one.
 */
function matterCandidates(matters: readonly HomeMatter[], now: Date): RankedCandidate[] {
  return matters.map(({ info, ...mail }) => {
    const dated = info.dueAt !== null;
    return {
      group: dated ? ("datedDeadline" as const) : ("pushMail" as const),
      threadKey: customerThreadKey(mail),
      item: makeItem(dated ? "replyDeadline" : "pushMail", mail.id, {
        title: mail.subject || mail.from,
        why: info.why ?? "",
        inboxAccountId: mail.linkedInboxAccountId,
        primaryAction: "open",
        href: `/email/${encodeURIComponent(mail.id)}`,
        at: info.dueAt ?? mail.receivedAt.toISOString(),
        ...(info.dueTimeKnown === false ? { dueTimeKnown: false as const } : {}),
        from: mail.from,
        overdue: isPast(info, now),
      }),
    };
  });
}

/** A day without an hour is over when the day is: its time is stored as the day's end. */
const isPast = ({ dueAt }: Pick<HomeMatter["info"], "dueAt">, now: Date) =>
  dueAt !== null && Date.parse(dueAt) < now.getTime();

/** "send_email" → "Send email": a readable fallback title for a proposal. */
function toolTitle(toolName: string): string {
  const words = toolName.replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Proposed action";
}

function argsOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Malformed args: no title and no source mail, like the pending list.
    }
  }
  return {};
}

/** The mail a proposal acts on, as the executor resolves it (tool-executor.ts). */
function sourceMailId(args: Record<string, unknown>): string | null {
  for (const key of ["in_reply_to_email_id", "email_id"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

/**
 * Undecided proposals. A proposal on Later (its attention item SNOOZED with a
 * wake-up time ahead) waits; a retired proposal kind can only be dismissed,
 * never run, so it is not a decision. The account is the source mail's, read
 * from the caller's own rows only — never from the model's arguments.
 */
async function approvalCandidates(
  userId: string,
  now: Date,
  scope: InboxScope,
): Promise<RankedCandidate[]> {
  const pending = await prisma.pendingAction.findMany({
    where: { userId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
    take: NEEDS_YOU_APPROVAL_SCAN,
    select: {
      id: true,
      toolName: true,
      toolArgs: true,
      reasoning: true,
      createdAt: true,
      conversation: { select: { title: true } },
    },
  });
  const live = pending.filter(
    ({ toolName }) => !isUndoProposal(toolName) && !isRetiredAgentMailTool(toolName),
  );
  if (live.length === 0) return [];
  const parsed = live.map((action) => ({ action, args: argsOf(action.toolArgs) }));
  const mailIds = [
    ...new Set(parsed.map(({ args }) => sourceMailId(args)).filter((id) => id !== null)),
  ];
  const [snoozed, mails] = await Promise.all([
    prisma.attentionItem.findMany({
      where: {
        userId,
        source: "PENDING_ACTION",
        sourceId: { in: live.map(({ id }) => id) },
        status: "SNOOZED",
        snoozedUntil: { gt: now },
      },
      select: { sourceId: true },
    }),
    mailIds.length
      ? prisma.emailMessage.findMany({
          where: { userId, OR: [{ id: { in: mailIds } }, { gmailId: { in: mailIds } }] },
          select: { id: true, gmailId: true, linkedInboxAccountId: true },
        })
      : Promise.resolve([]),
  ]);
  const later = new Set(snoozed.map(({ sourceId }) => sourceId));
  const accountByMail = new Map<string, string | null>();
  for (const mail of mails) {
    accountByMail.set(mail.id, mail.linkedInboxAccountId);
    if (mail.gmailId) accountByMail.set(mail.gmailId, mail.linkedInboxAccountId);
  }
  const candidates: RankedCandidate[] = [];
  for (const { action, args } of parsed) {
    if (later.has(action.id)) continue;
    const mailId = sourceMailId(args);
    const inboxAccountId = mailId ? (accountByMail.get(mailId) ?? null) : null;
    // A proposal with no source mail belongs to no account: only the
    // unnarrowed list shows it.
    if (scope.kind !== "all" && (!mailId || !accountByMail.has(mailId))) continue;
    if (!inScope(scope, inboxAccountId)) continue;
    const subject = typeof args.subject === "string" && args.subject.trim() ? args.subject : null;
    const target = await resolveActionTarget(action.toolName, args).catch(() => null);
    candidates.push({
      group: "approval",
      threadKey: null,
      item: makeItem("approval", action.id, {
        title: subject ?? target ?? action.conversation?.title ?? toolTitle(action.toolName),
        why: action.reasoning?.trim() || "The assistant is waiting for your go-ahead.",
        inboxAccountId,
        primaryAction: "review",
        href: "/assistant/approvals",
        at: action.createdAt.toISOString(),
      }),
    });
  }
  return candidates;
}

/** Run one source; on failure report it and name it in `incomplete`. */
async function settle(
  kind: NeedsYouKind,
  userId: string,
  incomplete: Set<NeedsYouKind>,
  read: () => Promise<RankedCandidate[]>,
): Promise<RankedCandidate[]> {
  try {
    return await read();
  } catch (err) {
    captureDbFailure("[NEEDS-YOU] source failed", err, {
      tags: { scope: `today.needsYou.${kind}` },
      extra: { userId },
    });
    incomplete.add(kind);
    return [];
  }
}

/**
 * PEOPLE_HOME: mail the user put off with "Remind me later" waits for its
 * reminder. A failed read hides nothing.
 */
async function putOffMails(userId: string): Promise<ReadonlySet<string>> {
  if (!peopleHomeOpenTo(userId)) return new Set();
  try {
    return await mailsWithPendingReminder(userId);
  } catch (err) {
    captureDbFailure("[NEEDS-YOU] reminders failed", err, {
      tags: { scope: "today.needsYou.reminders" },
      extra: { userId },
    });
    return new Set();
  }
}

const MAIL_GROUPS: ReadonlySet<string> = new Set([
  "replyDeadline",
  "pushMail",
  "meeting",
  "queueMail",
]);

/** The whole answer for one user. Exported for tests and future readers (bell, Dock). */
export async function buildNeedsYou(
  userId: string,
  scope: InboxScope,
  {
    now = new Date(),
    language = "en",
    ownQueue = false,
  }: {
    now?: Date;
    language?: string /** The client knows "queueMail". */;
    ownQueue?: boolean;
  } = {},
): Promise<NeedsYouResponse> {
  const incomplete = new Set<NeedsYouKind>();
  // Requests found answered in this very read: their lane row was read beside it.
  const answered = new Set<string>();
  // Read once for all that need them; whoever gets nothing reads for itself.
  const shared = readUserAccounts(userId).catch(() => undefined);
  const reminders = putOffMails(userId);
  const states = fourStatesOpenTo(userId);
  let mine: number | null = null;
  // Everything is read at once: nothing here waits for the account list, which
  // only names the rows' accounts. Without it rows still carry their ids.
  const [accounts, customLabels, putOff, ...groups] = await Promise.all([
    listAccountHealth(userId, shared).then(
      (health) => health.accounts,
      (err): AccountHealthEntry[] => {
        captureDbFailure("[NEEDS-YOU] source failed", err, {
          tags: { scope: "today.needsYou.account" },
          extra: { userId },
        });
        incomplete.add("account");
        return [];
      },
    ),
    customLabelsOf(userId, shared),
    reminders,
    states
      ? settle("pushMail", userId, incomplete, async () => {
          const { matters, count } = await homeMatters(userId, scope, language);
          mine = count;
          return matterCandidates(matters, now);
        })
      : settle("replyDeadline", userId, incomplete, () =>
          replyDeadlineCandidates(userId, now, scope, shared, (ids) => {
            for (const id of ids) answered.add(id);
          }),
        ),
    states
      ? []
      : settle("pushMail", userId, incomplete, () =>
          laneCandidates(userId, "PUSH", now, scope, language),
        ),
    states
      ? []
      : settle("meeting", userId, incomplete, () =>
          laneCandidates(userId, "MEETING", now, scope, language),
        ),
    !states && ownQueue && homeQueueMineOpenTo(userId)
      ? // Reported when it fails, never named in `incomplete`: these rows are an
        // extra, and an error line on Home for them would be worse than none.
        settle("queueMail", userId, new Set(), () =>
          queueMineCandidates(userId, now, scope, language, reminders),
        )
      : [],
    settle("approval", userId, incomplete, () => approvalCandidates(userId, now, scope)),
  ]);
  const peopleOpen = peopleHomeOpenTo(userId);
  const candidates = groups
    .flat()
    // A matter that was put off is in "later" by itself.
    .filter(({ item }) => states || !(MAIL_GROUPS.has(item.kind) && putOff.has(item.sourceId)))
    .filter(
      ({ item }) => !(MAIL_GROUPS.has(item.kind) && answered.has(item.sourceId) && peopleOpen),
    );
  const labels = labelsOf(accounts, customLabels);
  const items = rankNeedsYou([...candidates, ...accountCandidates(accounts, scope, labels)]).map(
    (item) => ({ ...item, inboxLabel: labels.get(item.inboxAccountId) ?? null }),
  );
  const order: NeedsYouKind[] = ["replyDeadline", "pushMail", "meeting", "approval", "account"];
  return {
    items,
    needsYouCount: states ? (mine ?? 0) : items.length,
    incomplete: order.filter((kind) => incomplete.has(kind)),
    generatedAt: now.toISOString(),
  };
}

export async function todayNeedsYouRoutes(app: FastifyInstance) {
  // Dark (Fastify's own 404) until SHELL_V3 is on or in cohort on top of
  // UNIFIED_HOME; then requireAuth and the cohort check on the route itself.
  app.addHook("onRequest", darkRouteGate(shellV3Live));

  app.get(
    "/needs-you",
    {
      preHandler: [requireAuth, cohortGate(SHELL_V3_FLAGS), requireAppAccess],
      schema: { querystring: needsYouQuerySchema },
      config: { rateLimit: NEEDS_YOU_RATE_LIMIT },
    },
    async (request, reply): Promise<NeedsYouResponse> => {
      const userId = getUserId(request);
      const { inbox, own } = request.query as { inbox?: string; own?: "1" };
      // The owner is part of the lookup: an id that is not the caller's own
      // account is a 404, and nothing below runs for it.
      const scope = await resolveInboxScope(userId, inbox);
      if (scope.kind === "unknown") {
        return reply.code(404).send({ error: "Inbox not found" } as never);
      }
      const language = await readerLanguageFor(request, reply, userId);
      reply.header("Cache-Control", "private, no-store");
      return buildNeedsYou(userId, scope, { language, ownQueue: own === "1" });
    },
  );
}

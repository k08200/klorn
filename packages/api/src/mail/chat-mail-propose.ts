/**
 * Chat proposals (docs/design/mail-cleanup-actions.md, PR6): a chat tool call
 * becomes a plan the user confirms on a card. This module reads mail and writes
 * the plan only: it never moves mail, writes a block or unsubscribes
 * (mail/chat-mail-confirm.ts does, after the user's confirm).
 *
 * The model's arguments are not trusted (prompt injection):
 *   - "current_email" is the mail the user's client has open, never an id the
 *     model names; ids resolve over the caller's own mail only;
 *   - a selector goes through the clean-up plan rules (≥1 narrowing filter,
 *     public mailbox domains refused, ≤1000) with its fields copied one by one,
 *     so the model cannot ask for starred mail or a server-only field;
 *   - starred mail is never in a chat plan (a block still leaves it, as in PR4);
 *   - every proposal is a card that shows the count and a sample.
 */

import { prisma } from "../db.js";
import {
  CHAT_PLAN_KINDS,
  type ChatPlanKind,
  type ChatPlanSource,
  chatPlanKindOpen,
  MAX_CHAT_EMAIL_IDS,
  MAX_CHAT_UNSUBSCRIBE_SENDERS,
  type MailPlanDraft,
  type MailUndoDraft,
} from "./chat-mail-plan.js";
import type { MailAction } from "./mail-action-ledger.js";
import {
  createPlan,
  isMailAction,
  type MailSelector,
  type PlanRefusal,
  type PlanSummary,
  resolveSelector,
} from "./mail-action-plan.js";
import {
  ACTION_OF_MODE,
  type BlockRefusal,
  DEFAULT_BLOCK_MODE,
  type SenderBlockMode,
  type SenderBlockScope,
} from "./sender-block-match.js";
import { blockCapReached, blockExistingMail, blockValueFor } from "./sender-blocks.js";

export type ChatTarget =
  | { kind: "current" }
  | { kind: "ids"; ids: string[] }
  | { kind: "selector"; selector: MailSelector };

export interface ChatProposal {
  kind: ChatPlanKind;
  target: ChatTarget;
  blockScope?: SenderBlockScope;
  mode?: SenderBlockMode;
  applyToExisting?: boolean;
  alsoArchive?: boolean;
}

export interface ProposeContext {
  userId: string;
  source: ChatPlanSource;
  /** The mail the user's client has open, already resolved over the caller's mail. */
  currentEmailId: string | null;
  conversationId: string | null;
  now?: Date;
}

export type ProposeRefusal =
  | PlanRefusal
  | BlockRefusal
  | "NOT_OPEN"
  | "NO_CURRENT_EMAIL"
  | "NOTHING_MATCHES"
  | "TOO_MANY_SENDERS"
  | "NO_ONE_CLICK";

export type ProposeOutcome =
  | { ok: true; draft: MailPlanDraft }
  | { ok: false; refused: ProposeRefusal; needsConfirmation?: number };

type Refused = { ok: false; refused: ProposeRefusal; needsConfirmation?: number };
const refuse = (refused: ProposeRefusal): Refused => ({ ok: false, refused });

/** The filters a chat selector may carry; anything else the model sends is dropped. */
const SELECTOR_FIELDS = [
  "lanes",
  "from",
  "fromDomain",
  "olderThanDays",
  "receivedAfter",
  "receivedBefore",
  "listMail",
  "promotional",
  "account",
] as const satisfies ReadonlyArray<keyof MailSelector>;

function chatSelector(selector: MailSelector): MailSelector {
  const copy: Record<string, unknown> = {};
  for (const field of SELECTOR_FIELDS) {
    if (selector[field] !== undefined) copy[field] = selector[field];
  }
  return copy as MailSelector;
}

const spamSide = (action: MailAction) =>
  action === "not_spam" ? { labels: { has: "SPAM" } } : { NOT: { labels: { has: "SPAM" } } };

/** The caller's mails among these ids (or provider ids), newest first. */
async function ownIds(
  userId: string,
  raw: readonly string[],
  rules: { action?: MailAction; excludeStarred: boolean },
): Promise<string[]> {
  if (raw.length === 0) return [];
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      OR: [{ id: { in: [...raw] } }, { gmailId: { in: [...raw] } }],
      ...(rules.excludeStarred ? { isStarred: false } : {}),
      ...(rules.action ? spamSide(rules.action) : {}),
    },
    select: { id: true },
    orderBy: { receivedAt: "desc" },
    take: MAX_CHAT_EMAIL_IDS,
  });
  return rows.map((row) => row.id);
}

/** The user's own mailbox address per account id (null = the primary account). */
async function accountLabelMap(
  userId: string,
  accountIds: ReadonlyArray<string | null>,
): Promise<Map<string | null, string>> {
  const linked = [...new Set(accountIds.filter((id): id is string => id !== null))];
  const [user, accounts] = await Promise.all([
    accountIds.includes(null)
      ? prisma.user.findUnique({ where: { id: userId }, select: { email: true } })
      : Promise.resolve(null),
    linked.length > 0
      ? prisma.linkedInboxAccount.findMany({
          where: { userId, id: { in: linked } },
          select: { id: true, email: true },
        })
      : Promise.resolve([]),
  ]);
  const labels = new Map<string | null, string>();
  if (user?.email) labels.set(null, user.email);
  for (const account of accounts) labels.set(account.id, account.email);
  return labels;
}

/** The mailboxes these mails are in, for the card. */
async function accountsOf(userId: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: [...ids] } },
    select: { linkedInboxAccountId: true },
    distinct: ["linkedInboxAccountId"],
  });
  const labels = await accountLabelMap(
    userId,
    rows.map((row) => row.linkedInboxAccountId),
  );
  return [...labels.values()];
}

function draftOf(
  plan: PlanSummary,
  kind: ChatPlanKind,
  accounts: string[],
  extra: Partial<MailPlanDraft> = {},
): MailPlanDraft {
  return {
    type: "plan",
    planId: plan.planId,
    idsHash: plan.idsHash,
    expiresAt: plan.expiresAt,
    kind,
    count: plan.count,
    accounts,
    topSenders: plan.topSenders,
    sample: plan.sample,
    undoable: kind !== "unsubscribe",
    ...extra,
  };
}

async function proposeMail(
  ctx: ProposeContext,
  action: MailAction,
  target: ChatTarget,
): Promise<ProposeOutcome> {
  const { userId } = ctx;
  let ids: string[];
  let selector: MailSelector = {};
  if (target.kind === "selector") {
    selector = chatSelector(target.selector);
    const resolved = await resolveSelector(userId, selector, action, ctx.now ?? new Date());
    if (!resolved.ok) return refuse(resolved.refused);
    ids = resolved.ids;
  } else {
    if (target.kind === "current" && !ctx.currentEmailId) return refuse("NO_CURRENT_EMAIL");
    const raw = target.kind === "current" ? [ctx.currentEmailId as string] : target.ids;
    ids = await ownIds(userId, raw, { action, excludeStarred: true });
  }
  if (ids.length === 0) return refuse("NOTHING_MATCHES");
  const plan = await createPlan({
    userId,
    action,
    source: ctx.source,
    selector,
    ids,
    conversationId: ctx.conversationId,
  });
  return { ok: true, draft: draftOf(plan, action, await accountsOf(userId, ids)) };
}

/** What a block names: the open mail's sender, one mail's sender, or a from / fromDomain. */
async function blockInput(
  ctx: ProposeContext,
  proposal: ChatProposal,
): Promise<
  { ok: true; scope: SenderBlockScope; input: { value?: string; emailId?: string } } | Refused
> {
  const { target } = proposal;
  if (target.kind === "selector") {
    if (target.selector.fromDomain) {
      return { ok: true, scope: "DOMAIN", input: { value: target.selector.fromDomain } };
    }
    if (target.selector.from) {
      return { ok: true, scope: "SENDER", input: { value: target.selector.from } };
    }
    return refuse("INVALID_SELECTOR");
  }
  const scope = proposal.blockScope ?? "SENDER";
  if (target.kind === "current") {
    if (!ctx.currentEmailId) return refuse("NO_CURRENT_EMAIL");
    return { ok: true, scope, input: { emailId: ctx.currentEmailId } };
  }
  if (target.ids.length !== 1) return refuse("INVALID_SELECTOR");
  const [emailId] = await ownIds(ctx.userId, target.ids, { excludeStarred: false });
  if (!emailId) return refuse("NOT_FOUND");
  return { ok: true, scope, input: { emailId } };
}

async function proposeBlock(ctx: ProposeContext, proposal: ChatProposal): Promise<ProposeOutcome> {
  const { userId } = ctx;
  const named = await blockInput(ctx, proposal);
  if (!named.ok) return named;
  const value = await blockValueFor(userId, named.scope, named.input);
  if (!value.ok) return refuse(value.refused);
  if (await blockCapReached(userId, named.scope, value.value)) return refuse("TOO_MANY_BLOCKS");
  const mode = proposal.mode ?? DEFAULT_BLOCK_MODE;
  // Decision 4: on unless the user said otherwise.
  const applyToExisting = proposal.applyToExisting !== false;
  const existing = applyToExisting
    ? await blockExistingMail(userId, named.scope, value.value, ACTION_OF_MODE[mode])
    : { ids: [], truncated: false };
  const block = { scope: named.scope, value: value.value, mode, applyToExisting };
  const plan = await createPlan({
    userId,
    action: "block",
    source: ctx.source,
    selector: {
      ...(named.scope === "DOMAIN" ? { fromDomain: value.value } : { from: value.value }),
      account: "all",
      block,
    },
    ids: existing.ids,
    hashKey: ["block", named.scope, value.value, mode, applyToExisting ? "apply" : "keep"].join(
      "\n",
    ),
    conversationId: ctx.conversationId,
  });
  return {
    ok: true,
    draft: draftOf(plan, "block", await accountsOf(userId, existing.ids), {
      block: { ...block, truncated: existing.truncated },
    }),
  };
}

/** Mail that offers an unsubscribe target of any kind (as the confirm will look for it). */
const HAS_UNSUBSCRIBE = {
  OR: [{ listUnsubscribeUrl: { not: null } }, { listUnsubscribeMailto: { not: null } }],
};

interface SenderRef {
  sender: string;
  linkedInboxAccountId: string | null;
}

/** The distinct senders (per account) of the candidate mails. */
async function sendersOf(
  ctx: ProposeContext,
  target: ChatTarget,
): Promise<{ ok: true; senders: SenderRef[] } | Refused> {
  const { userId } = ctx;
  let raw: string[];
  if (target.kind === "selector") {
    const selector = { ...chatSelector(target.selector), listMail: true };
    const resolved = await resolveSelector(userId, selector, "archive", ctx.now ?? new Date());
    if (!resolved.ok) return refuse(resolved.refused);
    raw = resolved.ids;
  } else {
    if (target.kind === "current" && !ctx.currentEmailId) return refuse("NO_CURRENT_EMAIL");
    raw = target.kind === "current" ? [ctx.currentEmailId as string] : target.ids;
  }
  if (raw.length === 0) return refuse("NOTHING_MATCHES");
  const rows = await prisma.emailMessage.findMany({
    where: { userId, OR: [{ id: { in: raw } }, { gmailId: { in: raw } }] },
    select: { id: true, fromAddress: true, linkedInboxAccountId: true },
  });
  const seen = new Set<string>();
  const senders: SenderRef[] = [];
  for (const row of rows) {
    if (!row.fromAddress) continue;
    const key = `${row.linkedInboxAccountId ?? ""}\u0000${row.fromAddress}`;
    if (seen.has(key)) continue;
    seen.add(key);
    senders.push({ sender: row.fromAddress, linkedInboxAccountId: row.linkedInboxAccountId });
  }
  if (senders.length === 0) return refuse("NOTHING_MATCHES");
  if (senders.length > MAX_CHAT_UNSUBSCRIBE_SENDERS) return refuse("TOO_MANY_SENDERS");
  return { ok: true, senders };
}

async function proposeUnsubscribe(
  ctx: ProposeContext,
  proposal: ChatProposal,
): Promise<ProposeOutcome> {
  const { userId } = ctx;
  const found = await sendersOf(ctx, proposal.target);
  if (!found.ok) return found;
  const oneClick: Array<SenderRef & { targetId: string }> = [];
  const needsConfirmation: NonNullable<MailPlanDraft["unsubscribe"]>["needsConfirmation"] = [];
  for (const ref of found.senders) {
    // Each sender's newest mail with a target, as the confirm will find it. Only
    // stored headers: the model loop makes no outbound request.
    const target = await prisma.emailMessage.findFirst({
      where: {
        userId,
        fromAddress: ref.sender,
        linkedInboxAccountId: ref.linkedInboxAccountId,
        ...HAS_UNSUBSCRIBE,
      },
      orderBy: { receivedAt: "desc" },
      select: { id: true, listUnsubscribeUrl: true, listUnsubscribeOneClick: true },
    });
    if (target?.listUnsubscribeOneClick && target.listUnsubscribeUrl) {
      oneClick.push({ ...ref, targetId: target.id });
    } else {
      needsConfirmation.push({
        sender: ref.sender,
        code: target ? "NEEDS_CONFIRMATION" : "NO_UNSUBSCRIBE_INFO",
      });
    }
  }
  if (oneClick.length === 0) {
    return { ok: false, refused: "NO_ONE_CLICK", needsConfirmation: needsConfirmation.length };
  }
  // Decision 5: the senders' existing mail is archived unless the user said not to.
  const alsoArchive = proposal.alsoArchive !== false;
  const senders = oneClick.map(({ sender, linkedInboxAccountId }) => ({
    sender,
    linkedInboxAccountId,
  }));
  const ids = oneClick.map((ref) => ref.targetId);
  const plan = await createPlan({
    userId,
    action: "unsubscribe",
    source: ctx.source,
    selector: { unsubscribe: { alsoArchive, senders } },
    ids,
    hashKey: `unsubscribe\n${alsoArchive ? "archive" : "keep"}`,
    conversationId: ctx.conversationId,
  });
  const labels = await accountLabelMap(
    userId,
    senders.map((ref) => ref.linkedInboxAccountId),
  );
  return {
    ok: true,
    draft: draftOf(plan, "unsubscribe", [...new Set(labels.values())], {
      count: senders.length,
      unsubscribe: {
        senders: senders.map((ref) => ({
          sender: ref.sender,
          account: labels.get(ref.linkedInboxAccountId) ?? null,
        })),
        needsConfirmation,
        alsoArchive,
      },
    }),
  };
}

/** A chat proposal → a plan and its card. Nothing is moved, blocked or sent here. */
export async function proposeChatMailAction(
  ctx: ProposeContext,
  proposal: ChatProposal,
): Promise<ProposeOutcome> {
  if (!CHAT_PLAN_KINDS.includes(proposal.kind) || !chatPlanKindOpen(ctx.userId, proposal.kind)) {
    return refuse("NOT_OPEN");
  }
  if (proposal.kind === "block") return proposeBlock(ctx, proposal);
  if (proposal.kind === "unsubscribe") return proposeUnsubscribe(ctx, proposal);
  return proposeMail(ctx, proposal.kind, proposal.target);
}

export type UndoRefusal =
  | "NOTHING_TO_UNDO"
  | "NOT_UNDOABLE"
  | "NOT_OPEN"
  | "ALREADY_UNDONE"
  | "BATCH_RUNNING"
  | "UNDO_EXPIRED";

/** The clean-ups a user started (a block's arrival moves are not "the last thing I did"). */
const USER_SOURCES = ["UI", "CHAT", "TELEGRAM", "MAC"];

/** The undo card for the user's own last clean-up (decision 6), or why there is none. */
export async function lastUndoDraft(
  userId: string,
  now = new Date(),
): Promise<{ ok: true; draft: MailUndoDraft } | { ok: false; refused: UndoRefusal }> {
  const batch = await prisma.mailActionBatch.findFirst({
    where: { userId, source: { in: USER_SOURCES } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      action: true,
      status: true,
      succeeded: true,
      undoExpiresAt: true,
      undoneAt: true,
      createdAt: true,
    },
  });
  if (!batch) return { ok: false, refused: "NOTHING_TO_UNDO" };
  if (!isMailAction(batch.action)) return { ok: false, refused: "NOT_UNDOABLE" };
  if (!chatPlanKindOpen(userId, batch.action)) return { ok: false, refused: "NOT_OPEN" };
  if (batch.undoneAt || batch.status === "UNDONE") return { ok: false, refused: "ALREADY_UNDONE" };
  if (batch.status === "RUNNING" || batch.status === "UNDOING") {
    return { ok: false, refused: "BATCH_RUNNING" };
  }
  if (batch.undoExpiresAt <= now) return { ok: false, refused: "UNDO_EXPIRED" };
  if (batch.succeeded === 0) return { ok: false, refused: "NOTHING_TO_UNDO" };
  return {
    ok: true,
    draft: {
      type: "undo",
      batchId: batch.id,
      action: batch.action,
      count: batch.succeeded,
      createdAt: batch.createdAt.toISOString(),
      undoExpiresAt: batch.undoExpiresAt.toISOString(),
    },
  };
}

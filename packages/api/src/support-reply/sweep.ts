/**
 * Mails of support desks, once a scheduler tick and account (automation-scheduler.ts).
 *
 * Two parts. The first is awaited, before the unattended paths run: which new mails are a desk's,
 * in a conversation the owner has written in, still unanswered? Each is claimed, so that neither
 * an EmailRule nor auto mode answers it as well. The second runs beside the tick, because it
 * waits for the model: read, decide, and tell the owner. Every claimed mail ends in one notice,
 * unless the conversation went on meanwhile.
 *
 * While SUPPORT_REPLY is closed to the account the first line returns: no query, no model.
 */

import { isOwnAddress } from "../agentcore/unattended-reply-guards.js";
import { prisma } from "../db.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";
import {
  forbidsAutoResponse,
  parseStoredAutoResponseHeaders,
} from "../mail/auto-response-headers.js";
import { parseAddress } from "../mail/email-address.js";
import { replySubject } from "../mail/reply-subject.js";
import { mailLanguage } from "../mail/unattended-reply-check.js";
import { mailOpenPath } from "../notify/mail-path.js";
import { resolveNotificationLanguage } from "../notify/notification-strings.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { normalizeTimeZone, offsetStringFor } from "../time-zone.js";
import { type Ask, answerDeskMail, type Outcome } from "./answer.js";
import {
  conversationState,
  type DeskEmail,
  type Loaded,
  loadConversation,
} from "./conversation.js";
import { COPY, deskName } from "./copy.js";
import { isSupportDesk } from "./desk.js";
import { supportReplyOpenTo, takenKeys } from "./flag.js";
import { closeOpenItems } from "./open-items.js";
import { learnedOf } from "./person.js";
import { askModel } from "./readings.js";
import { type NewMail, noticeFor, type ReplyLanguage } from "./rules.js";
import { consentToSendAlone } from "./send-alone-gate.js";
import { sendAloneNow, sendWasTried } from "./send-now.js";
import {
  APPROVALS_LINK,
  claimMail,
  claimsSince,
  closeOutdated,
  giveNotice,
  layReady,
  type Notice,
  settleSilently,
  staleClaims,
  stillInWork,
} from "./store.js";

/** "At once" means new mail: what is older than this when the switch opens is left alone. */
export const LOOKBACK_MS = 6 * 60 * 60_000;
const CANDIDATES = 50;
export const MAX_PER_TICK = 5;
/** Mails read by the model per account and UTC day; past it the notice comes without a reply. */
export const MAX_READ_PER_DAY = 30;
const LOAD_TRIES = 5;

const SELECT = {
  id: true,
  gmailId: true,
  threadId: true,
  linkedInboxAccountId: true,
  from: true,
  subject: true,
  receivedAt: true,
  dmarcPass: true,
  autoResponseHeaders: true,
  listUnsubscribeUrl: true,
  listUnsubscribeMailto: true,
} as const;

interface Account {
  userId: string;
  owner: string;
  timeZone: string;
  noticeLang: ReplyLanguage;
}

interface Taken {
  email: DeskEmail;
  claimId: string;
  loaded: Extract<Loaded, { kind: "ok" | "unreadable" }>;
  mayRead: boolean;
}

/** Accounts whose taken mails are still being read, in this process. */
const working = new Set<string>();
/** Mails that are none of this feature's, or that Gmail would not give: not looked at each tick. */
const leftAlone = new Map<string, number>();
const loadTries = new Map<string, number>();

export function resetSupportRepliesForTests(): void {
  working.clear();
  leftAlone.clear();
  loadTries.clear();
}

export interface Run {
  /** Mails taken in this tick. */
  taken: number;
  /** Settles when each of them has its notice. The tick does not wait for it. */
  done: Promise<void>;
}

const NOTHING: Run = { taken: 0, done: Promise.resolve() };

export async function runSupportReplies(
  /** `entitled`: the account's effective plan may use paid features (billing/stripe.ts). */
  user: { userId: string; entitled: boolean },
  now = new Date(),
  ask: (emailId: string) => Ask = (emailId) => askModel(user.userId, { emailId }),
): Promise<Run> {
  const { userId } = user;
  if (!supportReplyOpenTo(userId)) return NOTHING;
  if (working.has(userId)) return NOTHING;
  if (!user.entitled) return NOTHING;
  try {
    const account = await accountOf(userId);
    if (!account) return NOTHING;
    await closeOutdated(userId);
    await noticeForCutOff(account, now);
    const taken = await take(account, now);
    if (taken.length === 0) return NOTHING;
    working.add(userId);
    const done = workOff(account, taken, now, ask).finally(() => working.delete(userId));
    return { taken: taken.length, done };
  } catch (err) {
    report(err, { userId });
    return NOTHING;
  }
}

/** Null when the account switched it off for itself. */
async function accountOf(userId: string): Promise<Account | null> {
  const [config, user] = await Promise.all([
    prisma.automationConfig.findUnique({
      where: { userId },
      select: { supportReplies: true, notificationLanguage: true, timezone: true },
    }),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
  ]);
  if (config?.supportReplies === false) return null;
  const name = user?.name?.split(/[,，]/)[0]?.trim() ?? "";
  return {
    userId,
    // An address is no name to sign with.
    owner: name.includes("@") ? "" : name,
    timeZone: normalizeTimeZone(config?.timezone),
    noticeLang: resolveNotificationLanguage(config?.notificationLanguage),
  };
}

/** The new mails of desks in this tick, each claimed. */
async function take(account: Account, now: Date): Promise<Taken[]> {
  const { userId } = account;
  for (const [id, until] of leftAlone) if (until <= now.getTime()) leftAlone.delete(id);
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      receivedAt: { gte: new Date(now.getTime() - LOOKBACK_MS), lte: now },
      // Both sides of a conversation can be read in Gmail only.
      threadId: { not: null },
    },
    orderBy: { receivedAt: "desc" },
    take: CANDIDATES,
    select: SELECT,
  });
  const threads = new Set<string>();
  const candidates = rows.filter((row) => {
    // Only the last mail of a conversation: an older one is out of date already.
    const thread = `${row.linkedInboxAccountId ?? ""}:${row.threadId}`;
    if (threads.has(thread)) return false;
    threads.add(thread);
    return !leftAlone.has(row.id) && isSupportDesk(row.from);
  });
  if (candidates.length === 0) return [];
  const claimed = new Set(
    (
      await prisma.notification.findMany({
        where: {
          userId,
          dedupeKey: { in: candidates.flatMap((row) => takenKeys(userId, row.gmailId)) },
        },
        select: { dedupeKey: true },
      })
    ).map((row) => row.dedupeKey),
  );
  const taken: Taken[] = [];
  let readToday: number | null = null;
  for (const email of candidates) {
    if (taken.length >= MAX_PER_TICK) break;
    if (takenKeys(userId, email.gmailId).some((key) => claimed.has(key))) continue;
    const loaded = await loadOnce(account, email, now);
    if (!loaded) continue;
    readToday ??= await claimsSince(userId, startOfUtcDay(now));
    const claimId = await claimMail(userId, email);
    if (!claimId) continue;
    taken.push({ email, claimId, loaded, mayRead: readToday < MAX_READ_PER_DAY });
    readToday += 1;
  }
  return taken;
}

const startOfUtcDay = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** The conversation, or null when the mail is none of this feature's (now or for good). */
async function loadOnce(
  account: Account,
  email: DeskEmail,
  now: Date,
): Promise<Taken["loaded"] | null> {
  const { userId } = account;
  const leave = () => {
    leftAlone.set(email.id, now.getTime() + LOOKBACK_MS);
    loadTries.delete(email.id);
    return null;
  };
  const address = parseAddress(email.from).toLowerCase();
  if (!address || (await isOwnAddress(userId, address))) return leave();
  const loaded = await loadConversation(userId, email, account.timeZone, now);
  if (loaded.kind === "ok" || loaded.kind === "unreadable") {
    loadTries.delete(email.id);
    return loaded;
  }
  if (loaded.kind !== "unavailable") return leave();
  const tries = (loadTries.get(email.id) ?? 0) + 1;
  loadTries.set(email.id, tries);
  return tries >= LOAD_TRIES ? leave() : null;
}

/** One after another: they share one daily allowance, and nobody waits for them. */
async function workOff(
  account: Account,
  taken: Taken[],
  now: Date,
  ask: (emailId: string) => Ask,
): Promise<void> {
  for (const mail of taken) {
    try {
      await one(account, mail, now, ask(mail.email.id));
    } catch (err) {
      report(err, {
        userId: account.userId,
        emailId: mail.email.id,
      });
      // The owner is told all the same; if even this fails, the next runs find the claim.
      await tellCutOff(account, mail).catch((again) => report(again, { userId: account.userId }));
    }
  }
}

const senderCheck = (dmarcPass: boolean | null): NewMail["senderCheck"] =>
  dmarcPass === true ? "pass" : dmarcPass === false ? "fail" : "none";

function newMail(email: DeskEmail, body: string): NewMail {
  const headers = parseStoredAutoResponseHeaders(email.autoResponseHeaders);
  return {
    from: email.from,
    senderCheck: senderCheck(email.dmarcPass),
    automaticHeaders: headers !== null && forbidsAutoResponse(headers),
    subject: email.subject,
    body,
  };
}

function localNow(now: Date, timeZone: string): string {
  const offset = offsetStringFor(now, timeZone);
  const minutes = /([+-])(\d{2}):(\d{2})/.exec(offset);
  const shift = minutes
    ? (minutes[1] === "-" ? -1 : 1) * (Number(minutes[2]) * 60 + Number(minutes[3]))
    : 0;
  return `${new Date(now.getTime() + shift * 60_000).toISOString().slice(0, 19)}${offset}`;
}

async function one(account: Account, taken: Taken, now: Date, ask: Ask): Promise<void> {
  const { userId, noticeLang } = account;
  const { email, claimId, loaded } = taken;
  const body = loaded.kind === "ok" ? loaded.body : "";
  const mail = newMail(email, body);
  const lang = mailLanguage(mail);
  if (loaded.kind !== "ok" || !taken.mayRead || !lang) {
    // Too long, a file, a language the sentences do not exist in, or enough for today.
    return giveNotice(userId, claimId, plainNotice(account, email));
  }
  const outcome = await answerDeskMail(
    {
      mail,
      mails: loaded.mails,
      now: localNow(now, account.timeZone),
      owner: account.owner,
      lang,
      noticeLang,
    },
    ask,
  );
  // Another process took it for cut off and told the owner: no reply behind their back.
  if (!(await stillInWork(userId, claimId))) return;
  const to = parseAddress(email.from);
  if (outcome.kind === "held") {
    return giveNotice(userId, claimId, heldNotice(account, email, outcome.notice));
  }
  const learned = await learnedOf(userId);
  const own = (text: string) => learned.say(text, { address: to, lang });
  if (outcome.kind === "ready") {
    const reply = { text: own(outcome.text), reply: outcome.reply, lang };
    return ready(account, taken, to, reply, { notice: outcome.notice, points: outcome.points });
  }
  const closesMatter = outcome.sent.state === "done";
  const consent = await consentToSendAlone(userId, email, to, loaded.recipientKnown);
  if (consent && learned.letsGo(to, outcome.reply)) {
    const reply = { to, subject: replySubject(email.subject), body: own(outcome.text) };
    const result = await sendAloneNow(userId, email, reply, consent, closesMatter);
    if (result === "moved") return settleSilently(userId, claimId);
    if (result === "sent") return tellSent(account, taken, { ...outcome, text: reply.body });
    if (result === "unconfirmed") return tellUnconfirmed(account, taken);
  }
  const notice = COPY[noticeLang].ready(deskName(email.from));
  return ready(
    account,
    taken,
    to,
    { text: own(outcome.forOwner), reply: outcome.reply, lang },
    { notice, points: [], closesMatter },
  );
}

async function ready(
  { userId, noticeLang }: Account,
  { email, claimId }: Taken,
  to: string,
  reply: { text: string; reply: string; lang: string },
  { notice, points, closesMatter }: { notice: string; points: string[]; closesMatter?: boolean },
): Promise<void> {
  // The readings took their time. Gmail not answering is no reason to hide the reply: it is
  // looked at again before it can be sent.
  if ((await conversationState(userId, email)) === "moved") return settleSilently(userId, claimId);
  const subject = replySubject(email.subject);
  const body = reply.text;
  await layReady(userId, {
    mark: {
      emailId: email.id,
      to,
      points,
      reply: reply.reply,
      text: body,
      lang: reply.lang,
      ...(closesMatter ? { closes: sendEmailPayloadHash({ to, subject, body }) } : {}),
    },
    subject,
    body,
    notice,
  });
  await giveNotice(userId, claimId, {
    title: COPY[noticeLang].readyTitle,
    message: notice,
    // Fixed sentences: who asks, and for what by its name. No value and no words of a mail.
    push: notice,
    // The owner sees the text and the points before the button, so the bell has none.
    link: APPROVALS_LINK,
    sourceEmailId: null,
  });
}

/** Only after the provider accepted it: what it did, whether the matter is over, and its text. */
async function tellSent(
  { userId, noticeLang }: Account,
  { email, claimId }: Taken,
  { sent, text }: Extract<Outcome, { kind: "alone" }>,
): Promise<void> {
  await giveNotice(userId, claimId, {
    title: COPY[noticeLang].sentTitle[sent.state],
    message: `${sent.text}\n\n${text}`,
    push: sent.text,
    link: mailOpenPath(email.id),
    sourceEmailId: null,
  });
  await closeOpenItems(userId, email, sent.state).catch((err) =>
    logDbFailure("[SUPPORT-REPLY] item not resolved", err, { ids: { userId, emailId: email.id } }),
  );
}

/**
 * The work on it ended before its notice. Where a send was tried, the reply may be out: the owner
 * is told so, and never that nobody has answered.
 */
async function tellCutOff(account: Account, mail: Pick<Taken, "claimId" | "email">): Promise<void> {
  const { userId } = account;
  if (await sendWasTried(userId, mail.email.gmailId)) return tellUnconfirmed(account, mail);
  await giveNotice(userId, mail.claimId, plainNotice(account, mail.email));
}

async function tellUnconfirmed(
  { userId, noticeLang }: Account,
  { email, claimId }: Pick<Taken, "claimId" | "email">,
): Promise<void> {
  const message = COPY[noticeLang].unconfirmed(deskName(email.from));
  await giveNotice(userId, claimId, {
    title: COPY[noticeLang].unconfirmedTitle,
    message,
    push: message,
    link: mailOpenPath(email.id),
    sourceEmailId: null,
  });
}

function heldNotice({ noticeLang }: Account, email: DeskEmail, message: string): Notice {
  // The bell may quote the mail to its owner; the phone's push service gets the plain sentence.
  const push = noticeFor(null, ["held"], { mail: newMail(email, ""), lang: noticeLang }) ?? message;
  return {
    title: COPY[noticeLang].heldTitle,
    message,
    push,
    link: mailOpenPath(email.id),
    sourceEmailId: email.id,
  };
}

const plainNotice = (account: Account, email: DeskEmail): Notice => {
  const mail = newMail(email, "");
  const message = noticeFor(null, ["no reading"], { mail, lang: account.noticeLang }) ?? "";
  return heldNotice(account, email, message);
};

/** Taken before a restart and never finished: the owner still gets the notice. */
async function noticeForCutOff(account: Account, now: Date): Promise<void> {
  const { userId } = account;
  for (const claim of await staleClaims(userId, now)) {
    const email = claim.sourceEmailId
      ? await prisma.emailMessage.findFirst({
          where: { id: claim.sourceEmailId, userId },
          select: SELECT,
        })
      : null;
    if (!email) await settleSilently(userId, claim.id);
    else await tellCutOff(account, { claimId: claim.id, email });
  }
}

/** Facts only: no text of a mail, no address, no name. */
function report(err: unknown, ids: { userId: string; emailId?: string }): void {
  logDbFailure("[SUPPORT-REPLY] failed", err, { ids });
  captureDbFailure("[SUPPORT-REPLY] failed", err, {
    tags: { scope: "support-reply" },
    extra: ids,
  });
}

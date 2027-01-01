import type {
  CustomerRepliesResponse,
  CustomerReply,
  CustomerReplyQuoteStatus,
  CustomerUndatedQuote,
  WebsiteFormSource,
} from "@klorn/contract";
import type { Prisma } from "@prisma/client";
import { type gmail_v1, google } from "googleapis";
import {
  customerReplyChineseOpenTo,
  customerReplyClosedLogOpenTo,
  customerReplyGmailDoneOpenTo,
  customerReplyOutlookOpenTo,
  quoteRequestFormsOpenTo,
} from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { stoppable } from "../handover/stop-signal.js";
import { isAutomatedSender } from "../judge/keyword-policy.js";
import { loadOwnAddresses } from "../pim/coattendance/coattendance-store.js";
import { namesDueHour } from "../pim/commitment-due.js";
import { Semaphore } from "../semaphore.js";
import { localDateKey, localDayUtcRange, localMinuteOfDay } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import { type ClosedBy, logCustomerReplyClosed } from "./customer-reply-closed-log.js";
import { QUOTE_SHORT_SEARCH_TERMS } from "./customer-reply-deadline.js";
import { extractEmailAddress, splitAddressList } from "./email-address.js";
import { resolveMailClient } from "./gmail.js";
import { quoteDeliveredBy, readQuoteMessage } from "./gmail-quote-delivery.js";
import { LastChecks } from "./last-check.js";
import { withBodies } from "./mail-text-cache.js";
import { priceRequestWordsOpen } from "./price-request-read.js";
import { priceRequestsRefused } from "./price-request-refused.js";
import { isImapFamily } from "./providers/error-semantics.js";
import { quoteBodyMailIds, quoteBodyMatch } from "./quote-body-scan.js";
import {
  isOldForModel,
  loadModelReads,
  modelReadAnswered,
  modelReadForm,
  modelReadRequest,
  modelReadRequestIds,
  modelReadSettled,
  modelReadsPending,
  modelReadsWanted,
  modelReadWaits,
  passOverForModel,
  queueModelReads,
  readCustomerRequestFor,
  rememberRequest,
} from "./quote-request-model-queue.js";
import { dropSettledMails, onPageShortlist, personalMails } from "./quote-request-unread.js";
import { keepQuoteSearchVerdicts, quoteSearchRules } from "./quote-search-verdict.js";
import { listSenderLabels } from "./sender-labels.js";
import { reportSentError } from "./sent-errors.js";
import type { SharedUserAccounts } from "./user-accounts.js";
import {
  isFormSender,
  isFromOwn,
  isMachine,
  isOwnEnquirySentBack,
  mayBeForm,
  ownAddressesIn,
} from "./website-form.js";
import {
  addressChoicesIn,
  type WebsiteForms,
  websiteFormSource,
  websiteForms,
} from "./website-form-reply.js";

interface CandidateDue {
  deadline: string;
  dueAt: string;
  /** Set only when the mail names no hour. */
  dueTimeKnown?: false;
  overdue: boolean;
}

interface Candidate {
  emailId: string;
  threadKey: string;
  gmailId: string;
  receivedAt: Date;
  from: string;
  /** Who an answer goes to: the sender, or the address a form's visitor typed. */
  sender: string;
  subject: string;
  reason: string;
  /** Null for a quote request without a readable or user-set deadline. */
  due: CandidateDue | null;
  /** The tracked request asks for a quote; only a delivered quote completes it. */
  quote: boolean;
  /**
   * A quote request the user scheduled (manual deadline) after today. It takes
   * part in choosing the thread's request, so an older request in the same
   * thread cannot resurface in its place, but it is never shown before its day.
   */
  deferred: boolean;
  /** When the user answered this mail through Klorn (reply-state.ts), if they did. */
  repliedAt: Date | null;
  /** Read as a request by the model only (quote-request-model-queue.ts). */
  byModel: boolean;
  /** Found by price-request-words.ts alone. */
  byWords: boolean;
}

interface Thread {
  /** Null for an IMAP or Outlook mail: those rows have no thread, so each is its own request. */
  threadId: string | null;
  inboxId: string | null;
  candidates: Candidate[];
}

const PAGE_SIZE = 25;
/** Most requests only the model read that Today adds beside its first page. */
export const MAX_MODEL_FINDS = 10;
/** One search for unread mail judges senders in pages of this many, and at most this many pages. */
const SEARCH_PAGE = 200;
const MAX_SEARCH_PAGES = 10;

/**
 * How far back Today looks for an unanswered customer request: mail received
 * in the last 90 days. An unanswered request older than that is stale for a
 * Today surface. Without a bound the shortlist matched quote words against the
 * body of every mail the user had (production 2026-12-22: mean 1.1 s, max 15 s,
 * holding a pooled connection); with it the (userId, receivedAt) index narrows
 * the scan first.
 */
export const CUSTOMER_REPLY_WINDOW_DAYS = 90;
const DAY_MS = 86_400_000;
/** Upper bound on single-message quote proof reads per Gmail thread. */
export const MAX_QUOTE_PROOFS_PER_THREAD = 3;

// Rows naming a quote at all. Whether one is really a (dated or undated)
// quote request is decided by classifyCustomerRequest, never by this shortlist.
// Bodies are matched apart from this query (quote-body-scan.ts).
const quoteMatches = (["snippet", "subject"] as const).map((field) => ({
  OR: QUOTE_SHORT_SEARCH_TERMS.map((term) => ({
    [field]: { contains: escapeLikePattern(term), mode: "insensitive" as const },
  })),
}));

const EXCLUDED_LABELS = ["SENT", "DRAFT", "SPAM", "TRASH"];

/** Mail with an unsubscribe header is bulk mail, never a customer request. */
const isBulkMail = (row: {
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
}) => Boolean(row.listUnsubscribeMailto || row.listUnsubscribeUrl);

/**
 * The same rule as isBulkMail (null and "" both mean no header), for the page
 * query: bulk mail is left out before the keyword match reads its body. In the
 * largest mailbox that is 4 of 5 rows, and reading their bodies is what made
 * the query slow.
 */
const NOT_BULK_MAIL = [
  { OR: [{ listUnsubscribeMailto: null }, { listUnsubscribeMailto: "" }] },
  { OR: [{ listUnsubscribeUrl: null }, { listUnsubscribeUrl: "" }] },
];

const address = (value: string) => extractEmailAddress(value).toLowerCase();
const headers = (mail: gmail_v1.Schema$Message | undefined, name: string) =>
  mail?.payload?.headers?.find((header) => header.name?.toLowerCase() === name)?.value ?? "";

interface ReplyContext {
  inboundAt: number;
  messageId: string;
  customer: ReadonlySet<string>;
}

function replyContext(
  candidate: Pick<Candidate, "sender" | "gmailId">,
  messages: readonly gmail_v1.Schema$Message[],
): ReplyContext | null {
  const inbound = messages.find((mail) => mail.id === candidate.gmailId);
  const inboundAt = Number(inbound?.internalDate);
  const messageId = headers(inbound, "message-id").trim();
  if (!messageId || !Number.isFinite(inboundAt) || inboundAt <= 0) return null;
  const replyTo = splitAddressList(headers(inbound, "reply-to")).map(address).filter(Boolean);
  return { inboundAt, messageId, customer: new Set([candidate.sender, ...replyTo]) };
}

function isCustomerReply(context: ReplyContext, mail: gmail_v1.Schema$Message): boolean {
  const autoSubmitted = headers(mail, "auto-submitted").split(";")[0]?.trim().toLowerCase();
  if (
    !mail.labelIds?.includes("SENT") ||
    mail.labelIds.includes("DRAFT") ||
    (autoSubmitted && autoSubmitted !== "no") ||
    !(Number(mail.internalDate) > context.inboundAt)
  )
    return false;
  const ancestry: readonly string[] =
    `${headers(mail, "in-reply-to")} ${headers(mail, "references")}`.match(/<[^<>]+>/g) ?? [];
  if (!ancestry.includes(context.messageId)) return false;
  return ["to", "cc", "bcc"].some((name) =>
    splitAddressList(headers(mail, name)).some((recipient) =>
      context.customer.has(address(recipient)),
    ),
  );
}

export function hasGmailCustomerReply(
  candidate: Pick<Candidate, "sender" | "gmailId">,
  messages: readonly gmail_v1.Schema$Message[],
): boolean {
  const context = replyContext(candidate, messages);
  return !!context && messages.some((mail) => isCustomerReply(context, mail));
}

/**
 * The connected mailboxes Today can check: null = the primary Google account,
 * else a linked id. `imap` holds every mailbox whose mail has no thread: the
 * IMAP family and, while CUSTOMER_REPLY_OUTLOOK_ENABLED is open to the user,
 * Outlook (its rows are stored without a thread id, and its Sent Items are not
 * read). Each of their mails is its own request.
 */
async function connectedInboxes(userId: string, shared?: SharedUserAccounts) {
  const outlook = customerReplyOutlookOpenTo(userId);
  const known = await shared;
  const [primary, accounts] = known
    ? [known.tokens.some(({ provider }) => provider === "google"), known.linked]
    : await Promise.all([
        prisma.userToken.findFirst({ where: { userId, provider: "google" }, select: { id: true } }),
        prisma.linkedInboxAccount.findMany({
          where: { userId },
          select: { id: true, provider: true },
        }),
      ]);
  // Always in the same order: what a search found out holds for these accounts.
  const linked = [...accounts].sort((a, b) => (a.id < b.id ? -1 : 1));
  return {
    gmail: [
      ...(primary ? [null] : []),
      ...linked.filter(({ provider }) => provider === "GOOGLE").map(({ id }) => id),
    ],
    imap: linked.filter(
      ({ provider }) => isImapFamily(provider) || (provider === "OUTLOOK" && outlook),
    ),
  };
}

/** One request per Gmail thread; an IMAP mail has no thread and stands alone. */
export function customerThreadKey(
  row: {
    id: string;
    linkedInboxAccountId: string | null;
    threadId: string | null;
  },
  /**
   * Gmail puts a form's mails in one thread when their subjects are alike, though
   * each is another visitor's: there every mail is a request of its own.
   */
  standsAlone = false,
) {
  return JSON.stringify(
    row.threadId && !standsAlone
      ? [row.linkedInboxAccountId, row.threadId]
      : [row.linkedInboxAccountId, null, row.id],
  );
}

type SenderLabels = Awaited<ReturnType<typeof listSenderLabels>>;

function labelIndex(labels: SenderLabels) {
  return new Map(labels.map((label) => [`${label.scope}:${label.value}`, label.category]));
}

const candidateSelect = {
  id: true,
  gmailId: true,
  threadId: true,
  linkedInboxAccountId: true,
  from: true,
  to: true,
  cc: true,
  subject: true,
  body: true,
  snippet: true,
  receivedAt: true,
  category: true,
  labels: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
  gmailQuoteManualDueAt: true,
  repliedAt: true,
} as const;

/** The same without the text, for reads on every refresh (mail-text-cache.ts). */
const { body: _text, ...candidateMeta } = candidateSelect;
const candidateMetaSelect = { ...candidateMeta, updatedAt: true } as const;

async function listCustomerMail(
  userId: string,
  now: Date,
  cursor?: string,
  accounts?: SharedUserAccounts,
) {
  const receivedSince = new Date(now.getTime() - CUSTOMER_REPLY_WINDOW_DAYS * DAY_MS);
  const [inboxes, labels, quoteIds] = await Promise.all([
    connectedInboxes(userId, accounts),
    listSenderLabels(userId),
    quoteBodyMailIds(userId, receivedSince, NOT_BULK_MAIL),
    // The model's finds come with the first page only. Kept in memory once read.
    cursor ? undefined : loadModelReads(userId),
  ]);
  const { gmail, imap } = inboxes;
  if (!gmail.length && !imap.length) return null;
  const byLabel = labelIndex(labels);
  const customerMatches = labels
    .filter((label) => label.category === "customer")
    .map((label) => ({
      from: {
        contains: escapeLikePattern(label.scope === "domain" ? `@${label.value}` : label.value),
        mode: "insensitive" as const,
      },
    }));
  const quoteBody = quoteIds ? { id: { in: quoteIds } } : quoteBodyMatch;
  const open = {
    userId,
    receivedAt: { gte: receivedSince },
    gmailCustomerReplyVerifiedAt: null,
    NOT: { labels: { hasSome: EXCLUDED_LABELS } },
    AND: [
      ...NOT_BULK_MAIL,
      {
        OR: [
          ...gmail.map((id) => ({ linkedInboxAccountId: id, threadId: { not: null } })),
          ...imap.map(({ id }) => ({ linkedInboxAccountId: id })),
        ],
      },
    ],
  };
  const reading = prisma.emailMessage
    .findMany({
      where: {
        ...open,
        AND: [
          ...open.AND,
          {
            OR: [
              { category: "customer" },
              ...customerMatches,
              { OR: [quoteBody, ...quoteMatches], NOT: { labels: { has: "CATEGORY_PROMOTIONS" } } },
            ],
          },
        ],
      },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      take: PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: candidateMetaSelect,
    })
    .then((found) => withBodies(userId, found));
  const [rows, modelFinds] = await Promise.all([
    reading,
    cursor ? [] : listModelFinds(userId, open),
  ]);
  const outlook = new Set(
    imap.filter(({ provider }) => provider === "OUTLOOK").map(({ id }) => id),
  );
  return { rows, modelFinds, byLabel, outlook, open };
}

type CustomerMail = NonNullable<Awaited<ReturnType<typeof listCustomerMail>>>;

/**
 * Requests the page query does not name or only the model read, beside the first
 * page and never inside its rows, so they cannot push out a request
 * classifyCustomerRequest reads.
 * No query while the flag is closed or nothing is remembered. Read beside the
 * page: enough of them that those also on the page can be left out after.
 */
async function listModelFinds(userId: string, open: Prisma.EmailMessageWhereInput) {
  const ids = modelReadRequestIds(userId);
  if (!ids.length) return [];
  const found = await prisma.emailMessage.findMany({
    where: { ...open, id: { in: ids } },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: MAX_MODEL_FINDS + PAGE_SIZE,
    select: candidateMetaSelect,
  });
  return withBodies(userId, found);
}

/** What tells whether a mail may be put to the model at all: no body, no preview. */
const senderSelect = {
  id: true,
  threadId: true,
  from: true,
  subject: true,
  receivedAt: true,
  category: true,
  labels: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
} as const;

/**
 * Finds mails written by a person that neither classifyCustomerRequest nor
 * the model has read as anything yet, newest first, and hands them to the
 * model. Runs after Today has answered; a failure costs nothing but the search.
 *
 * Their ids are remembered (quote-request-unread.ts), so with nothing new a
 * search sends no query beyond that scan's, and what it found out about a mail is
 * stored (quote-search-verdict.ts), so a start of the server does not repeat it.
 * Senders are judged before any body is fetched, and every mail that is not to be
 * asked about is passed over for the day: no number of them can hide a request
 * behind them, and a body is fetched again only when its read failed.
 */
async function findUnreadForModel(userId: string, mail: CustomerMail, timeZone: string) {
  const wanted = modelReadsWanted(userId);
  if (!wanted.all) return;
  const { open, byLabel } = mail;
  const formsOpen = quoteRequestFormsOpenTo(userId);
  // Not the Chinese reading: a mail it lists for its answer may ask for a quote
  // too, which only the model tells.
  const reader: Reader = { modelUser: undefined, chinese: false };
  const own = await loadOwnAddresses(userId);
  const { receivedAt: _window, ...openRules } = open;
  const rules = quoteSearchRules([
    openRules,
    [...byLabel].sort(([a], [b]) => (a < b ? -1 : 1)),
    [...own].sort(),
    timeZone,
    formsOpen,
    priceRequestWordsOpen(),
  ]);
  const unread = await personalMails(userId, {
    open,
    own,
    rules,
    answered: modelReadAnswered(userId),
    onRequests: (ids) => {
      for (const id of ids) rememberRequest(userId, id);
    },
  });
  const writtenAt = new Map(unread.map(({ id, updatedAt }) => [id, updatedAt]));
  let left = unread
    .filter((mail) => wanted.old > 0 || !isOldForModel(mail))
    .map(({ id }) => id)
    .filter((id) => !modelReadSettled(userId, id) && !modelReadWaits(userId, id));
  const orderBy = [{ receivedAt: "desc" as const }, { id: "desc" as const }];
  const toAsk: Parameters<typeof queueModelReads>[1][number][] = [];
  const mine = formsOpen ? own : new Set<string>();
  for (let page = 0; page < MAX_SEARCH_PAGES && left.length && toAsk.length < wanted.all; page++) {
    const ids = left.slice(0, SEARCH_PAGE);
    const senders = await prisma.emailMessage.findMany({
      where: { ...open, id: { in: ids } },
      orderBy,
      select: senderSelect,
    });
    const askable = senders.filter(
      (row) =>
        !row.labels.includes("CATEGORY_PROMOTIONS") &&
        // An automated sender is among these ids only where forms are read.
        requestSender({ ...row, body: null, snippet: null }, byLabel, formsOpen),
    );
    let oldLeft = wanted.old - toAsk.filter(isOldForModel).length;
    const batch = new Set(
      askable
        .filter((row) => !isOldForModel(row) || oldLeft-- > 0)
        .slice(0, wanted.all - toAsk.length)
        .map(({ id }) => id),
    );
    const rows = batch.size
      ? await prisma.emailMessage.findMany({
          where: { userId, id: { in: [...batch] } },
          orderBy,
          select: candidateSelect,
        })
      : [];
    // What may be a form's is asked about as one, also where Today lists it by
    // its words: only the model tells whom a reply is for.
    const maybe = new Set(
      rows.filter((row) => formsOpen && mayBeForm(row, mine)).map(({ id }) => id),
    );
    const refused = await priceRequestsRefused(userId, rows);
    const byRules = new Set<string>();
    const asked = rows.filter((row) => {
      if (maybe.has(row.id)) {
        // A copy of what the user typed into another company's form asks nothing of them.
        return requestSender(row, byLabel, true) !== null && !isOwnEnquirySentBack(row, mine);
      }
      if (!requestSender(row, byLabel)) return false;
      if (!readRequest(row, byLabel, timeZone, reader)) return true;
      // Only its words ask for a price and a stored answer says no: neither listed nor asked about.
      if (!readRequest(row, byLabel, timeZone, { ...reader, refused })) return false;
      // classifyCustomerRequest reads it, but the page query does not name it: no
      // model needed, only remembering that it is one.
      if (!onPageShortlist(row)) {
        rememberRequest(userId, row.id);
        byRules.add(row.id);
      }
      return false;
    });
    for (const row of asked) {
      const formOnly = isMachine(row.from) || isFromOwn(row.from, mine);
      toAsk.push({
        ...row,
        ...(maybe.has(row.id)
          ? { form: true as const, ownAddresses: ownAddressesIn(row, mine) }
          : {}),
        ...(formOnly ? { formOnly: true as const } : {}),
        ...(isFromOwn(row.from, mine) ? { fromOwn: true as const } : {}),
      });
    }
    // Settled: all but the mails now asked about and the senders past this
    // batch. An id the query left out is settled too: answered, moved or gone.
    const kept = new Set(asked.map(({ id }) => id));
    for (const { id } of askable) if (!batch.has(id)) kept.add(id);
    const settled = new Set(ids.filter((id) => !kept.has(id)));
    passOverForModel(userId, settled);
    const verdicts = [...settled].flatMap((id) => {
      const updatedAt = writtenAt.get(id);
      // Refused by a stored answer, which may still change: not for good.
      return updatedAt && !refused.has(id) ? [{ id, updatedAt, request: byRules.has(id) }] : [];
    });
    if (await keepQuoteSearchVerdicts(userId, rules, verdicts)) {
      dropSettledMails(
        userId,
        verdicts.map(({ id }) => id),
      );
    }
    left = left.filter((id) => !settled.has(id) && !batch.has(id));
    // Newest first: from here on only older mail is left, and its part of the day is used.
    if (askable.length && !batch.size) break;
  }
  queueModelReads(userId, toAsk);
}

function replySender(
  row: { from: string; category: string | null; labels: string[] },
  byLabel: ReadonlyMap<string, string>,
  isForm: boolean,
) {
  const sender = address(row.from);
  if (!sender || (isAutomatedSender(row.from) && !isForm)) return null;
  const domain = sender.split("@").at(-1);
  const label = byLabel.get(`sender:${sender}`) ?? byLabel.get(`domain:${domain}`);
  if (label && label !== "customer") return null;
  const quoteOnly = (label ?? row.category) !== "customer";
  if (quoteOnly && row.labels.includes("CATEGORY_PROMOTIONS")) return null;
  return { sender, quoteOnly };
}

/** Who reads a row besides classifyCustomerRequest. */
interface Reader {
  /** The user whose remembered model answers count; undefined: none do. */
  modelUser: string | undefined;
  /** Chinese deadlines are read (CUSTOMER_REPLY_CHINESE_ENABLED). */
  chinese: boolean;
  /** Mails whose words are not believed (price-request-refused.ts). */
  refused?: ReadonlySet<string>;
}

const readerFor = (userId: string, refused: ReadonlySet<string>, withModel = true): Reader => ({
  modelUser: withModel ? userId : undefined,
  chinese: customerReplyChineseOpenTo(userId),
  refused,
});

interface RequestRow {
  id: string;
  threadId: string | null;
  from: string;
  subject: string;
  body: string | null;
  snippet: string | null;
  receivedAt: Date;
  category: string | null;
  labels: string[];
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
}

/** Words a mass mailing carries in its text. */
const MASS_MAIL_TEXT = /unsubscribe|수신\s*거부|退订/i;

/**
 * What an inbound row asks of the user, or null when it is not a tracked
 * request. Undated quote requests never come from promotions. An IMAP row (no
 * thread) has no promotions label and often no stored unsubscribe header, so
 * there the text itself must not offer to unsubscribe, unless the sender is a
 * known customer.
 */
function requestSender(row: RequestRow, byLabel: ReadonlyMap<string, string>, isForm = false) {
  if (isBulkMail(row)) return null;
  if (row.labels.some((label) => EXCLUDED_LABELS.includes(label))) return null;
  const identity = replySender(row, byLabel, isForm);
  if (!identity) return null;
  if (!row.threadId && identity.quoteOnly && MASS_MAIL_TEXT.test(row.body ?? "")) return null;
  return identity;
}

/**
 * What the row asks for. Without a user, or with
 * QUOTE_REQUEST_MODEL_READ_ENABLED closed to them, classifyCustomerRequest
 * alone decides, except on a form's mail from an automated sender: order and
 * booking notices are laid out alike, so there only the model does.
 */
function readRequest(
  row: RequestRow,
  byLabel: ReadonlyMap<string, string>,
  timeZone: string,
  reader: Reader,
  forms?: WebsiteForms,
) {
  const isForm = forms?.has(row.id) === true;
  // While forms are read: what the user typed into another company's asks them nothing.
  if (forms?.mine && isOwnEnquirySentBack(row, forms.mine)) return null;
  const identity = requestSender(row, byLabel, isForm);
  if (!identity) return null;
  const { modelUser, chinese, refused } = reader;
  const request =
    isForm && isAutomatedSender(row.from)
      ? modelReadRequest(row, modelUser)
      : readCustomerRequestFor(
          row,
          row.receivedAt,
          timeZone,
          identity.quoteOnly,
          modelUser,
          chinese,
          refused?.has(row.id),
        );
  if (!request) return null;
  // A site's or a form tool's own summary ("Quote requests: 14") reads as a
  // request by its words. Where the model was asked about it, its no stands.
  if (
    request.kind === "undated" &&
    modelUser !== undefined &&
    isFormSender(row.from, new Set()) &&
    modelReadForm(modelUser, row.id)?.request === false
  ) {
    return null;
  }
  if (request.kind === "undated" && row.labels.includes("CATEGORY_PROMOTIONS")) return null;
  const quote = request.kind === "undated" || request.due.quote;
  return { identity, request, quote };
}

/** Newest mails read when asking whether a sender is a customer. */
const MAX_CUSTOMER_LOOK = 50;

/**
 * Whether the mails `where` names look like a customer's: the user labelled the
 * sender or domain so, a mail is sorted as a customer's, or one asks for a quote
 * or a reply as Today reads it. Klorn's own rows only, nothing is asked of the
 * mailbox or a model. For a warning, never for a decision.
 */
export async function looksLikeCustomer(
  userId: string,
  from: { address: string } | { domain: string },
  now = new Date(),
): Promise<boolean> {
  const where = {
    fromAddress:
      "address" in from ? from.address : { endsWith: escapeLikePattern(`@${from.domain}`) },
  };
  const receivedSince = new Date(now.getTime() - CUSTOMER_REPLY_WINDOW_DAYS * DAY_MS);
  const [labels, timeZone, rows] = await Promise.all([
    listSenderLabels(userId),
    getUserTimeZone(userId),
    prisma.emailMessage.findMany({
      where: { userId, receivedAt: { gte: receivedSince }, ...where },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      take: MAX_CUSTOMER_LOOK,
      select: candidateSelect,
    }),
  ]);
  const byLabel = labelIndex(labels);
  const reader = readerFor(userId, await priceRequestsRefused(userId, rows), false);
  return rows.some((row) => {
    const sender = address(row.from);
    const label =
      byLabel.get(`sender:${sender}`) ?? byLabel.get(`domain:${sender.split("@").at(-1)}`);
    if (label) return label === "customer";
    return row.category === "customer" || readRequest(row, byLabel, timeZone, reader) !== null;
  });
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** A user-set deadline as wall-clock text in the user's time zone ("2026-12-15 17:00"). */
function manualDeadlineLabel(dueAt: Date, timeZone: string) {
  const minute = localMinuteOfDay(dueAt, timeZone);
  return `${localDateKey(dueAt, timeZone)} ${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
}

/** The mail's own deadline. With no hour in it, it is overdue only once its day is over. */
function parsedDue(deadline: string, dueAt: Date, now: Date, timeZone: string): CandidateDue {
  const due = { deadline, dueAt: dueAt.toISOString() };
  if (namesDueHour(deadline)) return { ...due, overdue: dueAt < now };
  const { gte: today } = localDayUtcRange(now, timeZone);
  return { ...due, dueTimeKnown: false, overdue: dueAt < today };
}

type CandidateRow = CustomerMail["rows"][number];

/** Upper bound on a thread's mails read when the user closes it by hand, newest first. */
const MAX_DONE_THREAD_MAILS = 100;
/** Upper bound on rows read to find scheduled quotes outside the current page. */
const MAX_DEFERRED_LOOKUP = 50;

/**
 * The thread candidate for one row, or null when the row is not a tracked
 * request or carries a parsed deadline after today. A quote the user scheduled
 * after today is kept as a deferred candidate: the thread's request is chosen
 * first, and only then is date visibility applied.
 */
function toCandidate(
  row: CandidateRow,
  byLabel: ReadonlyMap<string, string>,
  timeZone: string,
  now: Date,
  end: Date,
  reader: Reader,
  forms?: WebsiteForms,
): Candidate | null {
  const form = forms?.get(row.id);
  const read = readRequest(row, byLabel, timeZone, reader, forms);
  if (!read) return null;
  const { identity, request, quote } = read;
  // A user-set deadline wins over the parsed one (or its absence) on quotes.
  const manual = quote ? row.gmailQuoteManualDueAt : null;
  let due: CandidateDue | null = null;
  let deferred = false;
  if (manual) {
    // Not yet due: it reappears on its due day, like a parsed deadline.
    deferred = manual >= end;
    due = {
      deadline: manualDeadlineLabel(manual, timeZone),
      dueAt: manual.toISOString(),
      overdue: manual < now,
    };
  } else if (request.kind === "dated") {
    if (request.due.dueAt >= end) return null;
    due = parsedDue(request.due.deadline, request.due.dueAt, now, timeZone);
  }
  return {
    emailId: row.id,
    threadKey: customerThreadKey(row, form !== undefined),
    gmailId: row.gmailId,
    receivedAt: row.receivedAt,
    from: row.from,
    sender: form?.typed ?? identity.sender,
    subject: row.subject,
    reason: request.kind === "dated" ? request.due.reason : request.reason,
    due,
    quote,
    deferred,
    repliedAt: row.repliedAt,
    byModel: "byModel" in request && request.byModel === true,
    byWords: "byWords" in request && request.byWords === true,
  };
}

/**
 * Quotes the user scheduled after today in the page's threads that hold an
 * undated request, read from rows outside this page. A scheduled quote sorts
 * before every undated request of its thread, so without it the page boundary
 * would decide whether an older (or newer) undated request resurfaces. The
 * page itself (receivedAt/id order, cursor) is unchanged.
 */
function deferredOutsidePage(
  userId: string,
  pageRows: readonly CandidateRow[],
  end: Date,
): Promise<CandidateRow[]> {
  // Every thread of the page, so that this need not wait until it is known
  // which of them hold an undated request.
  const targets = new Map(
    pageRows.flatMap(({ threadId, linkedInboxAccountId }) =>
      threadId === null
        ? []
        : [
            [
              JSON.stringify([linkedInboxAccountId, threadId]),
              { linkedInboxAccountId, threadId },
            ] as const,
          ],
    ),
  );
  if (!targets.size) return Promise.resolve([]);
  return prisma.emailMessage.findMany({
    where: {
      userId,
      id: { notIn: pageRows.map(({ id }) => id) },
      gmailQuoteManualDueAt: { gte: end },
      gmailCustomerReplyVerifiedAt: null,
      listUnsubscribeMailto: null,
      listUnsubscribeUrl: null,
      NOT: { labels: { hasSome: EXCLUDED_LABELS } },
      OR: [...targets.values()],
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: MAX_DEFERRED_LOOKUP,
    select: candidateSelect,
  });
}

async function findThreads(
  userId: string,
  now: Date,
  cursor: string | undefined,
  options: TodayCustomerRepliesOptions,
) {
  const [timeZone, page, ownAddresses] = await Promise.all([
    getUserTimeZone(userId),
    listCustomerMail(userId, now, cursor, options.accounts),
    quoteRequestFormsOpenTo(userId) ? loadOwnAddresses(userId, options.accounts) : undefined,
  ]);
  if (!page) {
    const none = new Set<string>();
    const sentAt = new Map<string, number>();
    return {
      page,
      timeZone,
      threads: [],
      nextCursor: null,
      outlook: none,
      forms: undefined,
      sentAt,
      pageRows: [],
    };
  }
  const { rows, byLabel, outlook } = page;
  // The model's finds come with the first page only, all of them.
  const modelUser = cursor ? undefined : userId;
  const { lt: end } = localDayUtcRange(now, timeZone);
  const threads = new Map<string, Thread>();
  const add = (row: CandidateRow) => {
    const candidate = toCandidate(row, byLabel, timeZone, now, end, reader, forms);
    if (!candidate) return;
    const thread = threads.get(candidate.threadKey) ?? {
      threadId: row.threadId,
      inboxId: row.linkedInboxAccountId,
      candidates: [],
    };
    thread.candidates.push(candidate);
    threads.set(candidate.threadKey, thread);
  };
  const pageRows = rows.slice(0, PAGE_SIZE);
  const onPage = new Set(pageRows.map(({ id }) => id));
  pageRows.push(...page.modelFinds.filter(({ id }) => !onPage.has(id)).slice(0, MAX_MODEL_FINDS));
  options.onPage?.(pageRows.map(({ id }) => id));
  const [forms, outside, sentAt, refused] = await Promise.all([
    websiteForms(userId, pageRows, ownAddresses),
    deferredOutsidePage(userId, pageRows, end),
    lastSentAt(userId, pageRows),
    priceRequestsRefused(userId, pageRows),
  ]);
  const reader = readerFor(userId, refused, !cursor);
  for (const row of pageRows) add(row);
  const undated = new Set(
    [...threads].flatMap(([key, { candidates }]) =>
      candidates.some(({ due }) => !due) ? [key] : [],
    ),
  );
  for (const row of outside) {
    // Only joins an undated request's thread on this page; never adds a new one.
    if (undated.has(customerThreadKey(row))) add(row);
  }
  return {
    page,
    timeZone,
    // A thread holding only scheduled quotes has nothing to show today and
    // needs no Gmail read.
    threads: [...threads.values()].filter(({ candidates }) =>
      candidates.some(({ deferred }) => !deferred),
    ),
    nextCursor: rows.length > PAGE_SIZE ? (rows[PAGE_SIZE - 1]?.id ?? null) : null,
    outlook,
    forms,
    sentAt,
    pageRows,
  };
}

const sentKey = (inboxId: string | null, threadId: string) => JSON.stringify([inboxId, threadId]);

/**
 * When the user last wrote in each of these Gmail threads, as far as the
 * database knows: sends through Klorn at once, others after the next Sent scan
 * (sent-messages.ts). A remembered check from before that is not used.
 */
async function lastSentAt(
  userId: string,
  rows: readonly CandidateRow[],
): Promise<Map<string, number>> {
  const threadIds = [...new Set(rows.flatMap(({ threadId }) => (threadId ? [threadId] : [])))];
  if (!threadIds.length) return new Map();
  const sent = await prisma.sentMessage.findMany({
    where: { userId, threadId: { in: threadIds } },
    select: { inbox: true, threadId: true, sentAt: true },
  });
  const last = new Map<string, number>();
  for (const { inbox, threadId, sentAt } of sent) {
    if (!threadId) continue;
    const key = sentKey(inbox === "primary" ? null : inbox, threadId);
    last.set(key, Math.max(last.get(key) ?? 0, +sentAt));
  }
  return last;
}

async function readGmailThread(
  userId: string,
  threadId: string,
  authForMailbox: ReturnType<typeof resolveMailClient>,
) {
  try {
    const auth = await authForMailbox;
    if (!auth) return null;
    const gmail = google.gmail({ version: "v1", auth });
    const response = await gmail.users.threads.get(
      {
        userId: "me",
        id: threadId,
        // Full format guarantees internalDate. The field mask excludes all
        // bodies, snippets, attachments and raw message bytes.
        format: "full",
        fields: "messages(id,labelIds,internalDate,payload(headers(name,value)))",
      },
      { timeout: 4_000 },
    );
    return { gmail, messages: response.data.messages ?? [] };
  } catch (err) {
    reportSentError("customer-replies.gmail-thread", err, userId);
    return null;
  }
}

async function readSentMessage(userId: string, gmail: gmail_v1.Gmail, id: string) {
  try {
    return (await readQuoteMessage(gmail, id)) ?? null;
  } catch (err) {
    reportSentError("customer-replies.gmail-quote", err, userId);
    return null;
  }
}

/** What proved the quote delivered, or that it is not, or cannot be told. */
type Proof = { deliveredBy: ClosedBy } | "notDelivered" | "unknown";

interface Outcome {
  answered: boolean;
  /** What closed it, when answered. */
  by?: ClosedBy;
  incomplete: boolean;
  quoteStatus?: CustomerReplyQuoteStatus;
}

/**
 * Checks one Gmail thread. Normal requests close on the first valid customer
 * reply. Quote requests (dated or undated) close only when a valid customer
 * reply is proven, from its fully fetched and re-verified message, to deliver
 * a quote.
 */
async function checkThread(
  userId: string,
  thread: Thread,
  read: Awaited<ReturnType<typeof readGmailThread>>,
  ordered: readonly Candidate[],
) {
  const outcomes = new Map<string, Outcome>();
  if (!read) {
    for (const candidate of ordered) {
      outcomes.set(candidate.emailId, {
        answered: false,
        incomplete: true,
        ...(candidate.quote ? { quoteStatus: "unverified" as const } : {}),
      });
    }
    return outcomes;
  }
  const { gmail, messages } = read;
  const fetched = new Map<string, Promise<gmail_v1.Schema$Message | null>>();
  let budget = MAX_QUOTE_PROOFS_PER_THREAD;

  const prove = async (context: ReplyContext, listed: gmail_v1.Schema$Message): Promise<Proof> => {
    const id = listed.id;
    if (!id) return "unknown";
    let pending = fetched.get(id);
    if (!pending) {
      if (budget <= 0) return "unknown";
      budget -= 1;
      pending = readSentMessage(userId, gmail, id);
      fetched.set(id, pending);
    }
    const message = await pending;
    if (
      !message ||
      message.id !== id ||
      message.threadId !== thread.threadId ||
      String(message.internalDate ?? "") !== String(listed.internalDate ?? "") ||
      !isCustomerReply(context, message)
    ) {
      return "unknown";
    }
    const by = quoteDeliveredBy(message, userId);
    return by ? { deliveredBy: `quote-${by}` } : "notDelivered";
  };

  for (const candidate of ordered) {
    const context = replyContext(candidate, messages);
    const replies = context ? messages.filter((mail) => isCustomerReply(context, mail)) : [];
    if (!candidate.quote || !context) {
      outcomes.set(candidate.emailId, {
        answered: replies.length > 0,
        by: "reply-in-gmail",
        incomplete: false,
      });
      continue;
    }
    if (!replies.length) {
      outcomes.set(candidate.emailId, { answered: false, incomplete: false });
      continue;
    }
    // Newest first: a later reply is the likeliest to carry the quote.
    const newest = [...replies].sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
    let unknown = false;
    let delivered: ClosedBy | undefined;
    for (const mail of newest) {
      const proof = await prove(context, mail);
      if (typeof proof === "object") {
        delivered = proof.deliveredBy;
        break;
      }
      if (proof === "unknown") unknown = true;
    }
    outcomes.set(
      candidate.emailId,
      delivered
        ? { answered: true, by: delivered, incomplete: false }
        : unknown
          ? { answered: false, incomplete: true, quoteStatus: "unverified" }
          : { answered: false, incomplete: false, quoteStatus: "awaitingQuote" },
    );
  }
  return outcomes;
}

/**
 * Which mails without a thread the user already answered through Klorn. There
 * is no thread to read, so the evidence is Klorn's own record.
 *
 * - IMAP: the mail is marked replied AND a mail the user sent or approved went
 *   to that customer from the same mailbox afterwards. An unattended reply
 *   does not count, as in Gmail.
 * - Outlook: the mail is marked replied. A send through Graph returns no
 *   message id, so no SentMessage row exists to match; and an unattended reply
 *   is refused for Outlook (providers/outlook.ts `sendEmail`), so the mark can
 *   only come from a reply the user sent or approved.
 *
 * A reply written in another app is not seen; the user closes that one
 * (setCustomerReplyDone).
 */
async function repliedThroughKlorn(
  userId: string,
  threads: readonly Thread[],
  outlook: ReadonlySet<string>,
) {
  const marked = threads
    .filter(({ threadId }) => threadId === null)
    .flatMap(({ inboxId, candidates }) => candidates.map((c) => ({ ...c, inboxId })))
    .filter(({ repliedAt }) => repliedAt !== null);
  const isOutlook = ({ inboxId }: { inboxId: string | null }) =>
    inboxId !== null && outlook.has(inboxId);
  const answered = new Set(marked.filter(isOutlook).map(({ emailId }) => emailId));
  const replied = marked.filter((mail) => !isOutlook(mail));
  if (!replied.length) return answered;
  const sent = await prisma.sentMessage.findMany({
    where: {
      userId,
      origin: { in: ["user", "approved"] },
      OR: replied.map(({ inboxId, sender, receivedAt }) => ({
        inbox: inboxId ?? "primary",
        sentAt: { gte: receivedAt },
        to: { contains: escapeLikePattern(sender), mode: "insensitive" as const },
      })),
    },
    select: { inbox: true, to: true, sentAt: true },
  });
  for (const { inboxId, sender, receivedAt, emailId } of replied) {
    const matched = sent.some(
      (mail) =>
        mail.inbox === inboxId &&
        mail.sentAt >= receivedAt &&
        splitAddressList(mail.to).map(address).includes(sender),
    );
    if (matched) answered.add(emailId);
  }
  return answered;
}

/**
 * One IMAP request. A plain request closes on the user's reply. Whether that
 * reply carried the quote is not recorded, so a quote request stays, marked
 * unverified, until the user closes it.
 */
function checkImapMail(ordered: readonly Candidate[], replied: ReadonlySet<string>) {
  return new Map<string, Outcome>(
    ordered.map(({ emailId, quote }) => [
      emailId,
      {
        answered: !quote && replied.has(emailId),
        by: "reply-in-klorn",
        incomplete: false,
        ...(quote && replied.has(emailId) ? { quoteStatus: "unverified" as const } : {}),
      },
    ]),
  );
}

/**
 * Thread order: dated requests first, earliest due (newest mail on a tie, as
 * before); then undated quote requests, newest mail first. A request only the
 * model read comes after every other one, so it never takes the thread's place.
 */
function compareCandidates(a: Candidate, b: Candidate) {
  if (a.byModel !== b.byModel) return a.byModel ? 1 : -1;
  if (a.due && b.due) {
    return (
      a.due.dueAt.localeCompare(b.due.dueAt) ||
      +b.receivedAt - +a.receivedAt ||
      a.emailId.localeCompare(b.emailId)
    );
  }
  if (a.due) return -1;
  if (b.due) return 1;
  return +b.receivedAt - +a.receivedAt || a.emailId.localeCompare(b.emailId);
}

export interface TodayCustomerRepliesOptions {
  /**
   * Remember requests Gmail proved answered (`gmailCustomerReplyVerifiedAt`) so
   * later pages skip them. On by default (the Today REST route). A read-only
   * caller (the MCP list_customer_replies tool) turns it off: the response is the
   * same, only the marker is not written, and an unusable Gmail token is left
   * as it is (no reconnect flag or notification) instead of being marked.
   */
  persistVerified?: boolean;
  /** The user's accounts, when the caller reads them anyway. */
  accounts?: SharedUserAccounts;
  /** Told the ids of the page's mails, before the slower checks. */
  onPage?: (mailIds: readonly string[]) => void;
  /** Told the ids of the mails this read found answered, before it returns. */
  onAnswered?: (mailIds: readonly string[]) => void;
}

/** What Today needs of one thread's check. */
interface ThreadCheck {
  outcomes: ReadonlyMap<string, Outcome>;
  /** The Reply-To header of a website form's mail, by mail id. */
  replyTo: ReadonlyMap<string, string>;
  /** Gmail could not be asked. */
  failed: boolean;
}

/**
 * The last check of each open thread. Asking Gmail about a page of threads takes
 * seconds, and every open screen asks for the list once a minute, so a list
 * shows the last answer and Gmail is asked behind it. An answer given in another
 * mail app can therefore stay on the list until the next refresh, no longer; one
 * given through Klorn is asked about at once.
 */
export const THREAD_CHECK_FRESH_MS = 30_000;
/** A day later the person waits for Gmail once more. */
export const THREAD_CHECK_MAX_AGE_MS = DAY_MS;
const threadChecks = new LastChecks<ThreadCheck>({
  name: "customer-reply-check",
  freshMs: THREAD_CHECK_FRESH_MS,
  maxAgeMs: THREAD_CHECK_MAX_AGE_MS,
  maxEntries: 5_000,
});
const threadCheckPrefix = (userId: string) => `${userId} `;

/** Drops what is remembered of a user whose data is wiped or whose account is deleted. */
export function forgetThreadChecks(userId: string): void {
  threadChecks.forget(threadCheckPrefix(userId));
}

/** Tests only: forget every check. */
export function resetThreadChecks(): void {
  threadChecks.forget("");
}

function answeredIn(outcomes: ReadonlyMap<string, Outcome>): Map<string, ClosedBy> {
  return new Map(
    [...outcomes].flatMap(([emailId, { answered, by }]) =>
      answered ? [[emailId, by ?? ("reply-in-gmail" as const)] as const] : [],
    ),
  );
}

/** Remembers requests Gmail proved answered, so later pages skip them. */
function closeAnswered(userId: string, answered: ReadonlyMap<string, ClosedBy>, at: Date) {
  return setClosed(
    userId,
    { userId, id: { in: [...answered.keys()] }, gmailCustomerReplyVerifiedAt: null },
    at,
    (id) => answered.get(id),
  );
}

const STARTED_AT = Date.now() - process.uptime() * 1000;

/** How many shown requests only their words found, and how many of those came in since the start. */
function logFoundByWords(
  userId: string,
  shown: readonly Candidate[],
  looked: readonly CandidateRow[],
): void {
  const found = shown.filter(({ byWords }) => byWords);
  if (!found.length) return;
  const since = (mails: ReadonlyArray<{ receivedAt: Date }>) =>
    mails.filter(({ receivedAt }) => +receivedAt >= STARTED_AT).length;
  console.log(
    `[customer-replies] words listed=${found.length} new=${since(found)} looked=${looked.length} lookedNew=${since(looked)} user=${userId}`,
  );
}

export async function todayCustomerReplies(
  userId: string,
  now = new Date(),
  cursor?: string,
  options: TodayCustomerRepliesOptions = {},
): Promise<CustomerRepliesResponse> {
  const { persistVerified = true } = options;
  const { page, pageRows, timeZone, threads, nextCursor, outlook, forms, sentAt } =
    await findThreads(userId, now, cursor, options);
  const gmailThreads = threads.filter(({ threadId }) => threadId !== null).length;
  const repliedImap = await repliedThroughKlorn(userId, threads, outlook);
  const gmailDone = customerReplyGmailDoneOpenTo(userId);
  const concurrency = new Semaphore(5);
  const mailboxAuth = new Map<string | null, ReturnType<typeof resolveMailClient>>();
  // The default path keeps its two-argument call; the read-only path must not
  // change the connection when a token turns out unusable.
  const resolveAuth = (inboxId: string | null) =>
    persistVerified
      ? resolveMailClient(userId, inboxId)
      : resolveMailClient(userId, inboxId, { markUnusable: false });
  // Several visitors' forms can share one Gmail thread: it is read once.
  const threadReads = new Map<string, ReturnType<typeof readGmailThread>>();
  let waited = 0;
  /** Asks Gmail about one thread. Nothing of the thread is kept but what Today shows. */
  const checkGmail = async (thread: Thread, threadId: string, ordered: readonly Candidate[]) => {
    const auth = mailboxAuth.get(thread.inboxId) ?? resolveAuth(thread.inboxId);
    mailboxAuth.set(thread.inboxId, auth);
    const readKey = JSON.stringify([thread.inboxId, threadId]);
    const reading = threadReads.get(readKey) ?? readGmailThread(userId, threadId, auth);
    threadReads.set(readKey, reading);
    const read = await reading;
    const outcomes = await checkThread(userId, thread, read, ordered);
    const replyTo = new Map(
      ordered.flatMap(({ emailId, gmailId }) => {
        const value = headers(
          read?.messages.find((mail) => mail.id === gmailId),
          "reply-to",
        );
        return forms?.has(emailId) && value ? [[emailId, value] as const] : [];
      }),
    );
    return { outcomes, replyTo, failed: read === null };
  };
  const gmailCheck = (thread: Thread, threadId: string, ordered: readonly Candidate[]) => {
    const key = `${threadCheckPrefix(userId)}${ordered[0].threadKey}`;
    const question = JSON.stringify(
      ordered.map((c) => [c.emailId, c.sender, c.quote, forms?.has(c.emailId) ?? false]),
    );
    const checkNow = (behind: boolean) => {
      if (!behind) waited += 1;
      return concurrency.run(() => checkGmail(thread, threadId, ordered));
    };
    // A read-only caller answers from Gmail itself, as it always did.
    if (!persistVerified) return threadChecks.start(key, { question, check: checkNow });
    return threadChecks.ask(key, {
      question,
      // The user wrote in it since: the last check cannot know.
      notBefore: Math.max(
        sentAt.get(sentKey(thread.inboxId, threadId)) ?? 0,
        ...ordered.map(({ repliedAt }) => (repliedAt ? +repliedAt : 0)),
      ),
      check: checkNow,
      usable: ({ failed }) => !failed,
      afterBehind: async ({ outcomes }) => {
        const closed = answeredIn(outcomes);
        if (closed.size) await closeAnswered(userId, closed, new Date());
      },
      onError: (err) => reportSentError("customer-replies.check-behind", err, userId),
    });
  };
  const checked = await Promise.all(
    threads.map(async (thread) => {
      const ordered = [...thread.candidates].sort(compareCandidates);
      const { outcomes, replyTo }: ThreadCheck =
        thread.threadId === null
          ? { outcomes: checkImapMail(ordered, repliedImap), replyTo: new Map(), failed: false }
          : await gmailCheck(thread, thread.threadId, ordered);
      const answered = answeredIn(outcomes);
      // One item per mailbox thread: the first open request in thread order,
      // chosen before date visibility (a scheduled quote hides the thread).
      const row = ordered.find(({ emailId }) => !answered.has(emailId));
      const form = row && forms?.get(row.emailId);
      return {
        incomplete: [...outcomes.values()].some(({ incomplete }) => incomplete),
        row,
        inboxId: thread.inboxId,
        // An IMAP mail always; a Gmail thread while its flag is open. A form's
        // mail always: a visitor is often called back, or written to afresh.
        canMarkDone: thread.threadId === null || gmailDone || form !== undefined,
        doneScope: thread.threadId === null || form ? undefined : ("thread" as const),
        websiteForm:
          row && form ? websiteFormSource(form, replyTo.get(row.emailId) ?? "") : undefined,
        quoteStatus: row ? outcomes.get(row.emailId)?.quoteStatus : undefined,
        answered,
      };
    }),
  );
  const listed = new Set(
    checked.flatMap(({ row, websiteForm }) => (row && !websiteForm ? [row.emailId] : [])),
  );
  const choices =
    forms?.mine &&
    addressChoicesIn(
      pageRows.filter(({ id }) => listed.has(id)),
      forms.mine,
    );
  // Counts only, no user or mail data: how many threads there are, and for how
  // many the person waited while Gmail was asked.
  console.log(`[customer-replies] gmail threads=${gmailThreads} waited=${waited}`);
  const answered = new Map(checked.flatMap((result) => [...result.answered]));
  options.onAnswered?.([...answered.keys()]);
  if (persistVerified && answered.size) await closeAnswered(userId, answered, now);
  // Asked before the search below marks itself as begun.
  const stillReading =
    page !== null && !cursor && quoteRequestFormsOpenTo(userId) && modelReadsPending(userId);
  if (page && persistVerified && !cursor && mayStartBackgroundWork()) {
    void track(
      "quote-search",
      stoppable(() => findUnreadForModel(userId, page, timeZone)),
    ).catch((err: unknown) => reportSentError("customer-replies.model-search", err, userId));
  }
  logFoundByWords(
    userId,
    checked.flatMap(({ row }) => (row && !row.deferred ? [row] : [])),
    pageRows,
  );
  const replies: CustomerReply[] = [];
  const undated: Array<{ item: CustomerUndatedQuote; receivedAt: Date }> = [];
  for (const result of checked) {
    const { row, inboxId, quoteStatus, canMarkDone, doneScope } = result;
    // A thread whose chosen request is scheduled after today shows nothing yet,
    // not an older or newer request of the same thread.
    if (!row || row.deferred) continue;
    const { emailId, threadKey, from, subject, reason, due } = row;
    const websiteForm = result.websiteForm ?? choices?.get(emailId);
    if (due) {
      replies.push({
        emailId,
        threadKey,
        from,
        subject,
        reason,
        deadline: due.deadline,
        dueAt: due.dueAt,
        ...(due.dueTimeKnown === false && { dueTimeKnown: false as const }),
        overdue: due.overdue,
        ...(quoteStatus ? { quoteStatus } : {}),
        ...(canMarkDone ? { canMarkDone, ...(doneScope ? { doneScope } : {}) } : {}),
        // The mailbox the thread was read from; null is the primary account.
        linkedInboxAccountId: inboxId,
        ...(websiteForm ? { websiteForm } : {}),
      });
      continue;
    }
    undated.push({
      item: {
        emailId,
        threadKey,
        from,
        subject,
        reason,
        ...(quoteStatus ? { quoteStatus } : {}),
        ...(canMarkDone ? { canMarkDone, ...(doneScope ? { doneScope } : {}) } : {}),
        linkedInboxAccountId: inboxId,
        ...(websiteForm ? { websiteForm } : {}),
      },
      receivedAt: row.receivedAt,
    });
  }
  replies.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.emailId.localeCompare(b.emailId));
  // Undated quote requests: the longest-waiting request first.
  const undatedQuotes = undated
    .sort((a, b) => +a.receivedAt - +b.receivedAt || a.item.emailId.localeCompare(b.item.emailId))
    .map(({ item }) => item);
  return {
    replies,
    ...(undatedQuotes.length ? { undatedQuotes } : {}),
    nextCursor,
    gmailCheckIncomplete: checked.some(({ incomplete }) => incomplete),
    ...(stillReading ? { stillReading } : {}),
  };
}

/**
 * Sets or clears the closed marker and, where CUSTOMER_REPLY_CLOSED_LOG_ENABLED
 * is open to the user, records why for every mail changed.
 */
async function setClosed(
  userId: string,
  where: Prisma.EmailMessageWhereInput,
  closedAt: Date | null,
  by: (emailId: string) => ClosedBy | undefined,
): Promise<{ count: number }> {
  const change = { where, data: { gmailCustomerReplyVerifiedAt: closedAt } };
  if (!customerReplyClosedLogOpenTo(userId)) return prisma.emailMessage.updateMany(change);
  const changed = await prisma.emailMessage.updateManyAndReturn({
    ...change,
    // Taking back what was never closed (or already taken back) reopens nothing.
    ...(closedAt
      ? {}
      : { where: { AND: [where, { gmailCustomerReplyVerifiedAt: { not: null } }] } }),
    select: { id: true },
  });
  await logCustomerReplyClosed(userId, changed, by);
  // The caller is told the same as with the log closed.
  if (!closedAt && !changed.length) return prisma.emailMessage.updateMany(change);
  return { count: changed.length };
}

/**
 * Sets the user's own deadline on one of their open inbound quote
 * requests. Returns false, without saying why, when the mail does not exist,
 * belongs to someone else, is no longer an open quote request from a still
 * connected mailbox, or changed underneath this call. Only
 * `gmailQuoteManualDueAt` is written; nothing is sent to the mail provider.
 */
export async function setQuoteManualDeadline(
  userId: string,
  emailId: string,
  dueAt: Date,
): Promise<boolean> {
  const row = await prisma.emailMessage.findFirst({
    where: {
      id: emailId,
      userId,
      gmailCustomerReplyVerifiedAt: null,
      listUnsubscribeMailto: null,
      listUnsubscribeUrl: null,
      NOT: { labels: { hasSome: EXCLUDED_LABELS } },
    },
    select: { ...candidateSelect, updatedAt: true },
  });
  if (!row) return false;
  const [inboxes, labels, timeZone] = await Promise.all([
    connectedInboxes(userId),
    listSenderLabels(userId),
    getUserTimeZone(userId),
  ]);
  const imap = inboxes.imap.find(({ id }) => id === row.linkedInboxAccountId);
  // A Gmail request is tracked by its thread; an IMAP mail has none.
  const gmail = row.threadId !== null && inboxes.gmail.includes(row.linkedInboxAccountId);
  if (!imap && !gmail) return false;
  await loadModelReads(userId);
  const forms = await websiteForms(userId, [row]);
  const reader = readerFor(userId, await priceRequestsRefused(userId, [row]));
  const read = readRequest(row, labelIndex(labels), timeZone, reader, forms);
  if (!read?.quote) return false;
  // Recheck ownership, mailbox and open state on the very row just read, and,
  // in the same statement, that the row's mailbox is still connected (the
  // primary Google token, or the same linked inbox).
  const { count } = await prisma.emailMessage.updateMany({
    where: {
      id: row.id,
      userId,
      user:
        row.linkedInboxAccountId === null
          ? { tokens: { some: { provider: "google" } } }
          : {
              linkedInboxAccounts: {
                some: { id: row.linkedInboxAccountId, provider: imap?.provider ?? "GOOGLE" },
              },
            },
      linkedInboxAccountId: row.linkedInboxAccountId,
      threadId: row.threadId,
      gmailId: row.gmailId,
      updatedAt: row.updatedAt,
      gmailCustomerReplyVerifiedAt: null,
      listUnsubscribeMailto: null,
      listUnsubscribeUrl: null,
      NOT: { labels: { hasSome: EXCLUDED_LABELS } },
    },
    data: { gmailQuoteManualDueAt: dueAt },
  });
  return count === 1;
}

/**
 * The user closes a request by hand (or takes that back). Only Klorn's own
 * marker (`gmailCustomerReplyVerifiedAt`) is written; nothing is read from or
 * sent to the mail provider. Returns false, without saying why, when the mail
 * does not exist, belongs to someone else, or is not in a connected mailbox
 * that can be closed by hand.
 *
 * - IMAP and Outlook: a mail has no thread and is its own request, so that one
 *   mail is marked, and only while Today counts it as an open request now (as
 *   for Gmail below). A reply written in another app cannot be seen there.
 * - Gmail (while CUSTOMER_REPLY_GMAIL_DONE_ENABLED is open to the user): the
 *   request is the thread, so every mail of that thread in that mailbox that
 *   Today counts as an open request now, received up to and including this
 *   one, is marked. Marking this mail alone would let an older request of the
 *   thread take its place. Not marked: a request that is not shown yet (its
 *   deadline is after today), which appears on its day, and a mail the
 *   customer sends after this one, which is judged as a new request, also when
 *   it reached Klorn before the user pressed the button. Taking it back clears
 *   exactly the mails that carry this mail's marker instant.
 * - A website form's mail (while QUOTE_REQUEST_FORMS_ENABLED is open to the
 *   user): that one mail, in any mailbox. Gmail may hold several visitors'
 *   forms in one thread.
 */
export async function setCustomerReplyDone(
  userId: string,
  emailId: string,
  done: boolean,
): Promise<boolean> {
  await loadModelReads(userId);
  const { gmail, imap } = await connectedInboxes(userId);
  if (imap.length) {
    const own = { id: emailId, userId, linkedInboxAccountId: { in: imap.map(({ id }) => id) } };
    if (!done) {
      const { count } = await setClosed(userId, own, null, () => "reopened");
      if (count === 1) return true;
    } else {
      const mail = await prisma.emailMessage.findFirst({
        where: own,
        select: { ...candidateSelect, gmailCustomerReplyVerifiedAt: true },
      });
      if (mail) {
        // Already closed: nothing to write.
        if (mail.gmailCustomerReplyVerifiedAt !== null) return true;
        // As for Gmail, only a request Today shows as open now can be closed:
        // not mail that is no customer request, nor one whose day has not come.
        const [labels, timeZone] = await Promise.all([
          listSenderLabels(userId),
          getUserTimeZone(userId),
        ]);
        const now = new Date();
        const { lt: end } = localDayUtcRange(now, timeZone);
        const forms = await websiteForms(userId, [mail]);
        const candidate = toCandidate(
          mail,
          labelIndex(labels),
          timeZone,
          now,
          end,
          readerFor(userId, await priceRequestsRefused(userId, [mail])),
          forms,
        );
        if (candidate === null || candidate.deferred) return false;
        const { count } = await setClosed(
          userId,
          { ...own, gmailCustomerReplyVerifiedAt: null },
          now,
          () => "by-hand",
        );
        return count === 1;
      }
    }
  }
  const gmailDone = customerReplyGmailDoneOpenTo(userId);
  if (!gmail.length || (!gmailDone && !quoteRequestFormsOpenTo(userId))) return false;
  const row = await prisma.emailMessage.findFirst({
    where: {
      id: emailId,
      userId,
      threadId: { not: null },
      // The mail's own mailbox must still be connected: null is the primary
      // Google account, anything else a linked Gmail inbox.
      OR: gmail.map((id) => ({ linkedInboxAccountId: id })),
    },
    select: {
      id: true,
      from: true,
      threadId: true,
      linkedInboxAccountId: true,
      receivedAt: true,
      gmailCustomerReplyVerifiedAt: true,
    },
  });
  if (!row) return false;
  // A form's mail is a request of its own, and closed as one.
  const isForm = (await websiteForms(userId, [row])).has(row.id);
  if (!gmailDone && !isForm) return false;
  const marker = row.gmailCustomerReplyVerifiedAt;
  // Already in the asked state: nothing to write.
  if (done === (marker !== null)) return true;
  // A Gmail thread id means something only inside its own mailbox.
  const thread = {
    userId,
    linkedInboxAccountId: row.linkedInboxAccountId,
    threadId: row.threadId,
    ...(isForm ? { id: row.id } : {}),
  };
  if (!done) {
    const { count } = await setClosed(
      userId,
      { ...thread, gmailCustomerReplyVerifiedAt: marker },
      null,
      () => "reopened",
    );
    return count > 0;
  }
  // Only what Today shows as open now is closed, as the automatic proof does.
  // A request of the same thread that is not shown yet (its deadline, read or
  // set by the user, is after today) keeps its place and appears on its day.
  const [mails, labels, timeZone] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { ...thread, receivedAt: { lte: row.receivedAt }, gmailCustomerReplyVerifiedAt: null },
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      take: MAX_DONE_THREAD_MAILS,
      select: candidateSelect,
    }),
    listSenderLabels(userId),
    getUserTimeZone(userId),
  ]);
  const now = new Date();
  const { lt: end } = localDayUtcRange(now, timeZone);
  const byLabel = labelIndex(labels);
  const reader = readerFor(userId, await priceRequestsRefused(userId, mails));
  const forms = await websiteForms(userId, mails);
  const open = mails
    .filter((mail) => {
      // Another visitor's form in the same Gmail thread stays open.
      if (forms.has(mail.id) !== isForm) return false;
      const candidate = toCandidate(mail, byLabel, timeZone, now, end, reader, forms);
      return candidate !== null && !candidate.deferred;
    })
    .map(({ id }) => id);
  // The mail asked about must itself be an open request now.
  if (!open.includes(emailId)) return false;
  const { count } = await setClosed(
    userId,
    { userId, id: { in: open }, gmailCustomerReplyVerifiedAt: null },
    now,
    () => "by-hand",
  );
  return count > 0;
}

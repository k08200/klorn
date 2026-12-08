import type { CustomerRepliesResponse, CustomerReply } from "@klorn/contract";
import { type gmail_v1, google } from "googleapis";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { isAutomatedSender } from "../judge/keyword-policy.js";
import { Semaphore } from "../semaphore.js";
import { localDayUtcRange } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import { customerReplyDeadline, QUOTE_SEARCH_TERMS } from "./customer-reply-deadline.js";
import { extractEmailAddress, splitAddressList } from "./email-address.js";
import { resolveMailClient } from "./gmail.js";
import { listSenderLabels } from "./sender-labels.js";
import { reportSentError } from "./sent-errors.js";

interface Candidate extends CustomerReply {
  gmailId: string;
  receivedAt: Date;
  sender: string;
}

interface Thread {
  threadId: string;
  inboxId: string | null;
  candidates: Candidate[];
}

const PAGE_SIZE = 25;

const quoteMatches = ["body", "snippet", "subject"].map((field) => {
  const contains = (term: string) => ({
    [field]: { contains: escapeLikePattern(term), mode: "insensitive" as const },
  });
  return {
    AND: [
      { OR: QUOTE_SEARCH_TERMS.map(contains) },
      { OR: ["by", "before", "later", "까지"].map(contains) },
    ],
  };
});

const address = (value: string) => extractEmailAddress(value).toLowerCase();
const headers = (mail: gmail_v1.Schema$Message | undefined, name: string) =>
  mail?.payload?.headers?.find((header) => header.name?.toLowerCase() === name)?.value ?? "";

export function hasGmailCustomerReply(
  candidate: Pick<Candidate, "sender" | "gmailId">,
  messages: readonly gmail_v1.Schema$Message[],
): boolean {
  const inbound = messages.find((mail) => mail.id === candidate.gmailId);
  const inboundAt = Number(inbound?.internalDate);
  const messageId = headers(inbound, "message-id").trim();
  if (!messageId || !Number.isFinite(inboundAt) || inboundAt <= 0) return false;
  const replyTo = splitAddressList(headers(inbound, "reply-to")).map(address).filter(Boolean);
  const customer = new Set([candidate.sender, ...replyTo]);
  return messages.some((mail) => {
    const autoSubmitted = headers(mail, "auto-submitted").split(";")[0]?.trim().toLowerCase();
    if (
      !mail.labelIds?.includes("SENT") ||
      mail.labelIds.includes("DRAFT") ||
      (autoSubmitted && autoSubmitted !== "no") ||
      !(Number(mail.internalDate) > inboundAt)
    )
      return false;
    const ancestry: readonly string[] =
      `${headers(mail, "in-reply-to")} ${headers(mail, "references")}`.match(/<[^<>]+>/g) ?? [];
    if (!ancestry.includes(messageId)) return false;
    return ["to", "cc", "bcc"].some((name) =>
      splitAddressList(headers(mail, name)).some((recipient) => customer.has(address(recipient))),
    );
  });
}

async function listCustomerMail(userId: string, cursor?: string) {
  const [primary, linked, labels] = await Promise.all([
    prisma.userToken.findFirst({ where: { userId, provider: "google" }, select: { id: true } }),
    prisma.linkedInboxAccount.findMany({
      where: { userId, provider: "GOOGLE" },
      select: { id: true },
    }),
    listSenderLabels(userId),
  ]);
  const inboxes = [
    ...(primary ? [{ linkedInboxAccountId: null }] : []),
    ...linked.map(({ id }) => ({ linkedInboxAccountId: id })),
  ];
  if (!inboxes.length) return null;
  const byLabel = new Map(labels.map((label) => [`${label.scope}:${label.value}`, label.category]));
  const customerMatches = labels
    .filter((label) => label.category === "customer")
    .map((label) => ({
      from: {
        contains: escapeLikePattern(label.scope === "domain" ? `@${label.value}` : label.value),
        mode: "insensitive" as const,
      },
    }));
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      threadId: { not: null },
      gmailCustomerReplyVerifiedAt: null,
      NOT: { labels: { hasSome: ["SENT", "DRAFT", "SPAM", "TRASH"] } },
      AND: [
        { OR: inboxes },
        {
          OR: [
            { category: "customer" },
            ...customerMatches,
            { OR: quoteMatches, NOT: { labels: { has: "CATEGORY_PROMOTIONS" } } },
          ],
        },
      ],
    },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: {
      id: true,
      gmailId: true,
      threadId: true,
      linkedInboxAccountId: true,
      from: true,
      subject: true,
      body: true,
      snippet: true,
      receivedAt: true,
      category: true,
      labels: true,
      listUnsubscribeMailto: true,
      listUnsubscribeUrl: true,
    },
  });
  return { rows, byLabel };
}

function replySender(
  row: { from: string; category: string | null; labels: string[] },
  byLabel: ReadonlyMap<string, string>,
) {
  const sender = address(row.from);
  if (!sender || isAutomatedSender(row.from)) return null;
  const domain = sender.split("@").at(-1);
  const label = byLabel.get(`sender:${sender}`) ?? byLabel.get(`domain:${domain}`);
  if (label && label !== "customer") return null;
  const quoteOnly = (label ?? row.category) !== "customer";
  if (quoteOnly && row.labels.includes("CATEGORY_PROMOTIONS")) return null;
  return { sender, quoteOnly };
}

async function findThreads(userId: string, timeZone: string, now: Date, cursor?: string) {
  const page = await listCustomerMail(userId, cursor);
  if (!page) return { threads: [], nextCursor: null };
  const { rows, byLabel } = page;
  const { lt: end } = localDayUtcRange(now, timeZone);
  const threads = new Map<string, Thread>();
  for (const row of rows.slice(0, PAGE_SIZE)) {
    if (!row.threadId || row.listUnsubscribeMailto || row.listUnsubscribeUrl) continue;
    const identity = replySender(row, byLabel);
    if (!identity) continue;
    const due = customerReplyDeadline(
      row.body || row.snippet || row.subject,
      row.receivedAt,
      timeZone,
      identity.quoteOnly,
    );
    if (!due || due.dueAt >= end) continue;
    const key = JSON.stringify([row.linkedInboxAccountId, row.threadId]);
    const thread = threads.get(key) ?? {
      threadId: row.threadId,
      inboxId: row.linkedInboxAccountId,
      candidates: [],
    };
    thread.candidates.push({
      emailId: row.id,
      threadKey: key,
      gmailId: row.gmailId,
      receivedAt: row.receivedAt,
      from: row.from,
      sender: identity.sender,
      subject: row.subject,
      reason: due.reason,
      deadline: due.deadline,
      dueAt: due.dueAt.toISOString(),
      overdue: due.dueAt < now,
    });
    threads.set(key, thread);
  }
  return {
    threads: [...threads.values()],
    nextCursor: rows.length > PAGE_SIZE ? (rows[PAGE_SIZE - 1]?.id ?? null) : null,
  };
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
    return response.data.messages ?? [];
  } catch (err) {
    reportSentError("customer-replies.gmail-thread", err, userId);
    return null;
  }
}

export async function todayCustomerReplies(
  userId: string,
  now = new Date(),
  cursor?: string,
): Promise<CustomerRepliesResponse> {
  const timeZone = await getUserTimeZone(userId);
  const { threads, nextCursor } = await findThreads(userId, timeZone, now, cursor);
  const concurrency = new Semaphore(5);
  const mailboxAuth = new Map<string | null, ReturnType<typeof resolveMailClient>>();
  const checked = await concurrency.all(
    threads.map((thread) => async () => {
      const auth = mailboxAuth.get(thread.inboxId) ?? resolveMailClient(userId, thread.inboxId);
      mailboxAuth.set(thread.inboxId, auth);
      const messages = await readGmailThread(userId, thread.threadId, auth);
      const oldest = [...thread.candidates].sort(
        (a, b) =>
          a.dueAt.localeCompare(b.dueAt) ||
          +b.receivedAt - +a.receivedAt ||
          a.emailId.localeCompare(b.emailId),
      );
      const answered = new Set(
        messages
          ? oldest
              .filter((candidate) => hasGmailCustomerReply(candidate, messages))
              .map(({ emailId }) => emailId)
          : [],
      );
      return {
        incomplete: messages === null,
        row: oldest.find(({ emailId }) => !answered.has(emailId)),
        answered,
      };
    }),
  );
  const answered = checked.flatMap((result) => [...result.answered]);
  if (answered.length) {
    await prisma.emailMessage.updateMany({
      where: { userId, id: { in: answered }, gmailCustomerReplyVerifiedAt: null },
      data: { gmailCustomerReplyVerifiedAt: now },
    });
  }
  const replies: CustomerReply[] = [];
  for (const { row } of checked) {
    if (!row) continue;
    const { emailId, threadKey, from, subject, reason, deadline, dueAt, overdue } = row;
    replies.push({ emailId, threadKey, from, subject, reason, deadline, dueAt, overdue });
  }
  replies.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.emailId.localeCompare(b.emailId));
  return {
    replies,
    nextCursor,
    gmailCheckIncomplete: checked.some(({ incomplete }) => incomplete),
  };
}

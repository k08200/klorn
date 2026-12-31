/**
 * The conversation a desk's mail belongs to, as the rules want it: both sides from the live
 * Gmail thread of the account the mail came to, and the other mails that may speak for or
 * against an answer (a receipt, a bank mail, the next parcel).
 *
 * Live, because the local copy holds received mail only: what the owner wrote stands nowhere
 * else, and "asked twice already" and "answered already" are counted there. Whatever cannot be
 * read whole is not answered: a missing mail could be the one that changes everything.
 */

import type { gmail_v1 } from "googleapis";
import { google } from "googleapis";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { extractEmailAddress, splitAddressList } from "../mail/email-address.js";
import { coercePlainBody } from "../mail/email-text.js";
import { resolveMailClient } from "../mail/gmail.js";
import { composedText, QUOTE_MESSAGE_FIELDS } from "../mail/gmail-quote-delivery.js";
import { logDbFailure } from "../report-db-failure.js";
import { localDateKey } from "../time-zone.js";
import { stripUntrusted } from "../untrusted.js";
import type { ThreadMail } from "./rules.js";

const THREAD_TIMEOUT_MS = 8_000;
const STATE_TIMEOUT_MS = 4_000;
/** More than this is read by nobody here: the owner gets the notice. */
export const MAX_THREAD_MAILS = 25;
export const MAX_MAIL_CHARS = 6_000;
const MAX_FROM_CHARS = 200;
const MAX_OTHER_MAILS = 8;
const MAX_OTHER_CHARS = 4_000;
const MAX_SEARCH_WORDS = 12;
/** How far back a receipt that belongs to the matter is looked for. */
const OTHER_WINDOW_MS = 365 * 86_400_000;
/** Not part of the conversation: what is not sent yet, and what was thrown away. */
const NOT_THERE = new Set(["DRAFT", "TRASH", "SPAM"]);

/** The mail as stored, with what the answer needs of it. */
export interface DeskEmail {
  id: string;
  gmailId: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
  from: string;
  subject: string;
  receivedAt: Date;
  dmarcPass: boolean | null;
  autoResponseHeaders: unknown;
  listUnsubscribeUrl: string | null;
  listUnsubscribeMailto: string | null;
}

export type Loaded =
  | {
      kind: "ok";
      /** The words of the new mail, without what it quotes. */
      body: string;
      mails: ThreadMail[];
      /** The sender wrote or was written to in this conversation before. */
      recipientKnown: boolean;
    }
  /** The owner wrote nothing here: no mail of this feature. */
  | { kind: "not-ours" }
  /** Something newer stands in the conversation. */
  | { kind: "moved" }
  /** It cannot be read whole: too long, without words, or with a file that may hold the answer. */
  | { kind: "unreadable" }
  /** Gmail did not answer: try again later. */
  | { kind: "unavailable" };

type Message = gmail_v1.Schema$Message;

async function readThread(
  userId: string,
  email: Pick<DeskEmail, "threadId" | "linkedInboxAccountId" | "id">,
  fields: string,
  timeout: number,
): Promise<Message[] | null> {
  if (!email.threadId) return null;
  try {
    // The account the mail came to, never the primary one in its place.
    const auth = await resolveMailClient(userId, email.linkedInboxAccountId);
    if (!auth) return null;
    const gmail = google.gmail({ version: "v1", auth });
    const response = await gmail.users.threads.get(
      { userId: "me", id: email.threadId, format: "full", fields: `messages(${fields})` },
      { timeout },
    );
    return (response.data.messages ?? [])
      .filter((m) => !(m.labelIds ?? []).some((label) => NOT_THERE.has(label)))
      .sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  } catch (err) {
    // Class and status only: the provider's text can quote the mail.
    logDbFailure("[SUPPORT-REPLY] conversation read failed", err, {
      ids: { userId, emailId: email.id },
    });
    return null;
  }
}

export type ConversationState = "current" | "moved" | "unknown";

/**
 * Is this mail still the last word of its conversation? "moved": the desk wrote again, or the
 * owner answered, here, on the phone or anywhere else. A reply of the owner's that waits out its
 * undo time counts too, and so does another prepared one they approved. Asked right before every
 * send (approval and alone).
 */
export async function conversationState(
  userId: string,
  email: Pick<DeskEmail, "id" | "gmailId" | "threadId" | "linkedInboxAccountId">,
  /** The approved reply that asks: its own row in the outbox is no other answer. */
  askedFor?: string,
): Promise<ConversationState> {
  const messages = await readThread(userId, email, "id,labelIds,internalDate", STATE_TIMEOUT_MS);
  if (!messages) return "unknown";
  if (messages.at(-1)?.id !== email.gmailId) return "moved";
  // Either id may name the answered mail.
  const names = [email.id, email.gmailId];
  const answers = (column: "payload" | "toolArgs", key: string) =>
    names.map((name) => ({ [column]: { path: [key], equals: name } }));
  const [held, approved] = await Promise.all([
    prisma.heldSend.findFirst({
      where: {
        userId,
        status: { in: ["HELD", "SENDING"] },
        OR: [...answers("payload", "emailId"), ...answers("payload", "originalEmailId")],
      },
      select: { id: true },
    }),
    prisma.actionOutbox.findFirst({
      where: {
        userId,
        status: { in: ["QUEUED", "IN_PROGRESS"] },
        toolName: "send_email",
        ...(askedFor ? { pendingActionId: { not: askedFor } } : {}),
        OR: answers("toolArgs", "in_reply_to_email_id"),
      },
      select: { id: true },
    }),
  ]);
  return held || approved ? "moved" : "current";
}

const headerOf = (message: Message, name: string) =>
  message.payload?.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? "";

/** A file beside the text. A picture that the body shows (a logo) is none. */
function carriesFile(part: gmail_v1.Schema$MessagePart | undefined): boolean {
  if (!part) return false;
  const named = Boolean(part.filename);
  const shown =
    /^image\//i.test(part.mimeType ?? "") &&
    (part.headers ?? []).some((h) => h.name?.toLowerCase() === "content-id");
  return (named && !shown) || (part.parts ?? []).some(carriesFile);
}

/** A From line stands outside the wrapped text of a prompt: one short line without tags. */
const oneLine = (from: string) =>
  stripUntrusted(from).replace(/\s+/g, " ").trim().slice(0, MAX_FROM_CHARS);

export async function loadConversation(
  userId: string,
  email: DeskEmail,
  timeZone: string,
  now: Date,
): Promise<Loaded> {
  const messages = await readThread(userId, email, QUOTE_MESSAGE_FIELDS, THREAD_TIMEOUT_MS);
  if (!messages) return { kind: "unavailable" };
  const isOut = (m: Message) => (m.labelIds ?? []).includes("SENT");
  if (!messages.some(isOut)) return { kind: "not-ours" };
  const last = messages.at(-1);
  if (last?.id !== email.gmailId || isOut(last)) return { kind: "moved" };
  if (messages.length > MAX_THREAD_MAILS) return { kind: "unreadable" };

  if (messages.some((m) => !isOut(m) && carriesFile(m.payload))) return { kind: "unreadable" };

  const sender = extractEmailAddress(email.from);
  const texts = messages.map((m) => composedText(m));
  const body = texts.at(-1) ?? "";
  if (!body || texts.some((text) => text.length > MAX_MAIL_CHARS)) return { kind: "unreadable" };

  const earlier = messages.slice(0, -1).map((m, i) => ({
    ms: Number(m.internalDate ?? 0),
    dir: isOut(m) ? ("out" as const) : ("in" as const),
    from: oneLine(headerOf(m, "from")),
    text: texts[i] ?? "",
  }));
  const recipientKnown = messages
    .slice(0, -1)
    .some((m) =>
      isOut(m)
        ? ["to", "cc"].some((name) =>
            splitAddressList(headerOf(m, name)).map(extractEmailAddress).includes(sender),
          )
        : extractEmailAddress(headerOf(m, "from")) === sender,
    );

  const others = await otherMails(userId, email, [...texts, email.subject].join("\n"), now);
  if (!others) return { kind: "unavailable" };
  const mails = [...earlier, ...others]
    // The owner's own mail without words (only a file) still counts as one time written.
    .map((m) => ({ ...m, text: m.text || "(no text)" }))
    .sort((a, b) => a.ms - b.ms)
    .map(({ ms, dir, from, text }, i) => ({
      id: `t${i + 1}`,
      at: localDateKey(new Date(ms), timeZone),
      dir,
      from,
      text,
    }));
  return { kind: "ok", body, mails, recipientKnown };
}

/** Order numbers and amounts as they may be written in a receipt; bare years say nothing. */
export function searchWords(text: string): string[] {
  const words = new Set<string>();
  for (const [word] of text.matchAll(/[A-Z]{0,6}-?\d[\d,-]{2,24}\d|\d{4,}/gi)) {
    if (/^(?:19|20)\d{2}(?:-\d{2}){0,2}$/.test(word)) continue;
    words.add(word);
    const digits = word.replace(/,/g, "");
    if (/^\d{4,9}$/.test(digits)) words.add(digits).add(Number(digits).toLocaleString("en-US"));
  }
  return [...words].filter((word) => word.length >= 4).slice(0, MAX_SEARCH_WORDS);
}

/** Null when they could not be read: then nobody knows what speaks against an answer. */
async function otherMails(userId: string, email: DeskEmail, text: string, now: Date) {
  const domain = extractEmailAddress(email.from).split("@")[1] ?? "";
  try {
    const rows = await prisma.emailMessage.findMany({
      where: {
        userId,
        receivedAt: { gte: new Date(now.getTime() - OTHER_WINDOW_MS), lte: now },
        id: { not: email.id },
        AND: [
          { OR: [{ threadId: null }, { threadId: { not: email.threadId } }] },
          {
            OR: [
              ...(domain ? [{ from: { contains: escapeLikePattern(`@${domain}`) } }] : []),
              ...searchWords(text).flatMap((word) => [
                { subject: { contains: escapeLikePattern(word) } },
                { body: { contains: escapeLikePattern(word) } },
              ]),
            ],
          },
        ],
      },
      orderBy: { receivedAt: "desc" },
      take: MAX_OTHER_MAILS,
      select: { from: true, subject: true, body: true, snippet: true, receivedAt: true },
    });
    return rows.map((row) => ({
      ms: row.receivedAt.getTime(),
      dir: "other" as const,
      // Its display name is anybody's to write, and no rule reads it: the address is enough.
      from: extractEmailAddress(row.from),
      text: `${row.subject}\n${coercePlainBody(row.body, null) ?? row.snippet ?? ""}`
        .trim()
        .slice(0, MAX_OTHER_CHARS),
    }));
  } catch (err) {
    logDbFailure("[SUPPORT-REPLY] other mails read failed", err, {
      ids: { userId, emailId: email.id },
    });
    return null;
  }
}

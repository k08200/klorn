/**
 * Search the local mirror (EmailMessage rows) for the mailboxes Klorn cannot
 * search live — IMAP (Naver, iCloud, presets), Outlook and the Klorn address —
 * with the same Gmail-style query the assistant writes for Gmail accounts, so
 * one `list_emails` call covers every connected inbox.
 *
 * Only the common operators are understood (from:, to:, cc:, subject:, in:,
 * is:unread/read, newer_than:, older_than:, after:, before:, free words and
 * "quoted phrases"); anything else is reported back as ignored instead of
 * silently matching nothing. The mirror holds INBOX mail only, so `in:sent`
 * yields no rows for these accounts (the caller says so per account).
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";

export type MailFolder = "inbox" | "sent" | "any";

export interface ParsedMailQuery {
  from: string[];
  to: string[];
  subject: string[];
  /** Free words/phrases, matched against subject, sender, snippet and body. */
  text: string[];
  /** True when the free words were joined with OR. */
  anyText: boolean;
  folder: MailFolder;
  unread?: boolean;
  after?: Date;
  before?: Date;
  /** Operators this parser doesn't understand (left out of the filter). */
  ignored: string[];
}

const MAX_TERMS = 12;
const MAX_TERM_CHARS = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Split on whitespace, keeping "quoted phrases" (and op:"quoted values") whole. */
function tokenize(query: string): string[] {
  const tokens: string[] = [];
  const re = /(\S*?)"([^"]*)"|(\S+)/g;
  for (const m of query.matchAll(re)) {
    if (m[3] !== undefined) tokens.push(m[3]);
    else tokens.push(`${m[1] ?? ""}${m[2] ?? ""}`);
    if (tokens.length >= MAX_TERMS * 2) break;
  }
  return tokens.map((t) => t.slice(0, MAX_TERM_CHARS)).filter(Boolean);
}

/** "7d" / "2m" / "1y" / "12h" → ms; null when malformed. */
function relativeSpanMs(value: string): number | null {
  const m = /^(\d{1,4})([hdmy])$/i.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "d").toLowerCase();
  const perUnit =
    unit === "h" ? DAY_MS / 24 : unit === "d" ? DAY_MS : unit === "m" ? 30 * DAY_MS : 365 * DAY_MS;
  return n * perUnit;
}

/** Gmail's after:/before: date forms: 2026/12/01, 2026-12-01, or epoch seconds. */
function absoluteDate(value: string): Date | null {
  if (/^\d{9,11}$/.test(value)) return new Date(Number(value) * 1000);
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

function folderOf(value: string): MailFolder | null {
  const v = value.toLowerCase();
  if (v === "inbox") return "inbox";
  if (v === "sent") return "sent";
  if (v === "anywhere" || v === "all" || v === "everything") return "any";
  return null;
}

export function parseMailQuery(query: string | undefined, now: Date = new Date()): ParsedMailQuery {
  const parsed: ParsedMailQuery = {
    from: [],
    to: [],
    subject: [],
    text: [],
    anyText: false,
    folder: "inbox",
    ignored: [],
  };
  const q = query?.trim();
  if (!q) return parsed;
  // A query is a search: Gmail searches every folder but spam/trash unless told
  // otherwise, and so does this (the mirror is inbox-only, so "any" = inbox).
  parsed.folder = "any";

  for (const token of tokenize(q)) {
    if (token === "OR" || token === "|") {
      parsed.anyText = true;
      continue;
    }
    const colon = token.indexOf(":");
    const op = colon > 0 ? token.slice(0, colon).toLowerCase() : "";
    const value = colon > 0 ? token.slice(colon + 1) : token;
    if (!op || !value) {
      if (token.replace(/^[-+]/, "")) parsed.text.push(token.replace(/^\+/, ""));
      continue;
    }
    switch (op) {
      case "from":
        parsed.from.push(value);
        break;
      case "to":
      case "cc":
      case "deliveredto":
        parsed.to.push(value);
        break;
      case "subject":
        parsed.subject.push(value);
        break;
      case "in":
      case "label": {
        const folder = folderOf(value);
        if (folder) parsed.folder = folder;
        else parsed.ignored.push(token);
        break;
      }
      case "is":
        if (value.toLowerCase() === "unread") parsed.unread = true;
        else if (value.toLowerCase() === "read") parsed.unread = false;
        else parsed.ignored.push(token);
        break;
      case "newer_than":
      case "older_than": {
        const span = relativeSpanMs(value);
        if (span === null) {
          parsed.ignored.push(token);
          break;
        }
        const at = new Date(now.getTime() - span);
        if (op === "newer_than") parsed.after = at;
        else parsed.before = at;
        break;
      }
      case "after":
      case "before":
      case "newer":
      case "older": {
        const date = absoluteDate(value);
        if (!date) {
          parsed.ignored.push(token);
          break;
        }
        if (op === "after" || op === "newer") parsed.after = date;
        else parsed.before = date;
        break;
      }
      default:
        // http://x.com, "re:" in a phrase, … — a colon that isn't an operator we
        // know: keep it as text when it looks like a URL/word, else report it.
        if (/^https?$/i.test(op)) parsed.text.push(token);
        else parsed.ignored.push(token);
    }
  }
  parsed.from = parsed.from.slice(0, MAX_TERMS);
  parsed.to = parsed.to.slice(0, MAX_TERMS);
  parsed.subject = parsed.subject.slice(0, MAX_TERMS);
  parsed.text = parsed.text.slice(0, MAX_TERMS);
  return parsed;
}

// Prisma sends `contains` to Postgres as ILIKE: escape the term so a "_" or "%"
// the model writes (an address like first_last@x.com) matches itself only.
const insensitive = (value: string) => ({
  contains: escapeLikePattern(value),
  mode: "insensitive" as const,
});

/** The Prisma filter for a parsed query (account scoping is the caller's). */
export function localQueryWhere(parsed: ParsedMailQuery): Prisma.EmailMessageWhereInput[] {
  const and: Prisma.EmailMessageWhereInput[] = [];
  for (const v of parsed.from) and.push({ from: insensitive(v) });
  for (const v of parsed.to) and.push({ OR: [{ to: insensitive(v) }, { cc: insensitive(v) }] });
  for (const v of parsed.subject) and.push({ subject: insensitive(v) });
  const textClauses = parsed.text.map((v) =>
    v.startsWith("-") && v.length > 1
      ? {
          NOT: {
            OR: [{ subject: insensitive(v.slice(1)) }, { body: insensitive(v.slice(1)) }],
          },
        }
      : {
          OR: [
            { subject: insensitive(v) },
            { from: insensitive(v) },
            { snippet: insensitive(v) },
            { body: insensitive(v) },
          ],
        },
  );
  if (textClauses.length > 0) {
    if (parsed.anyText) and.push({ OR: textClauses });
    else and.push(...textClauses);
  }
  if (parsed.unread !== undefined) and.push({ isRead: !parsed.unread });
  if (parsed.after) and.push({ receivedAt: { gte: parsed.after } });
  if (parsed.before) and.push({ receivedAt: { lt: parsed.before } });
  return and;
}

export const LOCAL_SEARCH_SELECT = {
  id: true,
  gmailId: true,
  threadId: true,
  linkedInboxAccountId: true,
  from: true,
  to: true,
  subject: true,
  snippet: true,
  labels: true,
  isRead: true,
  receivedAt: true,
} satisfies Prisma.EmailMessageSelect;

export type LocalSearchRow = Prisma.EmailMessageGetPayload<{ select: typeof LOCAL_SEARCH_SELECT }>;

/** Newest-first mirror rows of ONE linked mailbox that match `parsed`. */
export function searchLocalMail(
  userId: string,
  linkedInboxAccountId: string,
  parsed: ParsedMailQuery,
  take: number,
): Promise<LocalSearchRow[]> {
  if (parsed.folder === "sent") return Promise.resolve([]);
  return prisma.emailMessage.findMany({
    where: { userId, linkedInboxAccountId, AND: localQueryWhere(parsed) },
    orderBy: { receivedAt: "desc" },
    take,
    select: LOCAL_SEARCH_SELECT,
  });
}

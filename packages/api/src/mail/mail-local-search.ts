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
 *
 * The Mail list's search box (GET /api/email?q=, MAIL_V3, mail.md §12 A4)
 * reuses this parser with `{ listOperators: true }`, which also understands
 * `account:` (an address, the user's own label for it, or "primary"),
 * `has:attachment` and `lane:` (push / meeting / queue / info / silent).
 * Without the option those three stay ignored-and-reported, exactly as before,
 * so the assistant's `list_emails` reads queries the way it always did.
 */

import type { LiveTier } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { escapeLikePattern, likeContainsPattern } from "../db-like.js";
import { lanesSql } from "../judge/email-lanes.js";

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
  /** `account:` values, as typed (list operators only; resolved by the caller). */
  accounts: string[];
  /** `has:attachment` (list operators only). */
  hasAttachment?: boolean;
  /** `lane:` values (list operators only); several are OR-ed. */
  lanes: LiveTier[];
  /** Operators this parser doesn't understand (left out of the filter). */
  ignored: string[];
}

export interface ParseMailQueryOptions {
  /** Also read `account:`, `has:attachment` and `lane:` (the Mail list's search). */
  listOperators?: boolean;
}

const LANE_OPERATOR_VALUES: ReadonlyMap<string, LiveTier> = new Map([
  ["push", "PUSH"],
  ["meeting", "MEETING"],
  ["queue", "QUEUE"],
  ["info", "INFO"],
  ["silent", "SILENT"],
]);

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

export function parseMailQuery(
  query: string | undefined,
  now: Date = new Date(),
  options: ParseMailQueryOptions = {},
): ParsedMailQuery {
  const parsed: ParsedMailQuery = {
    from: [],
    to: [],
    subject: [],
    text: [],
    anyText: false,
    folder: "inbox",
    accounts: [],
    lanes: [],
    ignored: [],
  };
  const listOps = options.listOperators === true;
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
      case "account":
        if (listOps) parsed.accounts.push(value);
        else parsed.ignored.push(token);
        break;
      case "has":
        if (listOps && /^attachments?$/i.test(value)) parsed.hasAttachment = true;
        else parsed.ignored.push(token);
        break;
      case "lane": {
        const lane = listOps ? LANE_OPERATOR_VALUES.get(value.toLowerCase()) : undefined;
        if (lane) {
          if (!parsed.lanes.includes(lane)) parsed.lanes.push(lane);
        } else parsed.ignored.push(token);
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
  parsed.accounts = parsed.accounts.slice(0, MAX_TERMS);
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

// ─── The Mail list's search (GET /api/email?q=, MAIL_V3) ──────────────────

/** Which of the caller's accounts `account:` named: the primary, linked ids, or none. */
export interface AccountSelection {
  primary: boolean;
  linkedIds: string[];
}

/**
 * Resolve `account:` values against the caller's own accounts only: "primary",
 * an account's address (or its local part before the @), or the label the
 * user gave it — case-insensitive, exact. Several values are OR-ed. A value
 * that names nothing of the caller's selects nothing (an empty result, never
 * every account).
 */
export async function resolveAccountOperators(
  userId: string,
  values: readonly string[],
): Promise<AccountSelection> {
  const wanted = values.map((v) => v.trim().toLowerCase()).filter(Boolean);
  const [user, linked] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, primaryInboxLabel: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId },
      select: { id: true, email: true, label: true },
    }),
  ]);
  const names = (email: string | null | undefined, label: string | null | undefined) => {
    const out = new Set<string>();
    const addr = (email ?? "").trim().toLowerCase();
    if (addr) {
      out.add(addr);
      const local = addr.split("@")[0];
      if (local) out.add(local);
    }
    const own = (label ?? "").trim().toLowerCase();
    if (own) out.add(own);
    return out;
  };
  const primaryNames = names(user?.email, user?.primaryInboxLabel);
  primaryNames.add("primary");
  const primary = wanted.some((v) => primaryNames.has(v));
  const linkedIds = linked
    .filter((row) => {
      const n = names(row.email, row.label);
      return wanted.some((v) => n.has(v));
    })
    .map((row) => row.id);
  return { primary, linkedIds };
}

// ILIKE lowers every character by the database's language rules, for each mail
// again. Most words do not need that; the answers stay the same
// (mail-local-search-pg.test.ts tries every character there is).
/** Korean, Chinese, Japanese, digits and signs: they have no upper and lower case. */
const NO_CASE =
  /^[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\x20-@[-`{-~]+$/u;
const ASCII = /^[\x20-~]+$/;

/** `column` contains `value`, upper and lower case alike. */
function containsSql(column: Prisma.Sql, value: string): Prisma.Sql {
  if (NO_CASE.test(value)) return Prisma.sql`${column} LIKE ${likeContainsPattern(value)}`;
  if (!ASCII.test(value)) return Prisma.sql`${column} ILIKE ${likeContainsPattern(value)}`;
  const plain = Prisma.sql`${column} COLLATE "C" ILIKE ${likeContainsPattern(value)}`;
  // Two letters outside ASCII have an ASCII letter as their lower case: the Turkish
  // capital I with a dot, and the Kelvin sign. A text with one is asked the old way too.
  const odd = [/i/i.test(value) ? "\u0130" : "", /k/i.test(value) ? "\u212a" : ""].filter(Boolean);
  if (odd.length === 0) return plain;
  const hasOdd = odd.map((v) => Prisma.sql`${column} LIKE ${likeContainsPattern(v)}`);
  return Prisma.sql`(${plain} OR ((${Prisma.join(hasOdd, " OR ")}) AND ${column} ILIKE ${likeContainsPattern(value)}))`;
}

const TEXT_COLUMNS = ["subject", "from", "snippet", "body", "summary"].map((c) =>
  Prisma.raw(`e."${c}"`),
);
const FILE_COLUMNS = ["filename", "summary", "contentText"].map((c) => Prisma.raw(`x."${c}"`));
const anyContains = (columns: Prisma.Sql[], value: string) =>
  Prisma.join(
    columns.map((c) => containsSql(c, value)),
    " OR ",
  );

/** A free word over the same fields as the list's plain `search=`. */
function textMatchSql(value: string): Prisma.Sql {
  return Prisma.sql`(
    ${anyContains(TEXT_COLUMNS, value)}
    OR EXISTS (
      SELECT 1 FROM "EmailAttachment" x
      WHERE x."emailId" = e."id" AND (${anyContains(FILE_COLUMNS, value)})
    )
  )`;
}

/**
 * The WHERE conditions of a parsed list query, as SQL over `e` (EmailMessage),
 * every value a bound parameter. Account scoping and the lane join are the
 * page builder's.
 */
export function mailQueryConditionsSql(parsed: ParsedMailQuery): Prisma.Sql[] {
  const and: Prisma.Sql[] = [];
  for (const v of parsed.from) and.push(containsSql(Prisma.sql`e."from"`, v));
  for (const v of parsed.to) {
    and.push(
      Prisma.sql`(${containsSql(Prisma.sql`e."to"`, v)} OR ${containsSql(Prisma.sql`e."cc"`, v)})`,
    );
  }
  for (const v of parsed.subject) and.push(containsSql(Prisma.sql`e."subject"`, v));
  const textClauses = parsed.text.map((v) =>
    v.startsWith("-") && v.length > 1
      ? Prisma.sql`NOT (${containsSql(Prisma.sql`e."subject"`, v.slice(1))} OR ${containsSql(Prisma.sql`e."body"`, v.slice(1))})`
      : textMatchSql(v),
  );
  if (textClauses.length > 0) {
    and.push(
      parsed.anyText
        ? Prisma.sql`(${Prisma.join(textClauses, " OR ")})`
        : Prisma.sql`(${Prisma.join(textClauses, " AND ")})`,
    );
  }
  if (parsed.unread !== undefined) and.push(Prisma.sql`e."isRead" = ${!parsed.unread}`);
  if (parsed.after) and.push(Prisma.sql`e."receivedAt" >= ${parsed.after}`);
  if (parsed.before) and.push(Prisma.sql`e."receivedAt" < ${parsed.before}`);
  if (parsed.hasAttachment) {
    and.push(Prisma.sql`EXISTS (SELECT 1 FROM "EmailAttachment" x WHERE x."emailId" = e."id")`);
  }
  return and;
}

/** What a Mail search covers, whichever part of it is read. */
export interface MailSearchQuery {
  userId: string;
  parsed: ParsedMailQuery;
  /** `account:` resolved (null = the operator was not used: every account). */
  accounts: AccountSelection | null;
  /** The list's own `inbox` param: null = all, "primary", or a linked id of the caller's. */
  inbox:
    | { kind: "all" }
    | { kind: "primary" }
    | { kind: "linked"; id: string }
    | { kind: "unknown" };
}

export interface MailSearchPageQuery extends MailSearchQuery {
  skip: number;
  take: number;
}

/**
 * The FROM and WHERE of a Mail search, null when nothing can match. The user id
 * is on both sides of the lane join and every value is bound.
 */
function searchFromSql(query: MailSearchQuery): Prisma.Sql | null {
  const { parsed, accounts, inbox } = query;
  // The mirror holds received mail: `in:sent` matches nothing here.
  if (parsed.folder === "sent" || inbox.kind === "unknown") return null;
  if (accounts && !accounts.primary && accounts.linkedIds.length === 0) return null;
  const scope: Prisma.Sql[] = [];
  if (inbox.kind === "primary") scope.push(Prisma.sql`e."linkedInboxAccountId" IS NULL`);
  if (inbox.kind === "linked") scope.push(Prisma.sql`e."linkedInboxAccountId" = ${inbox.id}`);
  if (accounts) {
    const either: Prisma.Sql[] = [];
    if (accounts.primary) either.push(Prisma.sql`e."linkedInboxAccountId" IS NULL`);
    if (accounts.linkedIds.length > 0) {
      either.push(Prisma.sql`e."linkedInboxAccountId" IN (${Prisma.join(accounts.linkedIds)})`);
    }
    scope.push(Prisma.sql`(${Prisma.join(either, " OR ")})`);
  }
  const lanes = lanesSql(parsed.lanes);
  const conditions = [...scope, ...mailQueryConditionsSql(parsed)];
  const where =
    conditions.length > 0 ? Prisma.sql`AND ${Prisma.join(conditions, " AND ")}` : Prisma.empty;
  return Prisma.sql`FROM "EmailMessage" e
    ${lanes.join}
    WHERE e."userId" = ${query.userId}
    ${lanes.predicate}
    ${where}`;
}

/**
 * One page of the Mail list's search: mail ids newest first and the total.
 * Same shape as the lane pages (judge/email-lanes.ts): the user id is on both
 * sides of the lane join, every value is bound, a failure throws.
 */
export async function pageMailSearchIds(
  query: MailSearchPageQuery,
): Promise<{ ids: string[]; total: number }> {
  const from = searchFromSql(query);
  if (!from) return { ids: [], total: 0 };
  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT e."id" AS id
      ${from}
      ORDER BY e."receivedAt" DESC, e."id" DESC
      LIMIT ${query.take} OFFSET ${query.skip}`),
    prisma.$queryRaw<Array<{ total: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS total
      ${from}`),
  ]);
  return { ids: rows.map((row) => row.id), total: Number(totals[0]?.total ?? 0) };
}

/**
 * The mail just above (newer) and just below (older) `emailId` in a search's
 * results: the reader's previous / next after a search. Same FROM, WHERE and
 * order as the page above. The anchor is read by id AND owner and need not be
 * in the results: opening a mail takes it out of `is:unread`.
 */
export async function neighbourMailSearchIds(
  query: MailSearchQuery & { emailId: string },
): Promise<{ newerId: string | null; olderId: string | null }> {
  const from = searchFromSql(query);
  if (!from) return { newerId: null, olderId: null };
  const anchor = Prisma.sql`(SELECT c."receivedAt", c."id" FROM "EmailMessage" c
    WHERE c."id" = ${query.emailId} AND c."userId" = ${query.userId})`;
  const [older, newer] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT e."id" AS id
      ${from}
      AND (e."receivedAt", e."id") < ${anchor}
      ORDER BY e."receivedAt" DESC, e."id" DESC
      LIMIT 1`),
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT e."id" AS id
      ${from}
      AND (e."receivedAt", e."id") > ${anchor}
      ORDER BY e."receivedAt" ASC, e."id" ASC
      LIMIT 1`),
  ]);
  return { newerId: newer[0]?.id ?? null, olderId: older[0]?.id ?? null };
}

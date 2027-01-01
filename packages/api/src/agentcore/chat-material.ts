/**
 * What the answering model reads in a turn of two models (chat-finder.ts): the
 * mails the finder named, in full, and one line for each of the others it saw.
 *
 * Everything in here came from outside, so the whole text is one untrusted block.
 * Each mail is one line of JSON: a body cannot pretend to be the next mail. What
 * repeats, or says nothing to a reader, is left out; words of a mail never are
 * without `shortened` saying so.
 */

import { stripUntrusted, wrapUntrusted } from "../untrusted.js";

type JsonObject = Record<string, unknown>;

/** One finished tool call: its name, its arguments and its raw JSON result. */
export interface ToolRead {
  name: string;
  args: JsonObject;
  result: string;
}

/** All bodies together. A question about more than this is asked in parts. */
export const MATERIAL_BODY_CHARS = 60_000;
const SNIPPET_CHARS = 160;
/** A web address longer than this is a tracking link nobody can read. */
const LONG_LINK = 200;
/** This many known lines in a row are a quoted mail, not a repeated sentence. */
const QUOTE_RUN = 3;
const QUOTE_LINE_MIN = 20;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown) => (typeof value === "string" ? stripUntrusted(value) : "");

function parse(raw: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(raw);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** Whether the person asks for an address on the web: then no link is shortened. */
export function asksForLink(question: string): boolean {
  return /\b(?:links?|urls?|zoom|meet|join|website|unsubscribe)\b|링크|주소|사이트|접속|수신\s*거부|链接|网址|退订/i.test(
    question,
  );
}

function shortLinks(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"')\]]+/g, (link) =>
    link.length <= LONG_LINK ? link : `${link.slice(0, 60)}…[long link]`,
  );
}

const lineKey = (line: string) => line.replace(/^[\s>|]+/, "").trim();

/** The body without the mails quoted below it that `known` lines already show. */
function withoutQuotes(body: string, known: ReadonlySet<string>): string {
  const lines = body.split("\n");
  const seen = lines.map((line) => {
    const key = lineKey(line);
    return key === "" ? null : key.length >= QUOTE_LINE_MIN && known.has(key);
  });
  const kept: string[] = [];
  for (let i = 0; i < lines.length; ) {
    // A run: known lines, with empty and short ones between them.
    let end = i;
    let count = 0;
    let last = i;
    while (end < lines.length && seen[end] !== false) {
      if (seen[end]) {
        count++;
        last = end;
      }
      end++;
    }
    const quoted = count >= QUOTE_RUN || (count > 0 && /^\s*>/.test(lines[last]));
    if (seen[i] && quoted) {
      kept.push("[quoted mail, shown above]");
      i = last + 1;
      continue;
    }
    kept.push(lines[i]);
    i++;
  }
  return kept.join("\n");
}

function cleanBody(body: string, keepLinks: boolean): string {
  const text = body
    .replace(/(?:\u00ad|\u034f|[\u200b-\u200f]|\u2060|\ufeff)+/g, "")
    .replace(/[ \t\u00a0]+\n/g, "\n")
    .replace(/[ \t\u00a0]{3,}/g, "  ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return keepLinks ? text : shortLinks(text);
}

interface Mail {
  id: string;
  /** What the answer cites it by (chat-sources.ts). */
  ref?: string;
  head: JsonObject;
  body: string | null;
  truncated: boolean;
  snippet: string;
  thread: string | null;
  /** Passages of a mail found in the store, and what is known about it. */
  found: JsonObject | null;
}

/** The name under which the evidence of the stored mails is read (chat-evidence.ts). */
export const STORED_MAIL = "stored_mail";
const MAX_QUOTES_LISTED = 40;
const KNOWN_KEYS = [
  "unread",
  "userAnswered",
  "waitsForUser",
  "asks",
  "promises",
  "userLastWrote",
  "files",
  "more",
] as const;

function foundIn(raw: JsonObject): JsonObject | null {
  const quotes = Array.isArray(raw.quotes) ? raw.quotes.map(textOf).filter(Boolean) : [];
  const known = Object.fromEntries(
    KNOWN_KEYS.filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]]),
  );
  if (quotes.length === 0 && Object.keys(known).length === 0) return null;
  return { ...known, ...(quotes.length > 0 ? { quotes: quotes.slice(0, MAX_QUOTES_LISTED) } : {}) };
}

const DULL_LABELS = /^(?:INBOX|CATEGORY_PERSONAL)$/;

function toMail(raw: JsonObject, inherited: JsonObject): Mail | null {
  const id = textOf(raw.id);
  if (!id) return null;
  const labels = Array.isArray(raw.labels)
    ? raw.labels.filter((l) => typeof l === "string" && !DULL_LABELS.test(l))
    : [];
  const head: JsonObject = {
    from: textOf(raw.from),
    to: textOf(raw.to),
    ...(textOf(raw.cc) ? { cc: textOf(raw.cc) } : {}),
    date: textOf(raw.date),
    subject: textOf(raw.subject),
    account: textOf(raw.account) || textOf(inherited.account),
    ...(labels.length > 0 ? { labels } : {}),
    ...(Array.isArray(raw.attachments) && raw.attachments.length > 0
      ? { attachments: raw.attachments }
      : {}),
    ...(textOf(raw.note) ? { note: textOf(raw.note) } : {}),
  };
  return {
    id,
    ...(typeof raw.ref === "string" ? { ref: raw.ref } : {}),
    head,
    body: typeof raw.body === "string" ? textOf(raw.body) : null,
    truncated: raw.truncated === true,
    snippet: textOf(raw.snippet).replace(/\s+/g, " ").trim(),
    thread: textOf(raw.threadId) || textOf(inherited.threadId) || null,
    found: foundIn(raw),
  };
}

/** The same mail out of a list and out of a read: the longer text wins. */
function merge(known: Mail | undefined, mail: Mail): Mail {
  if (!known) return mail;
  const longer = (mail.body?.length ?? -1) > (known.body?.length ?? -1) ? mail : known;
  const ref = known.ref ?? mail.ref;
  return {
    ...longer,
    ...(ref ? { ref } : {}),
    snippet: known.snippet || mail.snippet,
    found: known.found ?? mail.found,
  };
}

/** The most characters one body may have so that all of them fit. */
function bodyLimit(lengths: number[], total: number): number {
  let left = total;
  const sorted = [...lengths].sort((a, b) => a - b);
  for (const [i, length] of sorted.entries()) {
    const share = Math.floor(left / (sorted.length - i));
    if (length > share) return share;
    left -= length;
  }
  return Number.POSITIVE_INFINITY;
}

const time = (mail: Mail) => Date.parse(String(mail.head.date)) || 0;

/**
 * The text the answering model gets. `question` decides only whether long links
 * stay. Null when the finder found and read nothing.
 */
export function chatMaterial(
  reads: readonly ToolRead[],
  question: string,
  notFound = "",
): string | null {
  const mails = new Map<string, Mail>();
  const searches: JsonObject[] = [];
  const other: JsonObject[] = [];

  for (const read of reads) {
    const value = parse(read.result);
    const list =
      read.name === "list_emails" || read.name === STORED_MAIL
        ? value?.emails
        : read.name === "read_thread"
          ? value?.messages
          : read.name === "read_email" && value && !("error" in value)
            ? [value]
            : null;
    if (!value || !Array.isArray(list)) {
      other.push({ tool: read.name, asked: read.args, result: value ?? read.result });
      continue;
    }
    for (const raw of list) {
      const mail = isObject(raw) ? toMail(raw, value) : null;
      if (mail) mails.set(mail.id, merge(mails.get(mail.id), mail));
    }
    if (read.name === STORED_MAIL) {
      searches.push({ inStoredMail: read.args, found: value.total ?? "many" });
    } else if (read.name === "list_emails") {
      searches.push({
        query: read.args.query ?? "",
        found: list.length,
        ...(Array.isArray(value.accounts) ? { accounts: value.accounts } : {}),
      });
    } else if (Number(value.omittedOlderMessages) > 0 || value.note) {
      other.push({
        conversation: value.threadId,
        ...(value.omittedOlderMessages ? { olderMailsLeftOut: value.omittedOlderMessages } : {}),
        ...(value.note ? { note: value.note } : {}),
      });
    }
  }
  if (notFound) other.push({ notFound: stripUntrusted(notFound) });
  if (reads.length === 0 && !notFound) return null;

  const all = [...mails.values()];
  const oneAccount = new Set(all.map((m) => m.head.account)).size <= 1;
  const keepLinks = asksForLink(question);
  const full = all.filter((m) => m.body !== null).sort((a, b) => time(a) - time(b));
  const knownLines = new Map<string, Set<string>>();
  const bodies = full.map((mail) => {
    const clean = cleanBody(mail.body ?? "", keepLinks);
    const known = knownLines.get(mail.thread ?? mail.id) ?? new Set<string>();
    knownLines.set(mail.thread ?? mail.id, known);
    const own = withoutQuotes(clean, known);
    for (const line of clean.split("\n")) {
      const key = lineKey(line);
      if (key.length >= QUOTE_LINE_MIN) known.add(key);
    }
    return own;
  });
  const limit = bodyLimit(
    bodies.map((b) => b.length),
    MATERIAL_BODY_CHARS,
  );
  const headOf = (mail: Mail) => {
    const { account, ...head } = mail.head;
    return {
      ...(mail.ref ? { ref: mail.ref } : {}),
      id: mail.id,
      ...head,
      ...(oneAccount ? {} : { account }),
    };
  };
  const lines = [
    ...full.map((mail, i) => ({
      ...headOf(mail),
      // The passages are in the body; what else is known is not.
      ...(mail.found ? { ...mail.found, quotes: undefined, more: undefined } : {}),
      body: bodies[i].slice(0, limit),
      ...(mail.truncated || bodies[i].length > limit ? { shortened: true } : {}),
    })),
    ...all
      .filter((m) => m.body === null)
      .map((mail) => {
        const { to: _to, cc: _cc, attachments: _files, ...head } = headOf(mail) as JsonObject;
        if (mail.found?.quotes) return { ...head, ...mail.found };
        return {
          ...head,
          ...mail.found,
          notRead: true,
          snippet: mail.snippet.slice(0, SNIPPET_CHARS),
        };
      }),
    ...searches.map((search) => ({ search })),
    ...other,
  ];
  return wrapUntrusted(lines.map((l) => JSON.stringify(l)).join("\n"), "mail and calendar");
}

/**
 * Mail search, the pure half (MAIL_V3, mail.md §7.5 / §12 W7): the query
 * string is the single truth, and everything else is a view of it.
 *
 * - The operators are the API's (`GET /api/email?q=`, A4,
 *   api/src/mail/mail-local-search.ts with list operators): from:, to:,
 *   subject:, is:unread / is:read, has:attachment, account:, lane:, after: /
 *   before: (YYYY/MM/DD), newer_than: / older_than: (7d, 1m, 1y), "phrases",
 *   -word, OR. Tokenizing here matches the server's, so a chip and the server
 *   agree on what the query says.
 * - The chips above the results ([Account ▾] [Lane ▾] [Has attachment]
 *   [Unread] [Date ▾]) read their state from the query and change it by
 *   rewriting its tokens — two-way, with no second state to drift.
 * - Suggestions complete the token being typed: an operator name, then its
 *   values (lanes, accounts), with recent searches when nothing is typed.
 * - `?q=` in the Mail URL is the same string, so the palette and any link can
 *   open a search.
 *
 * Pure: pinned by the api vitest suite (web-mail-actions.test.ts).
 */

import type { MailState } from "@klorn/contract";
import { MAIL_STATES } from "../../lib/mail-state";

/** The lanes `lane:` takes, in display order (no retired AUTO / CALL). */
export const SEARCH_LANES = ["push", "meeting", "queue", "info", "silent"] as const;
export type SearchLane = (typeof SEARCH_LANES)[number];

/**
 * Who sees mail by its four states searches by them: `state:` with the word on screen. The
 * server takes these and the same words of the other languages (api mail/state-operator.ts).
 */
export type StateNames = Readonly<Record<MailState, string>>;
const STATE_OPS: ReadonlySet<string> = new Set(["state", "상태", "状态", "狀態"]);
const plainWord = (word: string) => word.toLowerCase().replace(/[\s_-]+/g, "");

/** The state the query names, the last one; null for none, or a word of another language. */
export function searchedState(query: string, names: StateNames): MailState | null {
  let found: MailState | null = null;
  for (const token of searchTokens(query)) {
    const { op, value } = tokenOperator(token);
    if (op !== "lane" && !STATE_OPS.has(op)) continue;
    const word = plainWord(value);
    found =
      MAIL_STATES.find((state) => state === word || plainWord(names[state]) === word) ?? found;
  }
  return found;
}

/** The query with its state, or its old lane, replaced by this one. */
export function setSearchedState(query: string, name: string | null): string {
  const kept = searchTokens(query).filter((token) => {
    const { op } = tokenOperator(token);
    return op !== "lane" && !STATE_OPS.has(op);
  });
  return join(name === null ? kept : [...kept, `state:${quoteValue(name)}`]);
}

/** The operators offered as suggestions, in order. `value` = a complete token. */
export const SEARCH_OPERATORS: ReadonlyArray<{
  op: string;
  /** A complete token (no value to type), e.g. has:attachment. */
  token?: string;
  hintKey: string;
}> = [
  { op: "from", hintKey: "mailV3.search.op.from" },
  { op: "to", hintKey: "mailV3.search.op.to" },
  { op: "subject", hintKey: "mailV3.search.op.subject" },
  { op: "has", token: "has:attachment", hintKey: "mailV3.search.op.attachment" },
  { op: "is", token: "is:unread", hintKey: "mailV3.search.op.unread" },
  { op: "lane", hintKey: "mailV3.search.op.lane" },
  { op: "account", hintKey: "mailV3.search.op.account" },
  { op: "after", hintKey: "mailV3.search.op.after" },
  { op: "before", hintKey: "mailV3.search.op.before" },
  { op: "newer_than", hintKey: "mailV3.search.op.newer" },
];

/** The Date chip's choices: each is one `newer_than:` token. */
export const DATE_PRESETS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: "1d", labelKey: "mailV3.search.date.day" },
  { value: "7d", labelKey: "mailV3.search.date.week" },
  { value: "1m", labelKey: "mailV3.search.date.month" },
  { value: "1y", labelKey: "mailV3.search.date.year" },
];

/** Operators that bound the date; the Date chip owns all of them. */
const DATE_OPS: ReadonlySet<string> = new Set([
  "after",
  "before",
  "newer",
  "older",
  "newer_than",
  "older_than",
]);

/** The longest query sent (the API caps `q` at 500). */
export const SEARCH_MAX_CHARS = 500;

/**
 * Whitespace-separated tokens with "quoted phrases" (and op:"quoted values")
 * kept whole — the server's split, but each token keeps its quotes so the
 * query can be rebuilt exactly.
 */
export function searchTokens(query: string): string[] {
  return [...query.matchAll(/\S*?"[^"]*"\S*|\S+/g)].map((match) => match[0]);
}

/** A token's operator (lower-cased) and value, quotes removed; op "" for plain text. */
export function tokenOperator(token: string): { op: string; value: string } {
  const colon = token.indexOf(":");
  if (colon <= 0) return { op: "", value: token };
  const op = token.slice(0, colon).toLowerCase();
  const value = token.slice(colon + 1).replace(/^"(.*)"$/, "$1");
  return { op, value };
}

/** A value as it must be typed: quoted when it holds a space. */
export function quoteValue(value: string): string {
  const clean = value.replace(/"/g, "").trim();
  return /\s/.test(clean) ? `"${clean}"` : clean;
}

const join = (tokens: readonly string[]) => tokens.join(" ").trim();

export interface SearchChips {
  account: string | null;
  lane: SearchLane | null;
  hasAttachment: boolean;
  unread: boolean;
  /** The date token's value when it is one of the presets (newer_than:7d), else the raw token. */
  date: string | null;
}

/** What the chips show for a query: the LAST token of each kind wins, as on the server. */
export function searchChips(query: string): SearchChips {
  const chips: SearchChips = {
    account: null,
    lane: null,
    hasAttachment: false,
    unread: false,
    date: null,
  };
  for (const token of searchTokens(query)) {
    const { op, value } = tokenOperator(token);
    const lower = value.toLowerCase();
    if (op === "account" && value) chips.account = value;
    else if (op === "lane" && (SEARCH_LANES as readonly string[]).includes(lower))
      chips.lane = lower as SearchLane;
    else if (op === "has" && /^attachments?$/.test(lower)) chips.hasAttachment = true;
    else if (op === "is" && lower === "unread") chips.unread = true;
    else if (op === "is" && lower === "read") chips.unread = false;
    else if (DATE_OPS.has(op) && value) chips.date = op === "newer_than" ? value : token;
  }
  return chips;
}

/**
 * The query with every token of `op` (the whole date family for a date op)
 * removed and, when `value` is given, `op:value` appended.
 */
export function setOperator(query: string, op: string, value: string | null): string {
  const family = DATE_OPS.has(op) ? DATE_OPS : new Set([op]);
  const kept = searchTokens(query).filter((token) => !family.has(tokenOperator(token).op));
  const clean = value === null ? "" : quoteValue(value);
  return join(clean ? [...kept, `${op}:${clean}`] : kept);
}

/** Turn a whole-token flag (has:attachment, is:unread) on or off. */
export function setFlag(query: string, token: "has:attachment" | "is:unread", on: boolean): string {
  const { op, value } = tokenOperator(token);
  const kept = searchTokens(query).filter((existing) => {
    const parsed = tokenOperator(existing);
    if (parsed.op !== op) return true;
    // is:read and is:unread are one switch; has: only knows attachment(s), like the server.
    return op === "is"
      ? !/^(un)?read$/i.test(parsed.value)
      : !/^attachments?$/i.test(parsed.value) && parsed.value.toLowerCase() !== value;
  });
  return join(on ? [...kept, token] : kept);
}

export type SuggestionKind = "operator" | "value" | "recent";

export interface SearchSuggestion {
  id: string;
  kind: SuggestionKind;
  /** What the row shows: the token or the recent query. */
  label: string;
  /** i18n key of the explanation shown after it (operators). */
  hintKey?: string;
  /** The whole field after choosing it. */
  next: string;
  /** Choosing it runs the search (a complete token / a recent query) instead of continuing. */
  submit: boolean;
}

export interface SuggestionSources {
  /** account: values the user has, e.g. their labels or addresses. */
  accounts: readonly string[];
  /** Recent queries, newest first. */
  recent: readonly string[];
  /** With the four states: their words, offered in place of the lanes. */
  stateNames?: StateNames;
}

/** The last token, being typed, and the text before it (a trailing space = a new, empty token). */
function splitLast(draft: string): { head: string; last: string } {
  if (draft === "" || /\s$/.test(draft)) return { head: draft, last: "" };
  const tokens = searchTokens(draft);
  const last = tokens[tokens.length - 1] ?? "";
  return { head: draft.slice(0, draft.length - last.length), last };
}

/** Suggestions for the field's current text. At most `limit` rows. */
export function searchSuggestions(
  draft: string,
  sources: SuggestionSources,
  limit = 8,
): SearchSuggestion[] {
  const { head, last } = splitLast(draft);
  const out: SearchSuggestion[] = [];
  const add = (suggestion: SearchSuggestion) => {
    if (!out.some((existing) => existing.next === suggestion.next)) out.push(suggestion);
  };
  const { op, value } = tokenOperator(last);
  const lowerValue = value.toLowerCase();

  const names = sources.stateNames;

  if (op) {
    const values =
      names && STATE_OPS.has(op)
        ? MAIL_STATES.map((state) => quoteValue(names[state]))
        : op === "lane" && !names
          ? SEARCH_LANES.map((lane) => lane as string)
          : op === "account"
            ? sources.accounts.map(quoteValue)
            : op === "has"
              ? ["attachment"]
              : op === "is"
                ? ["unread", "read"]
                : [];
    for (const candidate of values) {
      if (!candidate.toLowerCase().replace(/"/g, "").startsWith(lowerValue)) continue;
      add({
        id: `value.${op}.${candidate}`,
        kind: "value",
        label: `${op}:${candidate}`,
        next: `${head}${op}:${candidate} `,
        submit: false,
      });
    }
    return out.slice(0, limit);
  }

  const typed = last.toLowerCase().replace(/^-/, "");
  if (typed === "" && head.trim() === "") {
    for (const query of sources.recent) {
      add({ id: `recent.${query}`, kind: "recent", label: query, next: query, submit: true });
    }
  } else if (draft.trim()) {
    const needle = draft.trim().toLowerCase();
    for (const query of sources.recent) {
      if (query.toLowerCase().includes(needle) && query !== draft.trim()) {
        add({ id: `recent.${query}`, kind: "recent", label: query, next: query, submit: true });
      }
    }
  }
  for (const operator of SEARCH_OPERATORS) {
    const op = operator.op === "lane" && names ? "state" : operator.op;
    const name = operator.token ?? `${op}:`;
    if (typed !== "" && !name.startsWith(typed)) continue;
    add({
      id: `op.${name}`,
      kind: "operator",
      label: name,
      hintKey: operator.hintKey,
      next: operator.token ? `${head}${operator.token} ` : `${head}${name}`,
      submit: false,
    });
  }
  return out.slice(0, limit);
}

/**
 * The active suggestion after ↓ (+1) or ↑ (−1): -1 is "none" (the text as
 * typed), and the move wraps through it, as a combobox list does.
 */
export function moveSuggestion(active: number, step: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  const slots = count + 1;
  return ((((active + 1 + step) % slots) + slots) % slots) - 1;
}

/** Recent searches kept in this browser (localStorage), newest first. */
export const RECENT_SEARCHES_KEY = "klorn.mailV3.recentSearches";
export const RECENT_SEARCHES_MAX = 5;

export function pushRecent(recent: readonly string[], query: string): string[] {
  const clean = query.trim();
  if (!clean) return [...recent];
  return [clean, ...recent.filter((existing) => existing !== clean)].slice(0, RECENT_SEARCHES_MAX);
}

export function parseRecent(stored: string | null): string[] {
  if (!stored) return [];
  try {
    const value: unknown = JSON.parse(stored);
    return Array.isArray(value)
      ? value
          .filter((item): item is string => typeof item === "string")
          .slice(0, RECENT_SEARCHES_MAX)
      : [];
  } catch {
    return [];
  }
}

/**
 * The list request for an operator search (A4): `q` (and the sidebar's
 * account facet as `inbox`, which the API takes next to it) — never tier,
 * filter or threads, which the API refuses next to `q` (the operators say
 * the same: lane:, is:unread, has:attachment). null when there is no search,
 * or for the legacy Threads filter, which keeps its own endpoint.
 */
export function operatorSearchPath(
  view: { search: string; account: string; filter: string },
  page: number,
): string | null {
  const q = view.search.trim().slice(0, SEARCH_MAX_CHARS);
  if (!q || view.filter === "threads") return null;
  const params = new URLSearchParams({ q, page: String(page) });
  if (view.account !== "all") params.set("inbox", view.account);
  return `/api/email?${params.toString()}`;
}

/**
 * What an operator search covers, for the headings over its results: one lane
 * when the query names it (`lane:queue`), else every lane. null when the view
 * is not such a search: its heading is then the lane it lists. Same rule as
 * the request (operatorSearchPath).
 */
export function searchScope(view: {
  search: string;
  account: string;
  filter: string;
}): SearchLane | "all" | null {
  return operatorSearchPath(view, 1) === null ? null : (searchChips(view.search).lane ?? "all");
}

/** The Mail route for a search (the palette's "Search mail for …", shareable). */
export function mailSearchHref(query: string): string {
  const q = query.trim().slice(0, SEARCH_MAX_CHARS);
  return q ? `/email?q=${encodeURIComponent(q)}` : "/email";
}

/**
 * Mail v3 (redesign 2026-12, docs/design/redesign-2026-12/mail.md §12 W1–W4,
 * MAIL_V3) — the pure half. No React and no DOM, so the api vitest suite pins
 * it (packages/api/src/__tests__/web-mail-v3-model.test.ts).
 *
 * - W1 rows: which row density a screen gets, and the account chip's words.
 * - W2 list shell: the lane Mail opens on (the first non-empty one, PUSH
 *   first, founder decision F2), `[` / `]` lane cycling, the "Next: MEETING"
 *   empty state, and the conversation-grouped list request.
 * - W3 reader: the Brief block (summary, why this lane, suggested replies).
 * - W4 compose: the From picker's options and default, and the undo-send
 *   window of a held send (A3, HeldSendResponse).
 *
 * The flag itself: `mailV3On(user)` — anything but an explicit `true` from
 * /api/auth/me (with MAIL_V2 on as well) keeps Mail exactly as it was.
 */

import type {
  EmailLaneCounts,
  HeldSendResponse,
  InboxOption,
  InboxProvider,
  LiveTier,
  SuggestedRepliesResponse,
  WebsiteFormSource,
} from "@klorn/contract";
import type { Density } from "../../lib/platform-stamp";
import { defaultDensity } from "../../lib/platform-stamp";
import { sourceGlyph } from "../../lib/source-provider";
import { CORE_TIERS } from "../../lib/tiers";

// ── The flag ────────────────────────────────────────────────────────────────

/**
 * MAIL_V3 is on for this user only on an explicit `true` (older API: off). It
 * builds on the lane-first Mail of MAIL_V2 (its list, reader and split view),
 * so it takes both: MAIL_V3 without MAIL_V2 leaves the legacy Mail as it is.
 */
export function mailV3On(user: { mailV2?: boolean; mailV3?: boolean } | null | undefined): boolean {
  return user?.mailV2 === true && user?.mailV3 === true;
}

// ── W1 rows & density ───────────────────────────────────────────────────────

/** How a mail row is drawn: one line, two lines, or the phone's brief row. */
export type RowDensity = Density;

export interface RowDensityInputs {
  /** data-density on <html> (lib/platform.ts usePlatform). */
  stamped: Density;
  /** NEXT_PUBLIC_DENSITY_V3: the stamp follows the platform and the person's choice. */
  densityV3: boolean;
  shell: "web" | "tauri" | "capacitor";
  /** The window's, in px. */
  width: number;
  finePointer: boolean;
  coarsePointer: boolean;
}

/** Below this (the phone shell's step, 37.5rem) a one-line row has no room for the subject. */
const ONE_LINE_MIN_WIDTH = 600;

/**
 * The row density Mail draws with (F2: desktop compact one-line, 600–1199
 * default two-line, touch comfortable). With DENSITY_V3 the stamp already
 * carries that rule plus the person's own choice, so it wins; without it the
 * stamp is always "default", so Mail applies the platform rule itself. Touch
 * never gets the 36px row (WCAG 2.5.8): a coarse pointer lifts compact. Below
 * 600px compact is the two-line row whatever was chosen, so the subject shows.
 */
export function rowDensity(inputs: RowDensityInputs): RowDensity {
  const chosen = inputs.densityV3 ? inputs.stamped : defaultDensity(inputs);
  if (chosen !== "compact") return chosen;
  if (inputs.coarsePointer) return "comfortable";
  return inputs.width < ONE_LINE_MIN_WIDTH ? "default" : "compact";
}

/**
 * The split view's list column (280–440px) has no room for a one-line row: the
 * 180px sender leaves the subject a few letters. It gets the two-line row.
 */
export function paneRowDensity(density: RowDensity, inPane: boolean): RowDensity {
  return inPane && density === "compact" ? "default" : density;
}

/** The chip's label is at most this many characters (mail.md §7.1). */
export const ACCOUNT_LABEL_MAX = 10;

export interface AccountChipInfo {
  /** The list API's `inbox` value: "primary" or a linked inbox id. */
  scope: string;
  /** The id rows carry in linkedInboxAccountId; null = primary. */
  linkedId: string | null;
  /** The full name: the user's label, else the default (MD-4). */
  name: string;
  /** `name` cut to ACCOUNT_LABEL_MAX for the chip, with an ellipsis. */
  short: string;
  /** 1–2 characters, never a colour (MD-4, Q11). */
  monogram: string;
  email: string | null;
  provider: InboxProvider;
  needsReconnect: boolean;
  /** false = mail cannot leave from it; absent = an older server does not say. */
  canSend?: boolean;
}

function localPart(email: string | null): string | null {
  const local = email?.split("@")[0]?.trim();
  return local ? local : null;
}

function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** "Side project" → "SP", "work" → "W", "네이버" → "네". */
export function accountMonogram(name: string): string {
  const words = name
    .replace(/[@._-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "@";
  const first = Array.from(words[0])[0] ?? "@";
  const second = words.length > 1 ? (Array.from(words[1])[0] ?? "") : "";
  return `${first}${second}`.toUpperCase();
}

/**
 * Every connected account with the name the whole app uses for it (MD-4):
 * the user's own label; else, for a Gmail account, its local part; else the
 * provider's name — and the local part as well when two accounts share a
 * provider, so the chips never read the same.
 */
export function accountChips(inboxes: readonly InboxOption[]): AccountChipInfo[] {
  const perProvider = new Map<string, number>();
  for (const inbox of inboxes) {
    perProvider.set(inbox.provider, (perProvider.get(inbox.provider) ?? 0) + 1);
  }
  const defaults = inboxes.map((inbox) => {
    const local = localPart(inbox.email);
    const provider = sourceGlyph(inbox.provider).name;
    const shared = (perProvider.get(inbox.provider) ?? 0) > 1;
    return inbox.provider === "GOOGLE" && local
      ? local
      : shared && local
        ? `${provider} · ${local}`
        : provider;
  });
  // Two defaults that still read the same (me@gmail.com and me@company.com)
  // fall back to the full address: a chip must name one account.
  const seen = new Map<string, number>();
  for (const name of defaults) seen.set(name, (seen.get(name) ?? 0) + 1);
  return inboxes.map((inbox, index) => {
    const own = inbox.label?.trim();
    const fallback = defaults[index];
    const name = own ? own : (seen.get(fallback) ?? 0) > 1 && inbox.email ? inbox.email : fallback;
    return {
      scope: inbox.kind === "primary" || !inbox.id ? "primary" : inbox.id,
      linkedId: inbox.kind === "primary" ? null : inbox.id,
      name,
      short: truncate(name, ACCOUNT_LABEL_MAX),
      monogram: accountMonogram(name),
      email: inbox.email,
      provider: inbox.provider,
      needsReconnect: inbox.needsReconnect,
      canSend: inbox.canSend,
    };
  });
}

/** The chip shows on every row from the second account on, never with one (§7.1). */
export function showsAccountChip(accounts: readonly unknown[]): boolean {
  return accounts.length > 1;
}

/** The chip for a row's account; null when it is not a known one. */
export function chipFor(
  linkedInboxAccountId: string | null | undefined,
  accounts: readonly AccountChipInfo[],
): AccountChipInfo | null {
  const id = linkedInboxAccountId ?? null;
  return accounts.find((account) => account.linkedId === id) ?? null;
}

// ── W2 list shell & lanes ───────────────────────────────────────────────────

/** The lane switcher, in order: every lane (SILENT included), then All. */
export type V3Lane = LiveTier | "ALL";
export const LANE_SWITCHER: readonly V3Lane[] = [...CORE_TIERS, "ALL"];

/**
 * The lanes Mail may open on, loudest first. SILENT is never where Mail
 * opens: it is mail Klorn kept quiet on purpose.
 */
// lane-subset: Mail never opens on SILENT, the mail Klorn kept quiet on purpose (F2).
export const ENTRY_LANES: readonly LiveTier[] = ["PUSH", "MEETING", "QUEUE", "INFO"];
/** Where Mail opens when every lane is empty (and while counts are unknown). */
export const FALLBACK_LANE: LiveTier = "QUEUE";

/** F2 / MD-1: the first lane with mail in it, PUSH first; QUEUE when all are empty. */
export function firstNonEmptyLane(counts: EmailLaneCounts | null): LiveTier {
  if (!counts) return FALLBACK_LANE;
  return ENTRY_LANES.find((lane) => counts[lane].total > 0) ?? FALLBACK_LANE;
}

/**
 * The lane the empty state points to ("Next: MEETING · 1"): the first entry
 * lane after `current` that has mail, wrapping round; null when there is none.
 */
export function nextNonEmptyLane(
  current: V3Lane,
  counts: EmailLaneCounts | null,
): { lane: LiveTier; count: number } | null {
  if (!counts) return null;
  const start = current === "ALL" ? -1 : ENTRY_LANES.indexOf(current as LiveTier);
  for (let step = 1; step <= ENTRY_LANES.length; step += 1) {
    const lane = ENTRY_LANES[(start + step + ENTRY_LANES.length) % ENTRY_LANES.length];
    if (lane !== current && counts[lane].total > 0) return { lane, count: counts[lane].total };
  }
  return null;
}

/** `]` → the next segment, `[` → the previous one; wraps at either end. */
export function cycleLane(current: V3Lane, direction: 1 | -1): V3Lane {
  const index = LANE_SWITCHER.indexOf(current);
  const from = index < 0 ? 0 : index;
  return LANE_SWITCHER[(from + direction + LANE_SWITCHER.length) % LANE_SWITCHER.length];
}

/** What one lane segment says: unread (bold) and total (small), dimmed at 0. */
export function laneSegmentCounts(
  lane: V3Lane,
  counts: EmailLaneCounts | null,
): { unread: number; total: number; empty: boolean } | null {
  if (!counts) return null;
  if (lane === "ALL") {
    const all = Object.values(counts);
    const total = all.reduce((sum, count) => sum + count.total, 0);
    return { unread: all.reduce((sum, count) => sum + count.unread, 0), total, empty: total === 0 };
  }
  const { unread, total } = counts[lane];
  return { unread, total, empty: total === 0 };
}

export interface V3ListView {
  lane: V3Lane;
  account: string;
  filter: string;
  search: string;
}

/**
 * Conversation view (Q9, ON by default): one row per thread, the thread's
 * newest message in the lane (`threads=1` with a lane, GET /api/email). The
 * server refuses it next to a search or the thread filter, so those keep the
 * message list; anything grouped by the server keeps every other parameter.
 */
export function groupsConversations(view: V3ListView, conversations: boolean): boolean {
  return conversations && view.search.trim() === "" && view.filter !== "threads";
}

/** Add `threads=1` to a lane page request when the view groups conversations. */
export function withConversations(path: string, view: V3ListView, conversations: boolean): string {
  if (!groupsConversations(view, conversations) || !path.startsWith("/api/email?")) return path;
  return `${path}&threads=1`;
}

/** The conversation view setting (localStorage), default ON. */
export const CONVERSATIONS_STORAGE_KEY = "klorn.mailV3.conversations";
export function parseConversations(stored: string | null): boolean {
  return stored !== "0";
}

/** Whether a key event is a bare `[` / `]` meant for the lane switcher. */
export function laneCycleKey(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
}): 1 | -1 | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const tag = event.target?.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target?.isContentEditable)
    return null;
  if (event.key === "]") return 1;
  if (event.key === "[") return -1;
  return null;
}

// ── W3 reader Brief ─────────────────────────────────────────────────────────

export type SuggestedReply = SuggestedRepliesResponse["replies"][number];
const TONE_ORDER: Record<SuggestedReply["tone"], number> = { accept: 0, decline: 1, info: 2 };
export const SUGGESTED_REPLY_MAX = 3;

/** The chips to show: trimmed, non-empty, distinct, in tone order, at most three. */
export function suggestedReplyChips(
  response: Pick<SuggestedRepliesResponse, "replies"> | null | undefined,
): SuggestedReply[] {
  const seen = new Set<string>();
  const out: SuggestedReply[] = [];
  const replies = Array.isArray(response?.replies) ? response.replies : [];
  for (const reply of [...replies].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone])) {
    const text = typeof reply?.text === "string" ? reply.text.trim() : "";
    if (!text || seen.has(text.toLowerCase()) || !(reply.tone in TONE_ORDER)) continue;
    seen.add(text.toLowerCase());
    out.push({ tone: reply.tone, text });
    if (out.length === SUGGESTED_REPLY_MAX) break;
  }
  return out;
}

export interface BriefWhy {
  kind: "quote" | "judgment";
  text: string;
}

export interface ReaderBrief {
  summary: string | null;
  why: BriefWhy | null;
  lane: LiveTier | null;
}

/**
 * The Brief's own parts (§7.3). Anything missing is left out, and with no
 * summary and no reason there is no Brief at all — never an empty box. The
 * suggested replies load on demand and are not part of this decision.
 */
export function readerBrief(input: {
  summary: string | null | undefined;
  why: BriefWhy | null | undefined;
  lane: LiveTier | null | undefined;
}): ReaderBrief | null {
  const summary = input.summary?.trim() || null;
  const why = input.why?.text?.trim() ? input.why : null;
  if (!summary && !why) return null;
  return { summary, why, lane: input.lane ?? null };
}

/** A chip fills the reply composer — never sends (§7.3). */
export function replyFromSuggestion(
  mail: {
    from: string;
    senderEmail?: string | null;
    subject: string | null;
    websiteForm?: WebsiteFormSource;
  },
  text: string,
): { to: string; subject: string; body: string } {
  const subject = (mail.subject ?? "").trim();
  return {
    // A website form's mail: the address its visitor left, or empty for the user to type.
    to: mail.websiteForm ? (mail.websiteForm.replyTo ?? "") : mail.senderEmail?.trim() || mail.from,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`.trim(),
    body: text,
  };
}

/** The Brief's open / closed state is remembered (§7.3). */
export const BRIEF_STORAGE_KEY = "klorn.mailV3.briefOpen";
export function parseBriefOpen(stored: string | null): boolean {
  return stored !== "0";
}

// ── W4 compose: From & undo send ────────────────────────────────────────────

export interface FromOption {
  /** `linkedInboxAccountId` on POST /api/email/compose: "primary" or an id. */
  value: string;
  label: string;
  email: string | null;
  /** A reconnect-needed account cannot send; it stays listed with the reason. */
  disabled: boolean;
}

/** An account mail cannot leave from is not offered; one to reconnect is, and says so. */
export function fromOptions(accounts: readonly AccountChipInfo[]): FromOption[] {
  return accounts
    .filter((account) => account.canSend !== false)
    .map((account) => ({
      value: account.scope,
      label: account.name,
      email: account.email,
      disabled: account.needsReconnect,
    }));
}

/**
 * What to say when no account can be offered: none is connected, or none of them
 * can send. Null while one can, or while the accounts are not known.
 */
export function noSenderKey(
  inboxes: readonly InboxOption[] | undefined,
): "mailV3.from.none" | "mailV3.from.notConnected" | null {
  if (!inboxes?.length || inboxes.some((inbox) => inbox.canSend !== false)) return null;
  return inboxes.some((inbox) => inbox.kind === "linked")
    ? "mailV3.from.none"
    : "mailV3.from.notConnected";
}

/** Where the last used From is remembered. */
export const LAST_FROM_STORAGE_KEY = "klorn.mailV3.lastFrom";

/**
 * MD-5: a new mail is sent from the account the list is scoped to, else the
 * last one used, else the primary — the first that can send. Null when no
 * account can send at all.
 */
export function defaultFrom(
  options: readonly FromOption[],
  prefs: { facet: string | null; lastUsed: string | null },
): string | null {
  const usable = (value: string | null) =>
    value !== null && options.some((option) => option.value === value && !option.disabled);
  if (prefs.facet && prefs.facet !== "all" && usable(prefs.facet)) return prefs.facet;
  if (usable(prefs.lastUsed)) return prefs.lastUsed;
  if (usable("primary")) return "primary";
  return options.find((option) => !option.disabled)?.value ?? null;
}

/**
 * The account the older compose dialog sends from: the one the user picked,
 * else the one the list is scoped to, else the primary. Until the accounts are
 * known, a list scoped to one account still names it, so its mail never leaves
 * from the primary unnoticed. Null = the server's default, the primary.
 */
export function dialogFrom(
  options: readonly FromOption[],
  prefs: { picked: string | null; facet: string | null },
): string | null {
  if (options.length === 0) {
    return prefs.picked ?? (prefs.facet === "all" ? null : prefs.facet);
  }
  if (options.some((option) => option.value === prefs.picked)) return prefs.picked;
  return defaultFrom(options, { facet: prefs.facet, lastUsed: null });
}

/** MD-6 / §2.1: the undo window when the server does not say. */
export const UNDO_SEND_DEFAULT_SECONDS = 10;

/** A 202 from /send, /compose or /:id/reply: the mail is held, not sent yet. */
export function isHeldSend(value: unknown): value is HeldSendResponse {
  if (!value || typeof value !== "object") return false;
  const held = value as Partial<HeldSendResponse>;
  return (
    held.held === true &&
    typeof held.outboxId === "string" &&
    held.outboxId !== "" &&
    typeof held.sendAt === "string"
  );
}

/** Whole seconds left to undo; 0 once the mail is on its way. */
export function undoSecondsLeft(sendAt: string, nowMs: number): number {
  const at = Date.parse(sendAt);
  if (Number.isNaN(at)) return 0;
  return Math.max(0, Math.ceil((at - nowMs) / 1000));
}

/** What a cancel answered: 200 taken back, 409 already left, 404 not (or no longer) there. */
export type CancelOutcome = "cancelled" | "too-late" | "gone" | "failed";
export function cancelOutcome(status: number): CancelOutcome {
  if (status >= 200 && status < 300) return "cancelled";
  if (status === 409) return "too-late";
  if (status === 404) return "gone";
  return "failed";
}

export function cancelHeldSendPath(outboxId: string): string {
  return `/api/email/outbox/${encodeURIComponent(outboxId)}/cancel`;
}

export function suggestedRepliesPath(emailId: string, pressed = false): string {
  return `/api/email/${encodeURIComponent(emailId)}/suggested-replies${pressed ? "?ask=1" : ""}`;
}

/** The HTTP status in an apiFetch error ("API 409: …"); null for anything else. */
export function apiErrorStatus(err: unknown): number | null {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const match = /^API (\d{3})\b/.exec(message);
  return match ? Number(match[1]) : null;
}

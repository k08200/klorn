/**
 * This week's share of the account's AI limit (GET /api/usage/share, api
 * billing/ai-share.ts). Free of React and Next imports so packages/api can test
 * it (the web package has no unit-test runner).
 */

export type AiShareState = "open" | "own_limit" | "paused_today" | "sorting_only" | "used_up";

export interface AiShare {
  percent: number;
  resetsAt: string;
  state: AiShareState;
  resumesAt: string | null;
  ownKey: boolean;
  /** The share of the account's limit the user allows themselves; null = none set. */
  ownSharePercent: number | null;
  /** The limit on the user's own key; null = no key, or its use is not measured. */
  ownKeyUse: OwnKeyUse | null;
  /** Extra usage; null = none left and none for sale to this account. */
  extra: ExtraShare | null;
}

/** In percent of the account's own week: over 100 is more than one week. */
export interface ExtraShare {
  leftPercent: number;
  packPercent: number;
  onSale: boolean;
}

/** `amount` is US cents for "usd", tokens for "tokens". */
export interface OwnKeyLimit {
  unit: "usd" | "tokens";
  amount: number;
}

export interface OwnKeyUse {
  limit: OwnKeyLimit | null;
  percent: number | null;
}

const STATES: Readonly<Record<AiShareState, true>> = {
  open: true,
  own_limit: true,
  paused_today: true,
  sorting_only: true,
  used_up: true,
};

function isPercent(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 100;
}

function parseOwnKeyUse(raw: unknown): OwnKeyUse | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { limit, percent } = raw as { limit?: Partial<OwnKeyLimit> | null; percent?: unknown };
  if (!limit) return { limit: null, percent: null };
  if (limit.unit !== "usd" && limit.unit !== "tokens") return null;
  if (typeof limit.amount !== "number" || !isPercent(percent)) return null;
  return { limit: { unit: limit.unit, amount: limit.amount }, percent };
}

function parseExtra(raw: unknown): ExtraShare | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { leftPercent, packPercent, onSale } = raw as Partial<Record<keyof ExtraShare, unknown>>;
  if (!isShareOfWeeks(leftPercent) || !isShareOfWeeks(packPercent)) return null;
  return { leftPercent, packPercent, onSale: onSale === true };
}

function isShareOfWeeks(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The sentence that says what is left, for the i18n `t`. */
export function leftoverOf({ leftPercent }: ExtraShare): [string, { percent: string }] {
  const key = leftPercent > 0 ? "extraUsage.left" : "extraUsage.none";
  return [key, { percent: String(leftPercent) }];
}

function isInstant(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/** The share, or null: not switched on for this user, an older API, or junk. */
export function parseAiShare(raw: unknown): AiShare | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const { percent, resetsAt, state, resumesAt, ownKey } = value;
  if (!isPercent(percent)) return null;
  if (!isInstant(resetsAt)) return null;
  if (typeof state !== "string" || !Object.hasOwn(STATES, state)) return null;
  return {
    percent,
    resetsAt,
    state: state as AiShareState,
    resumesAt: isInstant(resumesAt) ? resumesAt : null,
    ownKey: ownKey === true,
    ownSharePercent: isPercent(value.ownSharePercent) ? value.ownSharePercent : null,
    ownKeyUse: parseOwnKeyUse(value.ownKeyUse),
    extra: parseExtra(value.extra),
  };
}

/** "Monday, January 4 at 9:00 AM", in the reader's language and time zone. */
export function shareMoment(iso: string, locale: string, timeZone: string): string {
  const options: Intl.DateTimeFormatOptions = {
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  try {
    return new Date(iso).toLocaleString(locale, { ...options, timeZone });
  } catch {
    // An unknown zone name: the browser's own zone rather than nothing.
    return new Date(iso).toLocaleString(locale, options);
  }
}

/** The line under the bar when something waits; null while everything runs. */
export function shareStateKey(state: AiShareState): string | null {
  return state === "open" ? null : `aiShare.state.${state}`;
}

/**
 * With the user's own key nothing may run on Klorn's, and an empty bar would
 * read as "no use at all": then only the sentence about the key is shown.
 */
export function showsBar(share: AiShare): boolean {
  return !share.ownKey || share.percent > 0;
}

/** The shares offered for a limit of one's own, and the one in force if it is another. */
export function shareChoices(current: number | null): number[] {
  const offered = [75, 50, 25, 10];
  if (current === null || offered.includes(current)) return offered;
  return [...offered, current].sort((a, b) => b - a);
}

/** The bounds the API keeps (api billing/own-ai-limit.ts), as typed: dollars or tokens. */
const OWN_KEY_BOUNDS = {
  usd: { min: 0.01, max: 1_000 },
  tokens: { min: 1_000, max: 1_000_000_000 },
} as const;

/** What the user typed as a limit for their key, or null when it is not one. */
export function ownKeyLimitFrom(unit: OwnKeyLimit["unit"], typed: string): OwnKeyLimit | null {
  const number = Number(typed.replace(/[,\s]/g, ""));
  const { min, max } = OWN_KEY_BOUNDS[unit];
  if (typed.trim() === "" || !(number >= min && number <= max)) return null;
  return { unit, amount: Math.round(unit === "usd" ? number * 100 : number) };
}

/** The limit as it is typed: dollars for "usd". */
export function typedLimit(limit: OwnKeyLimit | null): string {
  if (!limit) return "";
  return String(limit.unit === "usd" ? limit.amount / 100 : limit.amount);
}

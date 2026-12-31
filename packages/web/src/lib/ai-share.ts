/**
 * This week's share of the account's AI limit (GET /api/usage/share, api
 * billing/ai-share.ts). Free of React and Next imports so packages/api can test
 * it (the web package has no unit-test runner).
 */

export type AiShareState = "open" | "paused_today" | "sorting_only" | "used_up";

export interface AiShare {
  percent: number;
  resetsAt: string;
  state: AiShareState;
  resumesAt: string | null;
  ownKey: boolean;
}

const STATES: Readonly<Record<AiShareState, true>> = {
  open: true,
  paused_today: true,
  sorting_only: true,
  used_up: true,
};

function isInstant(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

/** The share, or null: not switched on for this user, an older API, or junk. */
export function parseAiShare(raw: unknown): AiShare | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { percent, resetsAt, state, resumesAt, ownKey } = raw as Record<string, unknown>;
  if (typeof percent !== "number" || !(percent >= 0 && percent <= 100)) return null;
  if (!isInstant(resetsAt)) return null;
  if (typeof state !== "string" || !Object.hasOwn(STATES, state)) return null;
  return {
    percent,
    resetsAt,
    state: state as AiShareState,
    resumesAt: isInstant(resumesAt) ? resumesAt : null,
    ownKey: ownKey === true,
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

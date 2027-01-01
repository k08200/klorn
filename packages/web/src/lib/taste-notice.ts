/**
 * A weekly taste of the Free plan is used up (403 WEEKLY_TASTE_USED, api
 * billing/weekly-taste.ts). Whichever screen asked, lib/api.ts leaves the refusal
 * here and one card says it (components/taste-notice.tsx); the screen keeps what
 * the person wrote. Free of React imports so packages/api can test it.
 */

import type { TasteKind, TasteUsedError } from "@klorn/contract";

const KINDS: readonly TasteKind[] = ["reply_draft", "question", "from_mail", "summary", "bulk"];
const TASTE_USED = '"WEEKLY_TASTE_USED"';

export type TasteRefusal = Pick<TasteUsedError, "kind" | "limit" | "resetsAt">;

/** The refusal in an apiFetch Error (`API 403: <body>`), or null. */
export function tasteRefusalOf(err: unknown): TasteRefusal | null {
  const message = err instanceof Error ? err.message : "";
  if (!message.startsWith("API 403: ") || !message.includes(TASTE_USED)) return null;
  try {
    const body = JSON.parse(message.slice("API 403: ".length)) as Partial<TasteUsedError>;
    if (body.code !== "WEEKLY_TASTE_USED" || typeof body.limit !== "number") return null;
    const kind = KINDS.find((known) => known === body.kind);
    if (!kind || Number.isNaN(Date.parse(body.resetsAt ?? ""))) return null;
    return { kind, limit: body.limit, resetsAt: body.resetsAt as string };
  } catch {
    return null;
  }
}

export const isTasteUsed = (err: unknown): boolean => tasteRefusalOf(err) !== null;

let current: TasteRefusal | null = null;
const listeners = new Set<() => void>();

function set(next: TasteRefusal | null): void {
  current = next;
  for (const listener of listeners) listener();
}

/** Called with every refused request; anything else is ignored. */
export function noteTasteRefusal(err: unknown): void {
  const refusal = tasteRefusalOf(err);
  if (refusal) set(refusal);
}
export const dismissTasteNotice = (): void => set(null);
export const tasteNotice = (): TasteRefusal | null => current;
export function onTasteNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** "Monday, January 4", in the user's own zone: when the week starts afresh. */
export function tasteDay(resetsAt: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone,
  }).format(new Date(resetsAt));
}

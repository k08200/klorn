/**
 * The mail D-n chip and the reader's deadline line (DUE_HORIZON, deadline plan
 * stage SD): pure words from a mail's v3 block. The server decides the bucket
 * and the day count in the user's zone (judge/v3/due-bucket.ts); the client
 * only words them, so every surface shows the same "D-2" for the same mail.
 *
 *   overdue    "Overdue · 2d" (danger)        today      "Due today" (warn)
 *   within24h  "D-1" (warn)                   thisWeek   "D-3 · Fri"
 *   nextWeek   "Next Tue"                     later      "12/30"
 *
 * The chip always carries words, never colour alone, and its aria label says
 * "Deadline" with the full date (WCAG 1.4.1 / 1.3.1). No bucket, no chip: a
 * mail without a deadline (or DUE_HORIZON off, which sends no bucket) shows
 * nothing new. Components: due-chip.tsx.
 */

import type { DueBucket, DueSource } from "@klorn/contract";

export type Translate = (key: string, params?: Record<string, string>) => string;

/** The fields of a v3 block the chip reads (V3ItemBlock). */
export interface DueFields {
  due: string | null;
  dueBucket?: DueBucket | null;
  dueDays?: number | null;
  dueEvidence?: string | null;
  dueSource?: DueSource | null;
  dueTimeKnown?: boolean;
}

export type DueTone = "danger" | "warn" | "neutral";

export interface DueChip {
  label: string;
  /** The chip's accessible name: "Deadline: D-3 · Fri, Friday, December 18, 6:00 PM". */
  aria: string;
  tone: DueTone;
}

export interface DueLine {
  chip: DueChip;
  /** The deadline in full, in the reader's zone. */
  when: string;
  iso: string;
  /** Where the deadline was read from; null when the server did not say. */
  source: string | null;
  /** The mail's own words, verbatim (render as a quote, never as Klorn's). */
  evidence: string | null;
}

const BUCKETS: ReadonlySet<string> = new Set([
  "overdue",
  "today",
  "within24h",
  "thisWeek",
  "nextWeek",
  "later",
]);

function validDate(iso: string | null): Date | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
}

function safeZone(timeZone: string | undefined): string | undefined {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

function part(
  at: Date,
  locale: string,
  timeZone: string | undefined,
  options: Intl.DateTimeFormatOptions,
  type: Intl.DateTimeFormatPartTypes,
): string {
  const parts = new Intl.DateTimeFormat(locale, { ...options, timeZone }).formatToParts(at);
  return parts.find((p) => p.type === type)?.value ?? "";
}

/** "Friday, December 18, 6:00 PM" in the given locale and zone; no hour when the mail gives none. */
export function dueWhen(at: Date, locale: string, timeZone?: string, timeKnown = true): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(timeKnown && { hour: "numeric", minute: "2-digit" }),
    timeZone: safeZone(timeZone),
  }).format(at);
}

/** The row's D-n chip; null when the mail has no deadline bucket. Pure. */
export function dueChipFor(
  block: DueFields | null | undefined,
  t: Translate,
  locale: string,
  timeZone?: string,
): DueChip | null {
  const bucket = block?.dueBucket;
  if (!block || !bucket || !BUCKETS.has(bucket)) return null;
  const at = validDate(block.due);
  if (!at) return null;
  const zone = safeZone(timeZone);
  const days =
    typeof block.dueDays === "number" && Number.isFinite(block.dueDays)
      ? Math.trunc(block.dueDays)
      : 0;
  const weekday = () => part(at, locale, zone, { weekday: "short" }, "weekday");
  let label: string;
  let tone: DueTone = "neutral";
  switch (bucket) {
    case "overdue": {
      const late = Math.abs(Math.min(days, 0));
      label =
        late === 0
          ? t("mailV3.due.chip.overdueToday")
          : t("mailV3.due.chip.overdue", { days: String(late) });
      tone = "danger";
      break;
    }
    case "today":
      label = t("mailV3.due.chip.today");
      tone = "warn";
      break;
    case "within24h":
      label = t("mailV3.due.chip.dayN", { days: String(Math.max(1, days)) });
      tone = "warn";
      break;
    case "thisWeek":
      label = t("mailV3.due.chip.thisWeek", {
        days: String(Math.max(1, days)),
        weekday: weekday(),
      });
      break;
    case "nextWeek":
      label = t("mailV3.due.chip.nextWeek", { weekday: weekday() });
      break;
    default:
      label = t("mailV3.due.chip.date", {
        month: part(at, locale, zone, { month: "numeric", day: "numeric" }, "month"),
        day: part(at, locale, zone, { month: "numeric", day: "numeric" }, "day"),
      });
  }
  return {
    label,
    aria: t("mailV3.due.chip.aria", { label, when: dueWhen(at, locale, zone, block.dueTimeKnown) }),
    tone,
  };
}

const SOURCE_KEY: Record<DueSource, string> = {
  decision: "mailV3.due.source.decision",
  ask: "mailV3.due.source.ask",
  commitment: "mailV3.due.source.commitment",
};

/** The reader's deadline line and its quote; null without a deadline bucket. Pure. */
export function dueLineFor(
  block: DueFields | null | undefined,
  t: Translate,
  locale: string,
  timeZone?: string,
): DueLine | null {
  const chip = dueChipFor(block, t, locale, timeZone);
  const at = validDate(block?.due ?? null);
  if (!block || !chip || !at) return null;
  const source = block.dueSource && SOURCE_KEY[block.dueSource];
  const evidence = block.dueEvidence?.replace(/\s+/g, " ").trim() || null;
  return {
    chip,
    when: dueWhen(at, locale, safeZone(timeZone), block.dueTimeKnown),
    iso: at.toISOString(),
    source: source ? t(source) : null,
    evidence,
  };
}

/**
 * The verdict the key-free path returns when the server runs facts and policy
 * v3 (PLAYGROUND_FACTS_ENABLED), and the wording of its reasons. Pure and
 * framework-free, unit-tested against the engine's own reason codes in
 * packages/api/src/__tests__/web-playground-facts.test.ts.
 */

import type { Tier } from "@klorn/contract";

export interface FactsReason {
  code: string;
  evidence: string | null;
  evidenceIn: "subject" | "body" | null;
  params: Readonly<Record<string, unknown>>;
}

export interface FactsVerdict {
  engine: "facts";
  tier: Tier;
  /** The deciding reason first. */
  reasons: FactsReason[];
  source: string;
  /** Null when a rule decided and no model ran. */
  model: string | null;
  timeZone: string;
  timeZoneFallback: boolean;
  /** A follow-up question to the model got no answer, so the lane rests on less. */
  incomplete: boolean;
  /** The result if the visitor knows the sender; null when that changes nothing. */
  ifSenderKnown: { address: string; tier: Tier; reasons: FactsReason[] } | null;
}

const LANES: readonly string[] = ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function toReason(v: unknown): FactsReason | null {
  if (!isRecord(v) || typeof v.code !== "string") return null;
  return {
    code: v.code,
    evidence: typeof v.evidence === "string" && v.evidence.trim() ? v.evidence : null,
    evidenceIn: v.evidenceIn === "subject" || v.evidenceIn === "body" ? v.evidenceIn : null,
    params: isRecord(v.params) ? v.params : {},
  };
}

const toReasons = (v: unknown[]): FactsReason[] =>
  v.map(toReason).filter((r): r is FactsReason => r !== null);

const isLane = (v: unknown): v is Tier => typeof v === "string" && LANES.includes(v);

function toKnownSender(v: unknown): FactsVerdict["ifSenderKnown"] {
  if (!isRecord(v) || typeof v.address !== "string" || !v.address.trim()) return null;
  if (!isLane(v.tier) || !Array.isArray(v.reasons)) return null;
  return { address: v.address, tier: v.tier, reasons: toReasons(v.reasons) };
}

/** The verdict, or null when the body is not one. */
export function parseFactsVerdict(data: unknown): FactsVerdict | null {
  if (!isRecord(data) || data.engine !== "facts" || !Array.isArray(data.reasons)) return null;
  if (!isLane(data.tier)) return null;
  return {
    engine: "facts",
    tier: data.tier,
    reasons: toReasons(data.reasons),
    source: typeof data.source === "string" ? data.source : "facts",
    model: typeof data.model === "string" && data.model.trim() ? data.model : null,
    timeZone: typeof data.timeZone === "string" ? data.timeZone : "UTC",
    timeZoneFallback: data.timeZoneFallback === true,
    incomplete: data.incomplete === true,
    ifSenderKnown: toKnownSender(data.ifSenderKnown),
  };
}

export type SenderAnswer = "yes" | "unsure" | null;

/** Marks a "Wrong lane?" report about a result that rests on the visitor's answer. */
export const SENDER_YES_SOURCE = "facts:sender-yes";

/**
 * The verdict to show after the visitor's answer. Only a "yes" changes it, and
 * never for a mail that looks like a scam, whatever the server sent.
 */
export function withSenderAnswer<T extends FactsVerdict>(verdict: T, answer: SenderAnswer): T {
  const known = verdict.ifSenderKnown;
  if (answer !== "yes" || !known || looksLikeScam(verdict)) return verdict;
  return { ...verdict, tier: known.tier, reasons: known.reasons, source: SENDER_YES_SOURCE };
}

const SENTENCE_CODES = new Set([
  "pinned",
  "manual_override",
  "sender_pattern",
  "learned_rule",
  "event",
  "risk",
  "ask_due_soon",
  "addressed_to_me",
  "ask",
  "thread_turn_mine",
  "transaction_action",
  "kind",
  "transaction_record",
  "bulk",
  "default_queue",
  "ambiguous",
  "spam_floor",
  "held_budget",
  "relationship",
  "first_contact",
]);
const RISK_SENTENCES = new Set(["phishing_suspect", "payment_failed", "security_alert"]);
const KIND_SENTENCES = new Set([
  "personal",
  "work_thread",
  "notification",
  "newsletter",
  "promotion",
  "receipt",
  "meeting",
]);

export interface ReasonLine {
  /** An i18n key. */
  key: string;
  vars?: { due: string };
  quote: string | null;
  quoteIn: "subject" | "body";
}

function formatDue(due: unknown, locale: string, timeZone: string): string | null {
  if (typeof due !== "string") return null;
  const at = new Date(due);
  if (Number.isNaN(at.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(at);
  } catch {
    return null;
  }
}

/** A bare "2026-12-25": the day is known and no hour is claimed. */
function formatDay(day: unknown, locale: string): string | null {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(at);
  } catch {
    return null;
  }
}

function sentenceOf(r: FactsReason, locale: string, timeZone: string) {
  const base = `playground.reason.${r.code}`;
  if (r.code === "risk" && RISK_SENTENCES.has(String(r.params.risk))) {
    return { key: `${base}.${r.params.risk}` };
  }
  if (r.code === "kind" && KIND_SENTENCES.has(String(r.params.kind))) {
    return { key: `${base}.${r.params.kind}` };
  }
  if (r.code === "ask" || r.code === "ask_due_soon") {
    if (r.params.due === undefined && r.params.dueToday === true) return { key: `${base}.today` };
    const due = formatDue(r.params.due, locale, timeZone) ?? formatDay(r.params.dueDay, locale);
    if (due) return { key: `${base}.due`, vars: { due } };
  }
  return { key: base };
}

const isScamReason = (r: FactsReason) => r.code === "risk" && r.params.risk === "phishing_suspect";

export function looksLikeScam(verdict: FactsVerdict): boolean {
  return verdict.reasons.some(isScamReason);
}

/**
 * One plain sentence per reason, the deciding one first. A scam warning always
 * leads: it is what the reader has to know, even when an ask chose the lane. A
 * code this build does not know is left out, never shown raw.
 */
export function reasonLines(verdict: FactsVerdict, locale: string): ReasonLine[] {
  const known = verdict.reasons.filter((r) => SENTENCE_CODES.has(r.code));
  const ordered = [...known.filter(isScamReason), ...known.filter((r) => !isScamReason(r))];
  return ordered.map((r) => ({
    ...sentenceOf(r, locale, verdict.timeZone),
    quote: r.evidence,
    quoteIn: r.evidenceIn ?? "body",
  }));
}

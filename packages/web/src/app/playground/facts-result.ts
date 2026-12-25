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

/** The verdict, or null when the body is not one. */
export function parseFactsVerdict(data: unknown): FactsVerdict | null {
  if (!isRecord(data) || data.engine !== "facts" || !Array.isArray(data.reasons)) return null;
  if (typeof data.tier !== "string" || !LANES.includes(data.tier)) return null;
  return {
    engine: "facts",
    tier: data.tier as Tier,
    reasons: data.reasons.map(toReason).filter((r): r is FactsReason => r !== null),
    source: typeof data.source === "string" ? data.source : "facts",
    model: typeof data.model === "string" && data.model.trim() ? data.model : null,
    timeZone: typeof data.timeZone === "string" ? data.timeZone : "UTC",
    timeZoneFallback: data.timeZoneFallback === true,
  };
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

function sentenceOf(r: FactsReason, locale: string, timeZone: string) {
  const base = `playground.reason.${r.code}`;
  if (r.code === "risk" && RISK_SENTENCES.has(String(r.params.risk))) {
    return { key: `${base}.${r.params.risk}` };
  }
  if (r.code === "kind" && KIND_SENTENCES.has(String(r.params.kind))) {
    return { key: `${base}.${r.params.kind}` };
  }
  if (r.code === "ask" || r.code === "ask_due_soon") {
    const due = formatDue(r.params.due, locale, timeZone);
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

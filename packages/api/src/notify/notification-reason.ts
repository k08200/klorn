/**
 * Why a mail rang (NC1, contract NotificationReason): one rule for the
 * notification center row and every channel's push content
 * (mail-push-content.ts reasonLine).
 *
 *   verified  only for a user under attention-engine policy v3
 *             (isJudgeV3PolicyEnabled), whose item stores structured reasons
 *             with verbatim evidence (judge/v3/reasons.ts). The evidence is
 *             re-checked here, on every read, as a substring of the mail's
 *             subject or body with judge/v3/evidence.ts verifyEvidence — the
 *             same normalisation, minimum weight and word-boundary rule the
 *             facts extractor applies. A quote that fails the check is never
 *             shown.
 *   otherwise AttentionItem.tierReason resolved for the reader (a stored key
 *             becomes copy in their language), verified false. The schema
 *             documents it as free text that may be model-written and is NOT
 *             a trust signal: clients present it as Klorn's call.
 *
 * Text and quote are plain text (tags, controls and bidi marks stripped).
 */

import type { NotificationReason } from "@klorn/contract";
import { prisma } from "../db.js";
import { resolveTierReason, TIER_REASON_MAX_CHARS } from "../judge/tier-reason-strings.js";
import { buildEvidenceHaystack, verifyEvidence } from "../judge/v3/evidence.js";
import { FACTS_BODY_CAP } from "../judge/v3/facts-prompt.js";
import { MAX_EVIDENCE_CHARS } from "../judge/v3/facts-schema.js";
import { toV3ItemRow, V3_ITEM_SELECT, type V3ItemRow, v3ItemWire } from "../judge/v3/item-wire.js";
import { dropIdle, keep, keptRow, touch } from "../kept-rows-memory.js";
import { plainLine } from "./mail-push-content.js";

/** The item columns a reason is built from. */
export interface ReasonItemRow extends V3ItemRow {
  tierReason: string | null;
}

/** Prisma select for ReasonItemRow. */
export const REASON_ITEM_SELECT = { tierReason: true, ...V3_ITEM_SELECT } as const;

/**
 * How much of a stored body is searched: the facts extractor quotes from the
 * first FACTS_BODY_CAP * 2 characters it scans, so a quote it produced lies
 * inside this prefix.
 */
const BODY_SEARCH_CHARS = FACTS_BODY_CAP * 2;

/**
 * At most this many bodies are read per batch (each up to the 50k stored
 * cap). A mail past it keeps its quote unverified: the short reason shows.
 */
export const MAX_BODY_READS = 50;

/**
 * Under policy v3: the stored quote of the first reason that has one — the
 * deciding reason, or the one a hold put first. Re-parsed and cleaned by
 * v3ItemWire, so a manual override, an agent's lane or a policy version this
 * server does not know yields none.
 */
export function reasonEvidence(
  item: ReasonItemRow,
  opts: { subject: string | null; now: Date },
): string | null {
  const wire = v3ItemWire(toV3ItemRow(item), { rank: null, subject: opts.subject, now: opts.now });
  return wire.reasons.find((r) => r.evidence)?.evidence ?? null;
}

export interface ReasonMailText {
  subject: string | null;
  body: string | null;
}

/** The reason for one mail. Pure. */
export function notificationReason(input: {
  tierReason: string | null;
  evidence: string | null;
  mail: ReasonMailText | null;
  language: string;
  /** What verifiedQuote gave for this evidence and mail, where it is known. */
  quote?: VerifiedQuote | null;
}): NotificationReason | null {
  const text = plainLine(
    resolveTierReason(input.tierReason, input.language),
    TIER_REASON_MAX_CHARS,
  );
  const quote = input.quote === undefined ? verifiedQuote(input.evidence, input.mail) : input.quote;
  if (quote) return { text: text || quote.quote, verified: true, ...quote };
  return text ? { text, verified: false } : null;
}

interface VerifiedQuote {
  quote: string;
  quoteIn: "subject" | "body";
}

/**
 * The quote as shown, only when THAT text verifies: cleaning (tags, controls,
 * format characters) runs first, so a quote is never shown that is not in the
 * mail as the user would read it.
 */
function verifiedQuote(evidence: string | null, mail: ReasonMailText | null): VerifiedQuote | null {
  if (!evidence || !mail) return null;
  const quote = plainLine(evidence, MAX_EVIDENCE_CHARS);
  if (!quote) return null;
  const body = mail.body ? mail.body.slice(0, BODY_SEARCH_CHARS) : null;
  if (!verifyEvidence(quote, buildEvidenceHaystack(mail.subject, body))) return null;
  const inSubject = verifyEvidence(quote, buildEvidenceHaystack(mail.subject, null));
  return { quote, quoteIn: inSubject ? "subject" : "body" };
}

/** A mail to explain. `body` / `snippet` when the caller already holds them. */
export interface MailForReason {
  /** EmailMessage.id */
  id: string;
  subject: string | null;
  body?: string | null;
  snippet?: string | null;
  /** EmailMessage.updatedAt: a quote checked in the body is then not checked again. */
  updatedAt?: Date;
}

/**
 * Reasons for a batch of the user's mails, keyed by EmailMessage.id (null:
 * nothing to say). `items` are the user's items keyed by their mail id. At
 * most one query: the bodies of the mails whose quote is not already proven
 * by the subject and whose body the caller did not pass, scoped to the user.
 */
export async function reasonsForMail(
  userId: string,
  mails: readonly MailForReason[],
  items: ReadonlyMap<string, ReasonItemRow>,
  opts: { language: string; now: Date; policyUser: boolean },
): Promise<Map<string, NotificationReason | null>> {
  const evidenceOf = new Map<string, string>();
  if (opts.policyUser) {
    for (const mail of mails) {
      const item = items.get(mail.id);
      const evidence = item ? reasonEvidence(item, { subject: mail.subject, now: opts.now }) : null;
      if (evidence) evidenceOf.set(mail.id, evidence);
    }
  }
  const proven = knownQuotes(userId, mails, evidenceOf);
  const bodies = await loadBodies(
    userId,
    mails.filter(({ id }) => !proven.has(id)),
    evidenceOf,
  );
  keepQuotes(userId, mails, evidenceOf, bodies);
  const reasons = new Map<string, NotificationReason | null>();
  for (const mail of mails) {
    const item = items.get(mail.id);
    if (!item) {
      reasons.set(mail.id, null);
      continue;
    }
    reasons.set(
      mail.id,
      notificationReason({
        tierReason: item.tierReason,
        evidence: evidenceOf.get(mail.id) ?? null,
        mail: { subject: mail.subject, body: bodyText(mail, bodies) },
        language: opts.language,
        quote: proven.get(mail.id),
      }),
    );
  }
  return reasons;
}

/**
 * What the check of a quote in a mail's body gave, kept in memory while the mail
 * is as it was: the bell asks for the same reasons every minute, and a body is the
 * largest part of a mail.
 */
const quoteName = (userId: string, mailId: string, evidence: string) =>
  `quote\n${userId}\n${mailId}\n${evidence}`;

function knownQuotes(
  userId: string,
  mails: readonly MailForReason[],
  evidenceOf: ReadonlyMap<string, string>,
): Map<string, VerifiedQuote | null> {
  const now = Date.now();
  dropIdle(now);
  const known = new Map<string, VerifiedQuote | null>();
  for (const { id, body, updatedAt } of mails) {
    const evidence = evidenceOf.get(id);
    if (!evidence || !updatedAt || body !== undefined) continue;
    const name = quoteName(userId, id, evidence);
    const entry = keptRow(name);
    if (entry?.version !== String(updatedAt.getTime())) continue;
    touch(name, entry, now);
    known.set(id, entry.row as VerifiedQuote | null);
  }
  return known;
}

function keepQuotes(
  userId: string,
  mails: readonly MailForReason[],
  evidenceOf: ReadonlyMap<string, string>,
  bodies: ReadonlyMap<string, LoadedBody>,
): void {
  for (const mail of mails) {
    const evidence = evidenceOf.get(mail.id);
    const row = bodies.get(mail.id);
    // Written between the two reads: checked again next time.
    if (!evidence || !row || !mail.updatedAt) continue;
    const version = mail.updatedAt.getTime();
    if (row.updatedAt?.getTime() !== version) continue;
    const quote = verifiedQuote(evidence, { subject: mail.subject, body: bodyText(mail, bodies) });
    keep(quoteName(userId, mail.id, evidence), String(version), quote, Date.now());
  }
}

/** The body as the facts extractor saw it: the body, else the snippet. */
function bodyText(mail: MailForReason, loaded: ReadonlyMap<string, LoadedBody>): string | null {
  const row = mail.body !== undefined ? mail : (loaded.get(mail.id) ?? null);
  if (!row) return null;
  return row.body?.trim() ? row.body : (row.snippet ?? null);
}

interface LoadedBody {
  body: string | null;
  snippet: string | null;
  updatedAt: Date;
}

async function loadBodies(
  userId: string,
  mails: readonly MailForReason[],
  evidenceOf: ReadonlyMap<string, string>,
): Promise<Map<string, LoadedBody>> {
  const ids = mails
    .filter((m) => m.body === undefined && evidenceOf.has(m.id))
    .filter((m) => {
      const evidence = evidenceOf.get(m.id) ?? "";
      return !verifyEvidence(evidence, buildEvidenceHaystack(m.subject, null));
    })
    .slice(0, MAX_BODY_READS)
    .map((m) => m.id);
  if (ids.length === 0) return new Map();
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, body: true, snippet: true, updatedAt: true },
  });
  return new Map(rows.map(({ id, ...row }) => [id, row]));
}

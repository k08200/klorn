/**
 * Policy v3 beside v2 on real mail (LANE_BESIDE_V2, beside-flag.ts).
 *
 * The lane v3 would have given is worked out right after the facts are read,
 * while the mail is still at hand: its link and phone checks need the text,
 * which is not stored with the facts. It goes through decideLiveLane, the same
 * function that decides once v3 is live, so v2's shortcuts keep their lane here
 * too. What is kept is one lane word, the version and the milliseconds, inside
 * the AttentionFacts row's `signals`; no mail text and no new column.
 *
 * It runs after the v2 lane is written and in the facts queue, so it can neither
 * change that lane nor hold a mail up, and a failure leaves the facts as read.
 */

import type { LaneBesideResponse, LiveTier } from "@klorn/contract";
import { rolloutCohortUserIds } from "../../config.js";
import { db } from "../../db.js";
import { coercePlainBody } from "../../mail/email-text.js";
import { toLiveTier } from "../tiers.js";
import type { FactsExtraction } from "./facts-extractor.js";
import { judgeV3LivePolicyVersion } from "./flags.js";
import { decideLiveLane } from "./live-decision.js";
import type { RelationshipSnapshot } from "./relationship.js";
import type { ShadowMail } from "./shadow.js";

/** What is stored under `signals.beside`. */
export interface BesideMark {
  /** v2's lane when it was decided; a later move by the user does not change it. */
  v2: LiveTier;
  /** Null: no usable model answer, so live the v2 lane would have stood. */
  v3: LiveTier | null;
  differs: boolean;
  version: string;
  /** How long reading the facts took: what a live decision would wait. */
  ms: number;
}

export interface BesideInput {
  userId: string;
  mail: ShadowMail;
  v2Tier: string | null;
  extraction: FactsExtraction;
  relationship: RelationshipSnapshot | null;
  ms: number;
  now: Date;
}

/** Pure but for the clock: v3's lane as the live path would have decided it. */
export function markBeside(
  input: Omit<BesideInput, "userId" | "v2Tier">,
  v2: LiveTier,
  v2Source: string | null,
): BesideMark {
  const { mail, extraction, relationship, now } = input;
  const version = judgeV3LivePolicyVersion();
  const ms = Math.round(input.ms);
  if (!extraction.facts) return { v2, v3: null, differs: false, version, ms };
  const { lane } = decideLiveLane({
    v2Tier: v2,
    v2Source,
    email: {
      from: mail.from,
      subject: mail.subject ?? "",
      snippet: mail.snippet,
      body: coercePlainBody(mail.body, null),
      labels: mail.labels,
      hasListUnsubscribe: mail.hasListUnsubscribe ?? undefined,
    },
    receivedAt: mail.receivedAt,
    basis: { kind: "llm", facts: extraction.facts, relationship, signals: extraction.signals },
    decidedAt: now,
    senderAuthenticated: mail.senderAuthenticated,
    policyVersion: version,
  });
  return { v2, v3: lane, differs: lane !== v2, version, ms };
}

/** The extraction with the mark in its signals, or as it was when there is nothing to compare. */
export async function withBesideMark(input: BesideInput): Promise<FactsExtraction> {
  const { extraction, userId, mail } = input;
  try {
    const label = await db.decisionLabel.findFirst({
      where: { userId, source: "EMAIL", sourceId: mail.emailId },
      select: { shownTier: true, decidedBy: true },
    });
    const shown = label?.shownTier ?? input.v2Tier;
    if (!shown) return extraction;
    const beside = markBeside(input, toLiveTier(shown), label?.decidedBy ?? null);
    return { ...extraction, signals: { ...extraction.signals, beside } };
  } catch (err) {
    // Name only: a DB message can echo values.
    console.warn("[judge-v3] beside: not compared:", err instanceof Error ? err.name : "unknown");
    return extraction;
  }
}

const LANES: ReadonlySet<string> = new Set(["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"]);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A stored mark, or null for a row that was not compared. */
export function readBesideMark(signals: unknown): BesideMark | null {
  const m = isRecord(signals) ? signals.beside : null;
  if (!isRecord(m) || !LANES.has(String(m.v2))) return null;
  if (m.v3 !== null && !LANES.has(String(m.v3))) return null;
  return {
    v2: m.v2 as LiveTier,
    v3: m.v3 as LiveTier | null,
    differs: m.differs === true,
    version: String(m.version ?? "?").slice(0, 8),
    ms: typeof m.ms === "number" && Number.isFinite(m.ms) ? m.ms : 0,
  };
}

export interface BesideRow {
  signals: unknown;
  costUsd: number | null;
}

/** Counts over one day's rows. No ids, no mail text. */
export function summarizeBeside(rows: readonly BesideRow[]) {
  const pairs: Record<string, number> = {};
  const rings = { v2: 0, v3: 0 };
  const versions = new Set<string>();
  const waits: number[] = [];
  let usd = 0;
  let compared = 0;
  let differ = 0;
  let noAnswer = 0;
  let notCompared = 0;
  for (const row of rows) {
    usd += row.costUsd ?? 0;
    const mark = readBesideMark(row.signals);
    if (!mark) {
      notCompared++;
      continue;
    }
    versions.add(mark.version);
    waits.push(mark.ms);
    if (mark.v2 === "PUSH") rings.v2++;
    // Live, v2's lane stands for a mail without an answer, and so does its ring.
    if ((mark.v3 ?? mark.v2) === "PUSH") rings.v3++;
    if (mark.v3 === null) {
      noAnswer++;
      continue;
    }
    compared++;
    if (!mark.differs) continue;
    differ++;
    const pair = `${mark.v2}>${mark.v3}`;
    pairs[pair] = (pairs[pair] ?? 0) + 1;
  }
  waits.sort((a, b) => a - b);
  const seconds = (share: number) =>
    waits.length === 0
      ? null
      : Math.round(
          (waits[Math.min(waits.length - 1, Math.floor(waits.length * share))] ?? 0) / 100,
        ) / 10;
  return {
    versions: [...versions].sort(),
    compared,
    differ,
    pairs,
    rings,
    noAnswer,
    notCompared,
    seconds: { half: seconds(0.5), p95: seconds(0.95) },
    usd: Math.round(usd * 10_000) / 10_000,
  };
}

const DAY_MS = 86_400_000;
/** More mails than the facts queue reads for one user in a day (V3_FACTS_USER_DAILY_MAX). */
const DAY_ROWS = 2_000;
const loggedDay = new Map<string, string>();

/** Test seam: what was logged is module state. */
export const resetBesideLogForTests = (): void => loggedDay.clear();

/**
 * One line for the last whole UTC day, once per day and process. A restart says
 * it again; the line names its day. The user appears by place in the cohort list.
 */
export async function logBesideDay(userId: string, now = new Date()): Promise<void> {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end.getTime() - DAY_MS);
  const day = start.toISOString().slice(0, 10);
  if (loggedDay.get(userId) === day) return;
  loggedDay.set(userId, day);
  try {
    const rows = await db.attentionFacts.findMany({
      where: { userId, source: "EMAIL", extractedAt: { gte: start, lt: end } },
      select: { signals: true, costUsd: true },
      take: DAY_ROWS,
    });
    const place = [...rolloutCohortUserIds()].indexOf(userId) + 1;
    console.log(
      `[judge-v3] beside v2, ${day}, cohort user ${place}: ${JSON.stringify(summarizeBeside(rows))}`,
    );
  } catch (err) {
    // Tried again on the next turn.
    loggedDay.delete(userId);
    throw err;
  }
}

/** How far back the owner's list goes, and how many mails it holds. */
export const BESIDE_LIST_DAYS = 14;
export const BESIDE_LIST_LIMIT = 200;

const RING_FIRST = (v2: LiveTier, v3: LiveTier) => (v2 === "PUSH" || v3 === "PUSH" ? 0 : 1);

/**
 * The owner's own mails where the lanes differ, by id: ring differences first,
 * then newest. `yours` is the lane the owner moved it to or confirmed, if they did.
 */
export async function loadBesideList(
  userId: string,
  now = new Date(),
): Promise<LaneBesideResponse> {
  const rows = await db.attentionFacts.findMany({
    where: {
      userId,
      source: "EMAIL",
      extractedAt: { gte: new Date(now.getTime() - BESIDE_LIST_DAYS * DAY_MS) },
      signals: { path: ["beside", "differs"], equals: true },
    },
    select: { sourceId: true, signals: true },
    orderBy: { extractedAt: "desc" },
    take: BESIDE_LIST_LIMIT,
  });
  const ids = rows.map((r) => r.sourceId);
  const [mails, labels] = await Promise.all([
    db.emailMessage.findMany({
      where: { userId, id: { in: ids } },
      select: { id: true, receivedAt: true },
    }),
    db.decisionLabel.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: ids }, outcome: { not: null } },
      select: { sourceId: true, outcome: true },
    }),
  ]);
  const receivedAt = new Map(mails.map((m) => [m.id, m.receivedAt]));
  const outcome = new Map(labels.map((l) => [l.sourceId, l.outcome]));
  const items = rows.flatMap(({ sourceId, signals }) => {
    const mark = readBesideMark(signals);
    const at = receivedAt.get(sourceId);
    if (!mark?.v3 || !at) return [];
    const said = /^(?:OVERRIDE|CONFIRM):(.+)$/.exec(outcome.get(sourceId) ?? "")?.[1];
    return [
      {
        emailId: sourceId,
        receivedAt: at.toISOString(),
        v2: mark.v2,
        v3: mark.v3,
        yours: said ? toLiveTier(said) : null,
      },
    ];
  });
  items.sort((a, b) => RING_FIRST(a.v2, a.v3) - RING_FIRST(b.v2, b.v3));
  return { items, days: BESIDE_LIST_DAYS, truncated: rows.length === BESIDE_LIST_LIMIT };
}

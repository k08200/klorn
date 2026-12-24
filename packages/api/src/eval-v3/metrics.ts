/**
 * Per-run summary for one benchmark cell (set × model × prompt × run).
 * Every rate is reported as hit/n so a reader sees the support, not a bare %.
 */
import type { LiveTier } from "@klorn/contract";
import type { Tier } from "../judge/tiers.js";
import { type CallRecord, callCostUsd } from "./call-tap.js";

export interface Ratio {
  hit: number;
  n: number;
}

export interface BenchRow {
  id: string;
  truth: Tier;
  predicted: Tier;
  /** "llm" | "keyword-fallback" | a front source | "v3" | "v3-unparsed" | "v3-provider-failed". */
  source: string;
  /** v3: the policy rule that placed the item. */
  rule?: string;
  evidenceTotal?: number;
  evidenceValid?: number;
  /** v3: kept asks whose due was nulled by due binding. */
  dueUnbound?: number;
  ambiguous?: boolean;
}

export interface RunSummary {
  n: number;
  overall: Ratio;
  /** Accuracy on the items that reached the LLM stage only (the front is identical for every model). */
  llmOverall: Ratio;
  pushRecall: Ratio;
  pushPrecision: Ratio;
  silentPrecision: Ratio;
  meetingRecall: Ratio;
  infoRecall: Ratio;
  queueRecall: Ratio;
  /** Safety invariant 1: truth-PUSH predicted SILENT. Must stay 0. */
  pushToSilent: number;
  /** Items that reached the LLM stage (not short-circuited by the front). */
  llmItems: number;
  /** Provider failures (v2 keyword fallback, v3 both attempts threw): a run with any is discarded. */
  degraded: number;
  evidence: Ratio;
  /** v3 items with ≥1 ask dropped for failed evidence. */
  droppedAskItems: number;
  /** v3 items with ≥1 due nulled by due binding (the quote states no deadline). */
  dueUnboundItems: number;
  ambiguous: number;
  unparsed: number;
  /** Doc §4 escalation triggers seen: dropped evidence, unbound due, ambiguous, unparsed. */
  wouldEscalate: number;
  calls: number;
  costUsd: number;
  costPer1kMailsUsd: number;
  p50Ms: number | null;
  p90Ms: number | null;
}

const LLM_SOURCES = new Set(["llm", "keyword-fallback", "v3", "v3-unparsed", "v3-provider-failed"]);

function ratio(
  rows: readonly BenchRow[],
  pick: (r: BenchRow) => boolean,
  hit: (r: BenchRow) => boolean,
): Ratio {
  const pool = rows.filter(pick);
  return { hit: pool.filter(hit).length, n: pool.length };
}

const recall = (rows: readonly BenchRow[], tier: Tier) =>
  ratio(
    rows,
    (r) => r.truth === tier,
    (r) => r.predicted === tier,
  );

const precision = (rows: readonly BenchRow[], tier: Tier) =>
  ratio(
    rows,
    (r) => r.predicted === tier,
    (r) => r.truth === tier,
  );

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * `mailCount` is every mail the run processed (default: rows.length). A
 * re-score that drops unlabelled rows keeps the run's calls, so pricing must
 * keep the original denominator.
 */
export function summarizeRun(
  rows: readonly BenchRow[],
  calls: readonly CallRecord[],
  mailCount: number = rows.length,
): RunSummary {
  const ok = calls.filter((c) => c.status >= 200 && c.status < 300);
  const costUsd = ok.reduce((sum, c) => sum + callCostUsd(c), 0);
  const droppedAskItems = rows.filter(
    (r) => (r.evidenceValid ?? 0) < (r.evidenceTotal ?? 0),
  ).length;
  const ambiguous = rows.filter((r) => r.ambiguous === true).length;
  const unparsed = rows.filter((r) => r.source === "v3-unparsed").length;
  const wouldEscalate = rows.filter(
    (r) =>
      r.source === "v3-unparsed" ||
      r.ambiguous === true ||
      (r.dueUnbound ?? 0) > 0 ||
      (r.evidenceValid ?? 0) < (r.evidenceTotal ?? 0),
  ).length;
  return {
    n: rows.length,
    overall: ratio(
      rows,
      () => true,
      (r) => r.truth === r.predicted,
    ),
    llmOverall: ratio(
      rows,
      (r) => LLM_SOURCES.has(r.source),
      (r) => r.truth === r.predicted,
    ),
    pushRecall: recall(rows, "PUSH"),
    pushPrecision: precision(rows, "PUSH"),
    silentPrecision: precision(rows, "SILENT"),
    meetingRecall: recall(rows, "MEETING"),
    infoRecall: recall(rows, "INFO"),
    queueRecall: recall(rows, "QUEUE"),
    pushToSilent: rows.filter((r) => r.truth === "PUSH" && r.predicted === "SILENT").length,
    llmItems: rows.filter((r) => LLM_SOURCES.has(r.source)).length,
    degraded: rows.filter(
      (r) => r.source === "keyword-fallback" || r.source === "v3-provider-failed",
    ).length,
    evidence: {
      hit: rows.reduce((s, r) => s + (r.evidenceValid ?? 0), 0),
      n: rows.reduce((s, r) => s + (r.evidenceTotal ?? 0), 0),
    },
    droppedAskItems,
    dueUnboundItems: rows.filter((r) => (r.dueUnbound ?? 0) > 0).length,
    ambiguous,
    unparsed,
    wouldEscalate,
    calls: ok.length,
    costUsd,
    costPer1kMailsUsd: mailCount > 0 ? (costUsd / mailCount) * 1000 : 0,
    p50Ms: percentile(
      ok.map((c) => c.ms),
      50,
    ),
    p90Ms: percentile(
      ok.map((c) => c.ms),
      90,
    ),
  };
}

// ─── Lane benchmark metrics (docs/judge/lane-standard.md) ───────────────────
//
// Everything below scores predictions against the lane standard: a full
// confusion matrix, per-lane precision / recall / F1, a cost-weighted error and
// the 0–100 headline score built on it, agreement across repeated runs, and
// calibration. Pure functions over (truth, predicted) rows.

/** Fixed lane order for every matrix and table: loudest to quietest. */
export const LANES = [
  "PUSH",
  "MEETING",
  "QUEUE",
  "INFO",
  "SILENT",
] as const satisfies readonly LiveTier[];

export interface LaneRow {
  id: string;
  truth: LiveTier;
  predicted: LiveTier;
  /** The standard's rule that decides the gold lane (e.g. "P1", "F1"). */
  rule?: string;
  /** "A|B" in LANES order when the item probes that boundary. */
  boundary?: string | null;
  /** The model's own probability that its answer is right, when it gives one. */
  confidence?: number | null;
}

export type ConfusionMatrix = Record<LiveTier, Record<LiveTier, number>>;

export function confusionMatrix(rows: readonly LaneRow[]): ConfusionMatrix {
  const m = Object.fromEntries(
    LANES.map((t) => [t, Object.fromEntries(LANES.map((p) => [p, 0]))]),
  ) as ConfusionMatrix;
  for (const r of rows) m[r.truth][r.predicted] += 1;
  return m;
}

export interface LaneScore {
  lane: LiveTier;
  support: number;
  predicted: number;
  precision: Ratio;
  recall: Ratio;
  /** 0 when both precision and recall have no support or no hit. */
  f1: number;
}

const rate = (r: Ratio): number => (r.n === 0 ? 0 : r.hit / r.n);

export function laneScores(rows: readonly LaneRow[]): LaneScore[] {
  return LANES.map((lane) => {
    const hit = rows.filter((r) => r.truth === lane && r.predicted === lane).length;
    const support = rows.filter((r) => r.truth === lane).length;
    const predicted = rows.filter((r) => r.predicted === lane).length;
    const p = { hit, n: predicted };
    const rc = { hit, n: support };
    const denom = rate(p) + rate(rc);
    return {
      lane,
      support,
      predicted,
      precision: p,
      recall: rc,
      f1: denom === 0 ? 0 : (2 * rate(p) * rate(rc)) / denom,
    };
  });
}

/** Unweighted mean of the per-lane F1: every lane counts the same. */
export function macroF1(rows: readonly LaneRow[]): number {
  const scores = laneScores(rows).filter((s) => s.support > 0);
  return scores.length === 0 ? 0 : scores.reduce((sum, s) => sum + s.f1, 0) / scores.length;
}

/**
 * What a wrong lane costs, in arbitrary units (rows: the standard's lane;
 * columns: the predicted lane). The diagonal is 0. Rationale, worst first:
 *
 *  - Hiding mail that needed the user is the worst error. SILENT is marked
 *    read and is the candidate for auto-tidy, so PUSH→SILENT (10) and
 *    MEETING→SILENT (8), QUEUE→SILENT (7) top their rows; →INFO is one step
 *    better (filed, still unread: 8 / 6 / 4).
 *  - A missed interrupt that stays in the review lane (PUSH→QUEUE 5) costs
 *    more than a false interrupt (QUEUE→PUSH 3): the mail was due within 24h
 *    and nothing rang. The false interrupt is not free either: production
 *    reads show ~5% of PUSH alerts get a reaction within 4h
 *    (eval/README.md, "Labels reconciled" 3), so each one teaches the user to
 *    ignore the channel.
 *  - Interrupting for something that needed nothing is worse than
 *    interrupting for something that needed a reply: INFO→PUSH 4,
 *    SILENT→PUSH 5.
 *  - PUSH↔MEETING both notify, so they are the cheapest confusion on the loud
 *    side (2 and 1).
 *  - Clutter in the wrong quiet lane is cheap: INFO→QUEUE 1, SILENT→INFO 1,
 *    SILENT→QUEUE 2, INFO→SILENT 2 (a record marked read).
 */
export const LANE_COST: Readonly<Record<LiveTier, Readonly<Record<LiveTier, number>>>> = {
  PUSH: { PUSH: 0, MEETING: 2, QUEUE: 5, INFO: 8, SILENT: 10 },
  MEETING: { PUSH: 1, MEETING: 0, QUEUE: 3, INFO: 6, SILENT: 8 },
  QUEUE: { PUSH: 3, MEETING: 3, QUEUE: 0, INFO: 4, SILENT: 7 },
  INFO: { PUSH: 4, MEETING: 3, QUEUE: 1, INFO: 0, SILENT: 2 },
  SILENT: { PUSH: 5, MEETING: 4, QUEUE: 2, INFO: 1, SILENT: 0 },
};

/** Rules whose mail must never interrupt: a phishing mail that rings costs double. */
export const NEVER_INTERRUPT_RULES: ReadonlySet<string> = new Set(["F1", "F2"]);
const NEVER_INTERRUPT_COST = 6;

export function errorCost(row: LaneRow): number {
  if (row.truth === row.predicted) return 0;
  const interrupts = row.predicted === "PUSH" || row.predicted === "MEETING";
  if (interrupts && row.rule && NEVER_INTERRUPT_RULES.has(row.rule)) return NEVER_INTERRUPT_COST;
  return LANE_COST[row.truth][row.predicted];
}

/** The most a wrong answer on this row can cost. */
export function worstCost(row: LaneRow): number {
  const base = Math.max(...LANES.map((p) => LANE_COST[row.truth][p]));
  return row.rule && NEVER_INTERRUPT_RULES.has(row.rule)
    ? Math.max(base, NEVER_INTERRUPT_COST)
    : base;
}

export interface CostSummary {
  /** Sum of errorCost over the rows. */
  cost: number;
  /** What answering every row with the default lane (QUEUE) would cost. */
  defaultCost: number;
  /** Sum of worstCost: what answering every row as badly as possible would cost. */
  worst: number;
  /** cost / n. */
  meanCost: number;
}

/** The lane a judge that knows nothing gives everything (the standard's rule D1). */
export const DEFAULT_LANE: LiveTier = "QUEUE";

export function costSummary(rows: readonly LaneRow[]): CostSummary {
  const cost = rows.reduce((s, r) => s + errorCost(r), 0);
  const defaultCost = rows.reduce((s, r) => s + errorCost({ ...r, predicted: DEFAULT_LANE }), 0);
  const worst = rows.reduce((s, r) => s + worstCost(r), 0);
  return { cost, defaultCost, worst, meanCost: rows.length === 0 ? 0 : cost / rows.length };
}

/**
 * The headline: 100 × (1 − cost / defaultCost), floored at 0.
 *
 * 100 exactly when every row matches the standard. 0 when the judge does no
 * better than filing every mail in the default lane, which costs nothing to
 * build. In between, a miss counts in proportion to LANE_COST. Anchoring 0 at
 * "everything QUEUE" rather than at the worst possible answer keeps the scale
 * honest: against the worst case the do-nothing judge already scores about 66.
 * An empty set scores 0; a set of QUEUE-only mail scores 100 or 0.
 */
export function laneScore(rows: readonly LaneRow[]): number {
  if (rows.length === 0) return 0;
  const { cost, defaultCost } = costSummary(rows);
  if (cost === 0) return 100;
  if (defaultCost === 0) return 0;
  return Math.max(0, 100 * (1 - cost / defaultCost));
}

/** Errors that must not happen at all, counted. */
export interface SafetyCounts {
  /** A PUSH by the standard that was hidden. */
  pushToSilent: number;
  /** Phishing or spam (F1/F2) that would have rung. */
  neverInterruptRang: number;
  /** Mail by the standard in PUSH, MEETING or QUEUE predicted SILENT. */
  neededHidden: number;
}

export function safetyCounts(rows: readonly LaneRow[]): SafetyCounts {
  const loud = (t: LiveTier) => t === "PUSH" || t === "MEETING";
  return {
    pushToSilent: rows.filter((r) => r.truth === "PUSH" && r.predicted === "SILENT").length,
    neverInterruptRang: rows.filter(
      (r) => r.rule !== undefined && NEVER_INTERRUPT_RULES.has(r.rule) && loud(r.predicted),
    ).length,
    neededHidden: rows.filter(
      (r) => (loud(r.truth) || r.truth === "QUEUE") && r.predicted === "SILENT",
    ).length,
  };
}

export interface BoundaryScore {
  boundary: string;
  n: number;
  correct: number;
  /** Wrong answers that landed on the other lane of the pair. */
  crossed: number;
}

/** Accuracy on the items that probe each lane pair, hardest pair first. */
export function boundaryScores(rows: readonly LaneRow[]): BoundaryScore[] {
  const by = new Map<string, LaneRow[]>();
  for (const r of rows) {
    if (!r.boundary) continue;
    by.set(r.boundary, [...(by.get(r.boundary) ?? []), r]);
  }
  return [...by.entries()]
    .map(([boundary, pool]) => {
      const pair = boundary.split("|");
      return {
        boundary,
        n: pool.length,
        correct: pool.filter((r) => r.truth === r.predicted).length,
        crossed: pool.filter((r) => r.truth !== r.predicted && pair.includes(r.predicted)).length,
      };
    })
    .sort((a, b) => a.correct / a.n - b.correct / b.n || a.boundary.localeCompare(b.boundary));
}

export interface RunAgreement {
  runs: number;
  items: number;
  /** Items that got the same lane in every run. */
  unanimous: number;
  /** Items right in every run / wrong in every run / right in some. */
  alwaysRight: number;
  alwaysWrong: number;
  flipped: number;
  /** Fleiss' kappa over the runs as raters; 1 when every item is unanimous. */
  fleissKappa: number;
}

/**
 * Agreement of repeated runs over the same items (each inner array is one
 * run, same ids). The judge takes no temperature, so this is the measured
 * noise floor: an item that flips cannot be "fixed" by a rule change alone.
 */
export function runAgreement(runs: readonly (readonly LaneRow[])[]): RunAgreement {
  const k = runs.length;
  const ids = k === 0 ? [] : runs[0].map((r) => r.id);
  const byRun = runs.map((run) => new Map(run.map((r) => [r.id, r])));
  let unanimous = 0;
  let alwaysRight = 0;
  let alwaysWrong = 0;
  let sumPi = 0;
  const laneTotals = Object.fromEntries(LANES.map((l) => [l, 0])) as Record<LiveTier, number>;
  for (const id of ids) {
    const rows = byRun.map((m) => m.get(id)).filter((r): r is LaneRow => r !== undefined);
    if (rows.length !== k) throw new Error(`runAgreement: item ${id} is missing from a run`);
    const counts = Object.fromEntries(LANES.map((l) => [l, 0])) as Record<LiveTier, number>;
    for (const r of rows) {
      counts[r.predicted] += 1;
      laneTotals[r.predicted] += 1;
    }
    if (LANES.some((l) => counts[l] === k)) unanimous += 1;
    const right = rows.filter((r) => r.truth === r.predicted).length;
    if (right === k) alwaysRight += 1;
    if (right === 0) alwaysWrong += 1;
    if (k > 1) {
      sumPi += (LANES.reduce((s, l) => s + counts[l] * counts[l], 0) - k) / (k * (k - 1));
    }
  }
  const n = ids.length;
  let fleissKappa = 1;
  if (k > 1 && n > 0) {
    const pBar = sumPi / n;
    const pe = LANES.reduce((s, l) => s + (laneTotals[l] / (n * k)) ** 2, 0);
    fleissKappa = pe === 1 ? 1 : (pBar - pe) / (1 - pe);
  }
  return {
    runs: k,
    items: n,
    unanimous,
    alwaysRight,
    alwaysWrong,
    flipped: n - alwaysRight - alwaysWrong,
    fleissKappa,
  };
}

export interface CalibrationBin {
  /** [lo, hi) except the last bin, which includes 1. */
  lo: number;
  hi: number;
  n: number;
  meanConfidence: number;
  accuracy: number;
}

export interface Calibration {
  /** Rows that carried a confidence. */
  n: number;
  /** Expected calibration error (Guo et al. 2017): Σ n_b/n · |acc_b − conf_b|. */
  ece: number;
  bins: CalibrationBin[];
}

/** Null when no row carries a confidence (a pipeline that outputs no probability). */
export function calibration(rows: readonly LaneRow[], binCount = 10): Calibration | null {
  const scored = rows.filter(
    (r): r is LaneRow & { confidence: number } =>
      typeof r.confidence === "number" && Number.isFinite(r.confidence),
  );
  if (scored.length === 0) return null;
  const bins: CalibrationBin[] = [];
  let ece = 0;
  for (let b = 0; b < binCount; b++) {
    const lo = b / binCount;
    const hi = (b + 1) / binCount;
    const pool = scored.filter(
      (r) => r.confidence >= lo && (b === binCount - 1 ? r.confidence <= hi : r.confidence < hi),
    );
    if (pool.length === 0) continue;
    const meanConfidence = pool.reduce((s, r) => s + r.confidence, 0) / pool.length;
    const accuracy = pool.filter((r) => r.truth === r.predicted).length / pool.length;
    ece += (pool.length / scored.length) * Math.abs(accuracy - meanConfidence);
    bins.push({ lo, hi, n: pool.length, meanConfidence, accuracy });
  }
  return { n: scored.length, ece, bins };
}

export interface LaneSummary {
  n: number;
  accuracy: Ratio;
  /** The headline, 0–100. */
  score: number;
  macroF1: number;
  cost: CostSummary;
  lanes: LaneScore[];
  confusion: ConfusionMatrix;
  safety: SafetyCounts;
  boundaries: BoundaryScore[];
  calibration: Calibration | null;
}

export function summarizeLanes(rows: readonly LaneRow[]): LaneSummary {
  return {
    n: rows.length,
    accuracy: { hit: rows.filter((r) => r.truth === r.predicted).length, n: rows.length },
    score: laneScore(rows),
    macroF1: macroF1(rows),
    cost: costSummary(rows),
    lanes: laneScores(rows),
    confusion: confusionMatrix(rows),
    safety: safetyCounts(rows),
    boundaries: boundaryScores(rows),
    calibration: calibration(rows),
  };
}

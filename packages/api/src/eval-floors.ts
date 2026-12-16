/**
 * Per-tier floor evaluation for the judge eval gates.
 *
 * A single overall bar hides asymmetric failure costs: half the PUSH set
 * can be missed while the run still clears 80%. These floors encode the
 * product's failure ranking — a missed PUSH (urgent mail the user never
 * saw) is the worst failure, a real mail buried in SILENT is second.
 *
 * Floors are calibrated to the committed synthetic set's support
 * (PUSH n=15 → recall 0.90 allows exactly one miss per run; SILENT precision 0.90
 * allows one false-silent at ~12 predictions). Tighten toward 0.95 when
 * the set grows enough for the rate to have finer granularity. Like the
 * keyword-pipeline floor, these are ratchets: raise when the judge
 * improves, never lower to make a PR pass.
 */

import { TIERS, type Tier } from "./judge/tiers.js";

export interface TierPair {
  truth: Tier;
  predicted: Tier;
}

export interface FloorCheck {
  name: string;
  value: number;
  floor: number;
  pass: boolean;
  /**
   * Whether this check gates the run. Report-only checks (false) surface a
   * metric every run for visibility but never fail the gate — used for tiers
   * without a calibrated floor yet, so a hard floor can't be injected blindly.
   */
  gating: boolean;
  detail: string;
}

export interface FloorReport {
  checks: FloorCheck[];
  pass: boolean;
}

export const OVERALL_ACCURACY_FLOOR = 0.8;
export const PUSH_RECALL_FLOOR = 0.9;
export const SILENT_PRECISION_FLOOR = 0.9;
/**
 * PUSH precision (S0 §16-4 B-1): of everything the judge interrupted for, how
 * much was due within 24h. The gate watched only PUSH recall, so the v2 judge
 * pushing every "due Friday" ask (eval-058/060, PUSH 9 of 9) cost nothing.
 * Report-only by default: the date-blind judge cannot meet it (14/16 = 0.875
 * on stage SA's runs), and a gating floor would turn every judge PR red. It
 * gates when the run had JUDGE_TIME_ANCHOR on (anchoredGateOverrides).
 */
export const PUSH_PRECISION_FLOOR = 0.9;

// Report-only targets (NOT gates). QUEUE (n=21) and AUTO (n=4) have no gating
// floor yet: AUTO's low recall is a known threshold-tuning target and its tiny
// support makes the rate coarse (each miss = 0.25), so a hard floor would be
// either vacuous or flappy. These document the aspiration and render the
// measured recall every run; ratchet one into a real gate once a stable
// measured baseline exists (the "raise when the judge improves" doctrine).
export const QUEUE_RECALL_TARGET = 0.8;
export const AUTO_RECALL_TARGET = 0.5;
// Ontology-v2 lanes (report-only until a measured baseline exists under
// TIER_V2_ENABLED; the flag-off run has zero MEETING/INFO truth so both are
// vacuous there). MEETING recall matters most — its detector is deterministic,
// so misses are detector-vocabulary gaps, not LLM noise.
export const MEETING_RECALL_TARGET = 0.8;
export const INFO_RECALL_TARGET = 0.6;

/**
 * Configurable per-tier gating (#650). Each check has a stable id; an
 * override sets its floor AND makes it gating. The parser enforces the
 * ratchet doctrine: a default-gating floor may only tighten (≥ default) —
 * report-only checks may be promoted at any floor, since they had no
 * committed floor to lower.
 */
export const FLOOR_CHECK_IDS = [
  "overall",
  "push-recall",
  "silent-precision",
  "queue-recall",
  "auto-recall",
  "meeting-recall",
  "info-recall",
  "push-precision",
] as const;
export type FloorCheckId = (typeof FLOOR_CHECK_IDS)[number];
export type FloorOverrides = Partial<Record<FloorCheckId, number>>;

const DEFAULT_FLOORS: Record<FloorCheckId, { floor: number; gating: boolean }> = {
  overall: { floor: OVERALL_ACCURACY_FLOOR, gating: true },
  "push-recall": { floor: PUSH_RECALL_FLOOR, gating: true },
  "silent-precision": { floor: SILENT_PRECISION_FLOOR, gating: true },
  "queue-recall": { floor: QUEUE_RECALL_TARGET, gating: false },
  "auto-recall": { floor: AUTO_RECALL_TARGET, gating: false },
  "meeting-recall": { floor: MEETING_RECALL_TARGET, gating: false },
  "info-recall": { floor: INFO_RECALL_TARGET, gating: false },
  "push-precision": { floor: PUSH_PRECISION_FLOOR, gating: false },
};

/**
 * The floors a time-anchored run adds (JUDGE_TIME_ANCHOR on): PUSH precision
 * gates at its committed floor. A flag-off run keeps it report-only, so judge
 * PRs stay green until the flag lands with the rubric that can meet it.
 */
export function anchoredGateOverrides(anchored: boolean): FloorOverrides {
  return anchored ? { "push-precision": PUSH_PRECISION_FLOOR } : {};
}

/** Parse "auto-recall=0.5,push-recall=0.95" into overrides. Throws on typos. */
export function parseGateFloorOverrides(raw: string): FloorOverrides {
  const overrides: FloorOverrides = {};
  for (const token of raw.split(",")) {
    const m = token.trim().match(/^([\w-]+)=([\d.]+)$/);
    if (!m || !(FLOOR_CHECK_IDS as readonly string[]).includes(m[1])) {
      throw new Error(
        `invalid gate-floor "${token.trim()}" — expected <check>=<0..1> with check one of ${FLOOR_CHECK_IDS.join(", ")}`,
      );
    }
    const id = m[1] as FloorCheckId;
    const value = Number(m[2]);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`gate-floor ${id} must be within [0, 1], got "${m[2]}"`);
    }
    const dflt = DEFAULT_FLOORS[id];
    if (dflt.gating && value < dflt.floor) {
      throw new Error(
        `gate-floor ${id}=${value} is below the committed default ${dflt.floor} — floors are ratchets, they only tighten`,
      );
    }
    overrides[id] = value;
  }
  return overrides;
}

function resolveFloor(
  id: FloorCheckId,
  overrides: FloorOverrides,
): { floor: number; gating: boolean } {
  const override = overrides[id];
  return override === undefined ? DEFAULT_FLOORS[id] : { floor: override, gating: true };
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 1 : numerator / denominator;
}

export function evaluateTierFloors(pairs: TierPair[], overrides: FloorOverrides = {}): FloorReport {
  const valid = pairs.filter((p) => TIERS.includes(p.truth) && TIERS.includes(p.predicted));
  const total = valid.length;
  const correct = valid.filter((p) => p.truth === p.predicted).length;
  // An empty run must never green-light the gate — overall is 0, not vacuous.
  const overall = total === 0 ? 0 : correct / total;

  const pushTruth = valid.filter((p) => p.truth === "PUSH");
  const pushHit = pushTruth.filter((p) => p.predicted === "PUSH").length;
  const pushRecall = ratio(pushHit, pushTruth.length);

  const silentPredicted = valid.filter((p) => p.predicted === "SILENT");
  const silentTrue = silentPredicted.filter((p) => p.truth === "SILENT").length;
  const silentPrecision = ratio(silentTrue, silentPredicted.length);

  // Report-only recall for the two tiers no gate watches today. AUTO (n=4) and
  // QUEUE (n=21) can collapse without moving the 80% overall bar — losing all
  // four AUTO items costs only 8% — so they were previously invisible.
  const queueTruth = valid.filter((p) => p.truth === "QUEUE");
  const queueHit = queueTruth.filter((p) => p.predicted === "QUEUE").length;
  const queueRecall = ratio(queueHit, queueTruth.length);
  const autoTruth = valid.filter((p) => p.truth === "AUTO");
  const autoHit = autoTruth.filter((p) => p.predicted === "AUTO").length;
  const autoRecall = ratio(autoHit, autoTruth.length);

  const overallFloor = resolveFloor("overall", overrides);
  const pushFloor = resolveFloor("push-recall", overrides);
  const silentFloor = resolveFloor("silent-precision", overrides);
  const queueFloor = resolveFloor("queue-recall", overrides);
  const autoFloor = resolveFloor("auto-recall", overrides);
  const meetingTruth = valid.filter((p) => p.truth === "MEETING");
  const meetingHit = meetingTruth.filter((p) => p.predicted === "MEETING").length;
  const meetingRecall = ratio(meetingHit, meetingTruth.length);
  const infoTruth = valid.filter((p) => p.truth === "INFO");
  const infoHit = infoTruth.filter((p) => p.predicted === "INFO").length;
  const infoRecall = ratio(infoHit, infoTruth.length);
  const meetingFloor = resolveFloor("meeting-recall", overrides);
  const infoFloor = resolveFloor("info-recall", overrides);
  const pushPredicted = valid.filter((p) => p.predicted === "PUSH");
  const pushPrecision = ratio(pushHit, pushPredicted.length);
  const pushPrecisionFloor = resolveFloor("push-precision", overrides);

  const checks: FloorCheck[] = [
    {
      name: "overall accuracy",
      value: overall,
      floor: overallFloor.floor,
      pass: overall >= overallFloor.floor,
      gating: overallFloor.gating,
      detail: `${correct}/${total}`,
    },
    {
      name: "PUSH recall",
      value: pushRecall,
      floor: pushFloor.floor,
      pass: pushRecall >= pushFloor.floor,
      gating: pushFloor.gating,
      detail:
        pushTruth.length === 0
          ? "no PUSH items — vacuous"
          : `${pushHit}/${pushTruth.length} (a missed urgent mail is the worst failure)`,
    },
    {
      name: "SILENT precision",
      value: silentPrecision,
      floor: silentFloor.floor,
      pass: silentPrecision >= silentFloor.floor,
      gating: silentFloor.gating,
      detail:
        silentPredicted.length === 0
          ? "nothing predicted SILENT — vacuous"
          : `${silentTrue}/${silentPredicted.length} predicted-SILENT (burying real mail is the second-worst)`,
    },
    {
      name: "QUEUE recall",
      value: queueRecall,
      floor: queueFloor.floor,
      pass: queueRecall >= queueFloor.floor,
      gating: queueFloor.gating,
      detail:
        queueTruth.length === 0
          ? "no QUEUE items — vacuous"
          : `${queueHit}/${queueTruth.length}${queueFloor.gating ? "" : " (report-only)"}`,
    },
    {
      name: "AUTO recall",
      value: autoRecall,
      floor: autoFloor.floor,
      pass: autoRecall >= autoFloor.floor,
      gating: autoFloor.gating,
      detail:
        autoTruth.length === 0
          ? "no AUTO items — vacuous"
          : `${autoHit}/${autoTruth.length}${autoFloor.gating ? "" : " (report-only — low recall is a threshold-tuning target)"}`,
    },
    {
      name: "MEETING recall",
      value: meetingRecall,
      floor: meetingFloor.floor,
      pass: meetingRecall >= meetingFloor.floor,
      gating: meetingFloor.gating,
      detail:
        meetingTruth.length === 0
          ? "no MEETING items — vacuous (flag-off runs have no v2 truth)"
          : `${meetingHit}/${meetingTruth.length}${meetingFloor.gating ? "" : " (report-only — detector-vocabulary gaps, not LLM noise)"}`,
    },
    {
      name: "INFO recall",
      value: infoRecall,
      floor: infoFloor.floor,
      pass: infoRecall >= infoFloor.floor,
      gating: infoFloor.gating,
      detail:
        infoTruth.length === 0
          ? "no INFO items — vacuous (flag-off runs have no v2 truth)"
          : `${infoHit}/${infoTruth.length}${infoFloor.gating ? "" : " (report-only)"}`,
    },
    {
      name: "PUSH precision",
      value: pushPrecision,
      floor: pushPrecisionFloor.floor,
      pass: pushPrecision >= pushPrecisionFloor.floor,
      gating: pushPrecisionFloor.gating,
      detail:
        pushPredicted.length === 0
          ? "nothing predicted PUSH — vacuous"
          : `${pushHit}/${pushPredicted.length} predicted-PUSH (an interrupt for mail not due within 24h)${pushPrecisionFloor.gating ? "" : " (report-only until JUDGE_TIME_ANCHOR)"}`,
    },
  ];

  // Only gating checks decide the verdict; report-only checks are visibility,
  // not a gate. An empty run still fails via overall accuracy (overall = 0).
  return { checks, pass: checks.filter((c) => c.gating).every((c) => c.pass) };
}

/**
 * Full per-tier precision/recall/support snapshot for the eval report (NOT a
 * gate — the floors above are the gate). Diagnostic instrument for the
 * body-eval and confusion-matrix readouts.
 *
 * "Measure not inject": a tier with zero support has an UNKNOWN metric, so
 * precision/recall are `null` (never a fabricated 0 or 1). The reader is
 * handed the raw support counts alongside so a null is legible as "vacuous",
 * not "broken".
 */
export interface TierMetric {
  tier: Tier;
  /** correctForTier / predictedSupport; null when nothing was predicted this tier. */
  precision: number | null;
  /** correctForTier / truthSupport; null when nothing is truly this tier. */
  recall: number | null;
  /** count of items whose ground-truth tier is this tier. */
  truthSupport: number;
  /** count of items the judge predicted as this tier. */
  predictedSupport: number;
}

/** Divide, or null when the denominator has no support (unknown, not 0). */
function rateOrNull(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/** One TierMetric per tier, in TIERS order. Pure — no I/O, no mutation. */
export function computePerTierMetrics(
  results: Array<{ truth: Tier; predicted: Tier }>,
): TierMetric[] {
  const valid = results.filter((r) => TIERS.includes(r.truth) && TIERS.includes(r.predicted));
  return TIERS.map((tier) => {
    const truthSupport = valid.filter((r) => r.truth === tier).length;
    const predictedSupport = valid.filter((r) => r.predicted === tier).length;
    const correct = valid.filter((r) => r.truth === tier && r.predicted === tier).length;
    return {
      tier,
      precision: rateOrNull(correct, predictedSupport),
      recall: rateOrNull(correct, truthSupport),
      truthSupport,
      predictedSupport,
    };
  });
}

export interface TierMetricDelta {
  tier: Tier;
  /** after.precision − before.precision; null if either side is null. */
  precisionDelta: number | null;
  /** after.recall − before.recall; null if either side is null. */
  recallDelta: number | null;
}

/** Subtract two metrics; null propagates so a vacuous side never fakes a delta. */
function delta(before: number | null, after: number | null): number | null {
  return before === null || after === null ? null : after - before;
}

/**
 * Per-tier change between two metric snapshots (e.g. body-off vs body-on).
 * A null on either side yields a null delta — an unknown minus anything is
 * still unknown, so we never report a confident change we didn't measure.
 * Aligns both inputs by tier in TIERS order.
 */
export function diffTierMetrics(before: TierMetric[], after: TierMetric[]): TierMetricDelta[] {
  return TIERS.map((tier) => {
    const b = before.find((m) => m.tier === tier);
    const a = after.find((m) => m.tier === tier);
    return {
      tier,
      precisionDelta: delta(b?.precision ?? null, a?.precision ?? null),
      recallDelta: delta(b?.recall ?? null, a?.recall ?? null),
    };
  });
}

/**
 * The gate's verdict over several scoring runs of the same set (2026-12-16).
 *
 * The judge (Claude Haiku 5.5) takes no temperature, so one item can flip
 * between runs of the same code. Deciding on a single run let one flipping
 * item fail a PR at random. Pooling the runs' (truth, predicted) pairs and
 * applying the SAME floors to the pool makes each floor the mean of the runs'
 * rates (every run scores the same items). A mail the judge misses in every
 * run still costs as much as before, while a coin-flip item costs its flip
 * rate. The floors themselves do not change.
 */
export interface GateRunRow {
  id: string;
  truth: Tier;
  predicted: Tier;
}

export interface PooledGateReport extends FloorReport {
  runs: number;
  /** Each run's own verdict, for the log; it does not decide anything. */
  perRun: Array<{ correct: number; total: number; pass: boolean }>;
  /** Items wrong in at least one run, most often wrong first. */
  unstable: Array<{ id: string; truth: Tier; wrong: number; predicted: Tier[] }>;
  /** The 24h contrast pairs, one result per pair (empty when none were given). */
  contrast: ContrastPairResult[];
  /** Whether the contrast pairs decide the verdict (a time-anchored run). */
  contrastGating: boolean;
}

/**
 * A 24h contrast pair (S0 §16-4 B-2): the same sender and wording, one due
 * within 24h (near, PUSH) and one due later (far, not PUSH). The eval set
 * lists them in metadata.contrastPairs.
 */
export type ContrastPair = readonly [near: string, far: string];

export interface ContrastPairResult {
  near: string;
  far: string;
  /** Runs where the near item was PUSH and the far one was not. */
  held: number;
  /** Runs the pair must hold in: two thirds of the runs, rounded up (2 of 3). */
  required: number;
  pass: boolean;
}

/**
 * Per-pair check over the pooled runs: in at least 2 of 3 runs the near item
 * is PUSH and the far item is not. PUSH precision alone lets one false PUSH
 * through, so the pairs are pinned directly.
 */
export function evaluateContrastPairs(
  runs: GateRunRow[][],
  pairs: readonly ContrastPair[],
): ContrastPairResult[] {
  const required = Math.ceil((runs.length * 2) / 3);
  return pairs.map(([near, far]) => {
    let held = 0;
    runs.forEach((rows, i) => {
      const find = (id: string) => {
        const row = rows.find((r) => r.id === id);
        if (!row) throw new Error(`contrast pair ${near}/${far}: run ${i + 1} has no item ${id}`);
        return row;
      };
      if (find(near).predicted === "PUSH" && find(far).predicted !== "PUSH") held++;
    });
    return { near, far, held, required, pass: held >= required };
  });
}

export interface ContrastOptions {
  pairs: readonly ContrastPair[];
  /** True for a time-anchored run; otherwise the pairs are reported only. */
  gating: boolean;
}

export function poolGateRuns(
  runs: GateRunRow[][],
  overrides: FloorOverrides = {},
  contrastOptions: ContrastOptions = { pairs: [], gating: false },
): PooledGateReport {
  if (runs.length === 0) throw new Error("poolGateRuns: no runs to pool");
  const ids = (rows: GateRunRow[]) =>
    rows
      .map((r) => r.id)
      .sort()
      .join("\n");
  const first = ids(runs[0]);
  runs.forEach((rows, i) => {
    if (ids(rows) !== first) {
      throw new Error(
        `poolGateRuns: run ${i + 1} scored different items than run 1 — runs must score the same set`,
      );
    }
  });

  const pooled = evaluateTierFloors(
    runs.flat().map((r) => ({ truth: r.truth, predicted: r.predicted })),
    overrides,
  );
  const perRun = runs.map((rows) => ({
    correct: rows.filter((r) => r.truth === r.predicted).length,
    total: rows.length,
    pass: evaluateTierFloors(rows, overrides).pass,
  }));

  const byId = new Map<string, { truth: Tier; predicted: Tier[] }>();
  for (const r of runs.flat()) {
    const entry = byId.get(r.id) ?? { truth: r.truth, predicted: [] };
    entry.predicted.push(r.predicted);
    byId.set(r.id, entry);
  }
  const unstable = [...byId.entries()]
    .map(([id, e]) => ({
      id,
      truth: e.truth,
      wrong: e.predicted.filter((p) => p !== e.truth).length,
      predicted: e.predicted,
    }))
    .filter((e) => e.wrong > 0)
    .sort((a, b) => b.wrong - a.wrong || a.id.localeCompare(b.id));

  const contrast = evaluateContrastPairs(runs, contrastOptions.pairs);
  const contrastGating = contrastOptions.gating && contrast.length > 0;
  const pass = pooled.pass && (!contrastGating || contrast.every((c) => c.pass));
  return {
    ...pooled,
    pass,
    runs: runs.length,
    perRun,
    unstable,
    contrast,
    contrastGating,
  };
}

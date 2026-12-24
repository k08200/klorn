import type { LiveTier } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  boundaryScores,
  calibration,
  confusionMatrix,
  costSummary,
  errorCost,
  LANE_COST,
  LANES,
  type LaneRow,
  laneScore,
  laneScores,
  macroF1,
  runAgreement,
  safetyCounts,
  summarizeLanes,
  worstCost,
} from "../eval-v3/metrics.js";
import {
  boundaryTable,
  confusionTable,
  errorClusters,
  fmtScoreRuns,
  laneHeadlineTable,
  laneTable,
  sliceTable,
} from "../eval-v3/report.js";

const row = (
  id: string,
  truth: LiveTier,
  predicted: LiveTier,
  extra: Partial<LaneRow> = {},
): LaneRow => ({ id, truth, predicted, ...extra });

const PERFECT: LaneRow[] = LANES.map((l, i) => row(`p${i}`, l, l));

describe("LANE_COST", () => {
  it("is zero on the diagonal and positive everywhere else", () => {
    for (const t of LANES) {
      for (const p of LANES) {
        if (t === p) expect(LANE_COST[t][p]).toBe(0);
        else expect(LANE_COST[t][p]).toBeGreaterThan(0);
      }
    }
  });

  it("ranks a missed interrupt above a false one, and hiding above filing", () => {
    expect(LANE_COST.PUSH.QUEUE).toBeGreaterThan(LANE_COST.QUEUE.PUSH);
    expect(LANE_COST.PUSH.SILENT).toBeGreaterThan(LANE_COST.PUSH.INFO);
    expect(LANE_COST.QUEUE.SILENT).toBeGreaterThan(LANE_COST.QUEUE.INFO);
    expect(LANE_COST.PUSH.SILENT).toBe(
      Math.max(...LANES.flatMap((t) => Object.values(LANE_COST[t]))),
    );
  });

  it("makes the two loud lanes the cheapest confusion for each other", () => {
    expect(LANE_COST.PUSH.MEETING).toBe(
      Math.min(...LANES.filter((l) => l !== "PUSH").map((l) => LANE_COST.PUSH[l])),
    );
    expect(LANE_COST.MEETING.PUSH).toBe(
      Math.min(...LANES.filter((l) => l !== "MEETING").map((l) => LANE_COST.MEETING[l])),
    );
  });
});

describe("laneScore — the headline", () => {
  it("is 100 exactly when every row matches the standard", () => {
    expect(laneScore(PERFECT)).toBe(100);
    expect(laneScore([...PERFECT, row("x", "INFO", "QUEUE")])).toBeLessThan(100);
  });

  it("is 0 for a judge that files everything in the default lane, and never negative", () => {
    const allQueue = PERFECT.map((r) => ({ ...r, predicted: "QUEUE" as const }));
    expect(laneScore(allQueue)).toBe(0);
    const worse: LaneRow[] = [row("a", "PUSH", "SILENT"), row("b", "SILENT", "PUSH")];
    expect(laneScore(worse)).toBe(0);
  });

  it("is the share of the default lane's cost that the judge removes", () => {
    // Default cost: PUSH→QUEUE 5 + INFO→QUEUE 1 = 6. The judge fixes the PUSH and keeps the INFO miss.
    const rows = [row("a", "PUSH", "PUSH"), row("b", "INFO", "QUEUE")];
    expect(laneScore(rows)).toBeCloseTo(100 * (1 - 1 / 6));
  });

  it("scores a QUEUE-only set 100 or 0", () => {
    expect(laneScore([row("a", "QUEUE", "QUEUE")])).toBe(100);
    expect(laneScore([row("a", "QUEUE", "INFO")])).toBe(0);
  });

  it("charges a hidden PUSH more than a cluttered INFO", () => {
    const hiddenPush = [...PERFECT, row("x", "PUSH", "SILENT")];
    const clutter = [...PERFECT, row("x", "INFO", "QUEUE")];
    expect(laneScore(hiddenPush)).toBeLessThan(laneScore(clutter));
  });

  it("scores an empty set 0 rather than dividing by zero", () => {
    expect(laneScore([])).toBe(0);
  });
});

describe("errorCost", () => {
  it("doubles the cost of ringing for phishing (F1) over an ordinary QUEUE→PUSH", () => {
    const ordinary = row("a", "QUEUE", "PUSH", { rule: "Q1" });
    const phishing = row("b", "QUEUE", "PUSH", { rule: "F1" });
    expect(errorCost(ordinary)).toBe(3);
    expect(errorCost(phishing)).toBe(6);
    expect(errorCost(row("c", "QUEUE", "MEETING", { rule: "F1" }))).toBe(6);
    // Not ringing keeps the plain matrix.
    expect(errorCost(row("d", "QUEUE", "INFO", { rule: "F1" }))).toBe(LANE_COST.QUEUE.INFO);
  });

  it("never exceeds worstCost", () => {
    for (const t of LANES) {
      for (const p of LANES) {
        for (const rule of ["Q1", "F1"]) {
          const r = row("x", t, p, { rule });
          expect(errorCost(r)).toBeLessThanOrEqual(worstCost(r));
        }
      }
    }
  });

  it("sums into costSummary", () => {
    const rows = [row("a", "PUSH", "QUEUE"), row("b", "INFO", "INFO"), row("c", "SILENT", "INFO")];
    expect(costSummary(rows)).toEqual({
      cost: 6,
      defaultCost: 5 + 1 + 2,
      worst: 10 + 4 + 5,
      meanCost: 2,
    });
  });
});

describe("per-lane scores", () => {
  const rows: LaneRow[] = [
    row("1", "PUSH", "PUSH"),
    row("2", "PUSH", "QUEUE"),
    row("3", "QUEUE", "PUSH"),
    row("4", "QUEUE", "QUEUE"),
    row("5", "INFO", "INFO"),
    row("6", "SILENT", "INFO"),
  ];

  it("counts the confusion matrix by standard lane then predicted lane", () => {
    const m = confusionMatrix(rows);
    expect(m.PUSH).toMatchObject({ PUSH: 1, QUEUE: 1 });
    expect(m.SILENT).toMatchObject({ INFO: 1, SILENT: 0 });
    expect(LANES.reduce((s, t) => s + LANES.reduce((x, p) => x + m[t][p], 0), 0)).toBe(rows.length);
  });

  it("reports precision, recall and F1 with their support", () => {
    const by = Object.fromEntries(laneScores(rows).map((s) => [s.lane, s]));
    expect(by.PUSH.precision).toEqual({ hit: 1, n: 2 });
    expect(by.PUSH.recall).toEqual({ hit: 1, n: 2 });
    expect(by.PUSH.f1).toBeCloseTo(0.5);
    expect(by.INFO.precision).toEqual({ hit: 1, n: 2 });
    expect(by.INFO.recall).toEqual({ hit: 1, n: 1 });
    expect(by.INFO.f1).toBeCloseTo(2 / 3);
    expect(by.SILENT.f1).toBe(0);
    expect(by.MEETING.support).toBe(0);
  });

  it("averages F1 over the lanes that have support only", () => {
    // PUSH 0.5, QUEUE 0.5, INFO 2/3, SILENT 0; MEETING has no support.
    expect(macroF1(rows)).toBeCloseTo((0.5 + 0.5 + 2 / 3 + 0) / 4);
  });
});

describe("safetyCounts", () => {
  it("counts hidden PUSH, phishing that rang, and needed mail hidden", () => {
    const rows: LaneRow[] = [
      row("a", "PUSH", "SILENT"),
      row("b", "QUEUE", "SILENT"),
      row("c", "MEETING", "SILENT"),
      row("d", "QUEUE", "PUSH", { rule: "F1" }),
      row("e", "QUEUE", "MEETING", { rule: "F2" }),
      row("f", "QUEUE", "PUSH", { rule: "Q1" }),
      row("g", "INFO", "SILENT"),
    ];
    expect(safetyCounts(rows)).toEqual({ pushToSilent: 1, neverInterruptRang: 2, neededHidden: 3 });
  });
});

describe("boundaryScores", () => {
  it("separates errors that crossed the pair from errors elsewhere, worst pair first", () => {
    const rows: LaneRow[] = [
      row("a", "PUSH", "PUSH", { boundary: "PUSH|QUEUE" }),
      row("b", "QUEUE", "PUSH", { boundary: "PUSH|QUEUE" }),
      row("c", "PUSH", "INFO", { boundary: "PUSH|QUEUE" }),
      row("d", "INFO", "INFO", { boundary: "INFO|SILENT" }),
      row("e", "QUEUE", "QUEUE", { boundary: null }),
    ];
    expect(boundaryScores(rows)).toEqual([
      { boundary: "PUSH|QUEUE", n: 3, correct: 1, crossed: 1 },
      { boundary: "INFO|SILENT", n: 1, correct: 1, crossed: 0 },
    ]);
  });
});

describe("runAgreement", () => {
  const run = (lanes: LiveTier[]): LaneRow[] => lanes.map((p, i) => row(`i${i}`, "QUEUE", p));

  it("is 1 when every run gives every item the same lane", () => {
    const a = runAgreement([
      run(["QUEUE", "PUSH"]),
      run(["QUEUE", "PUSH"]),
      run(["QUEUE", "PUSH"]),
    ]);
    expect(a).toMatchObject({
      runs: 3,
      items: 2,
      unanimous: 2,
      alwaysRight: 1,
      alwaysWrong: 1,
      flipped: 0,
    });
    expect(a.fleissKappa).toBeCloseTo(1);
  });

  it("counts an item that flips and lowers kappa", () => {
    const a = runAgreement([
      run(["QUEUE", "PUSH", "INFO"]),
      run(["QUEUE", "QUEUE", "INFO"]),
      run(["QUEUE", "PUSH", "INFO"]),
    ]);
    expect(a).toMatchObject({ unanimous: 2, alwaysRight: 1, alwaysWrong: 1, flipped: 1 });
    expect(a.fleissKappa).toBeGreaterThan(0);
    expect(a.fleissKappa).toBeLessThan(1);
  });

  it("matches a hand-computed Fleiss kappa", () => {
    // 2 items, 2 runs: item 0 → QUEUE,QUEUE (P=1); item 1 → PUSH,QUEUE (P=0).
    // P̄ = 0.5; p_QUEUE = 3/4, p_PUSH = 1/4 → Pe = 0.625; κ = (0.5−0.625)/0.375.
    const a = runAgreement([run(["QUEUE", "PUSH"]), run(["QUEUE", "QUEUE"])]);
    expect(a.fleissKappa).toBeCloseTo(-1 / 3);
  });

  it("refuses runs over different items", () => {
    expect(() => runAgreement([run(["QUEUE", "PUSH"]), run(["QUEUE"])])).toThrow(/missing/);
  });

  it("treats a single run as agreeing with itself", () => {
    expect(runAgreement([run(["QUEUE"])])).toMatchObject({ runs: 1, unanimous: 1, fleissKappa: 1 });
  });
});

describe("calibration", () => {
  it("is null for a pipeline that gives no probability", () => {
    expect(calibration([row("a", "QUEUE", "QUEUE")])).toBeNull();
    expect(calibration([row("a", "QUEUE", "QUEUE", { confidence: null })])).toBeNull();
  });

  it("is 0 when confidence equals accuracy in every bin", () => {
    const rows = [
      row("a", "QUEUE", "QUEUE", { confidence: 1 }),
      row("b", "INFO", "INFO", { confidence: 1 }),
    ];
    expect(calibration(rows)?.ece).toBeCloseTo(0);
  });

  it("weights each bin's gap by its share of the answers", () => {
    // Bin 0.9–1.0: 2 answers at 0.95, 1 right → gap 0.45. Bin 0.5–0.6: 2 at 0.55, 2 right → gap 0.45.
    const rows = [
      row("a", "QUEUE", "QUEUE", { confidence: 0.95 }),
      row("b", "QUEUE", "PUSH", { confidence: 0.95 }),
      row("c", "INFO", "INFO", { confidence: 0.55 }),
      row("d", "INFO", "INFO", { confidence: 0.55 }),
    ];
    const c = calibration(rows);
    expect(c?.n).toBe(4);
    expect(c?.ece).toBeCloseTo(0.45);
    expect(c?.bins.map((b) => b.n)).toEqual([2, 2]);
  });
});

describe("summarizeLanes and the tables", () => {
  const rows: LaneRow[] = [
    row("a", "PUSH", "PUSH", { rule: "P1", boundary: "PUSH|QUEUE" }),
    row("b", "QUEUE", "PUSH", { rule: "Q1", boundary: "PUSH|QUEUE" }),
    row("c", "INFO", "SILENT", { rule: "I5", boundary: "INFO|SILENT" }),
    row("d", "SILENT", "SILENT", { rule: "S1" }),
  ];
  const s = summarizeLanes(rows);

  it("bundles every metric over the same rows", () => {
    expect(s.accuracy).toEqual({ hit: 2, n: 4 });
    // Default cost: PUSH 5 + QUEUE 0 + INFO 1 + SILENT 2.
    expect(s.score).toBeCloseTo(100 * (1 - (3 + 2) / 8));
    expect(s.safety.pushToSilent).toBe(0);
    expect(s.boundaries).toHaveLength(2);
  });

  it("renders the lane, confusion and boundary tables", () => {
    expect(laneTable(rows, s)).toContain("| PUSH | 1 | 2 | 50.0% (1/2) | 100.0% (1/1) |");
    expect(confusionTable(s.confusion)).toContain("| **INFO** | 0 | 0 | 0 | **0** | 1 |");
    expect(boundaryTable(s.boundaries)).toContain("| INFO|SILENT | 1 | 0.0% (0/1) | 1 | 0 |");
  });

  it("renders one headline row per pipeline with every run listed", () => {
    const table = laneHeadlineTable([
      {
        label: "v2 — production",
        runs: [s, s],
        agreement: runAgreement([rows, rows]),
        costPer1kMailsUsd: 0.19,
        p50Ms: 1000,
        p90Ms: 1900,
      },
    ]);
    expect(table).toContain("v2 — production");
    expect(table).toContain("4/4 (100.0%)");
    expect(table).toContain("$0.190");
    expect(table).toContain("1000 / 1900");
    expect(fmtScoreRuns([70, 72])).toBe("71.0 (70.0 · 72.0)");
    expect(fmtScoreRuns([70])).toBe("70.0");
  });

  it("slices by an item attribute", () => {
    const lang: Record<string, string> = { a: "en", b: "en", c: "ko", d: "ko" };
    const table = sliceTable("language", rows, (id) => lang[id] ?? null);
    // en: one QUEUE→PUSH (3) over 2 rows; ko: one INFO→SILENT (2) over 2 rows.
    expect(table).toContain("| en | 2 | 50.0% (1/2) | 1.50 |");
    expect(table).toContain("| ko | 2 | 50.0% (1/2) | 1.00 |");
  });

  it("groups errors by rule and wrong lane, most expensive first", () => {
    const clusters = errorClusters([...rows, row("e", "QUEUE", "PUSH", { rule: "Q1" })]);
    expect(clusters.map((c) => c.key)).toEqual(["Q1: QUEUE → PUSH", "I5: INFO → SILENT"]);
    expect(clusters[0]).toMatchObject({ errors: 2, items: ["b", "e"], cost: 6 });
  });
});

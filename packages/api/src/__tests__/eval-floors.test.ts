/**
 * Per-tier floor math for the judge eval gates.
 *
 * Floors encode asymmetric failure costs: a missed PUSH (urgent mail the
 * user never saw) is the worst failure; a real mail buried in SILENT is
 * second. Boundaries are calibrated to the committed synthetic set
 * (PUSH n=14 → recall 0.90 allows exactly one miss per run).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  anchoredGateOverrides,
  evaluateContrastPairs,
  evaluateTierFloors,
  type GateRunRow,
  parseGateFloorOverrides,
  poolGateRuns,
  type TierPair,
} from "../eval-floors.js";

function pairs(spec: Array<[truth: string, predicted: string, count: number]>): TierPair[] {
  const out: TierPair[] = [];
  for (const [truth, predicted, count] of spec) {
    for (let i = 0; i < count; i++) {
      out.push({ truth, predicted } as TierPair);
    }
  }
  return out;
}

function check(report: ReturnType<typeof evaluateTierFloors>, name: string) {
  const found = report.checks.find((c) => c.name === name);
  if (!found) throw new Error(`missing check: ${name}`);
  return found;
}

describe("evaluateTierFloors", () => {
  it("passes a clean run", () => {
    const report = evaluateTierFloors(
      pairs([
        ["PUSH", "PUSH", 13],
        ["SILENT", "SILENT", 12],
        ["QUEUE", "QUEUE", 21],
        ["AUTO", "AUTO", 4],
      ]),
    );
    expect(report.pass).toBe(true);
    expect(check(report, "PUSH recall").value).toBe(1);
    expect(check(report, "SILENT precision").value).toBe(1);
  });

  it("PUSH recall: one miss of 13 passes (12/13 ≥ 0.90), two misses fail", () => {
    const oneMiss = evaluateTierFloors(
      pairs([
        ["PUSH", "PUSH", 12],
        ["PUSH", "QUEUE", 1],
        ["QUEUE", "QUEUE", 37],
      ]),
    );
    expect(check(oneMiss, "PUSH recall").pass).toBe(true);

    const twoMisses = evaluateTierFloors(
      pairs([
        ["PUSH", "PUSH", 11],
        ["PUSH", "QUEUE", 2],
        ["QUEUE", "QUEUE", 37],
      ]),
    );
    expect(check(twoMisses, "PUSH recall").pass).toBe(false);
    expect(twoMisses.pass).toBe(false);
  });

  it("PUSH recall on the committed gate set allows exactly one miss", () => {
    // The gate scores labelV2 when present (scripts/poc-accuracy.ts). If a
    // relabel moves the PUSH count so the 0.90 floor allows zero or two
    // misses, the gate's meaning changed: re-derive the floor, don't drift.
    const set = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../eval/judge-eval-set.json", import.meta.url)),
        "utf8",
      ),
    ) as { items: Array<{ label: string; labelV2?: string }> };
    const pushN = set.items.filter((i) => (i.labelV2 ?? i.label) === "PUSH").length;
    const withMisses = (misses: number) =>
      check(
        evaluateTierFloors(
          pairs([
            ["PUSH", "PUSH", pushN - misses],
            ["PUSH", "QUEUE", misses],
          ]),
        ),
        "PUSH recall",
      ).pass;
    // 15 since the time-anchor set added eval-069 (2026-12-16).
    expect(pushN).toBe(15);
    expect(withMisses(1)).toBe(true);
    expect(withMisses(2)).toBe(false);
  });

  it("SILENT precision: one real mail in 10 predicted-SILENT passes (0.90), two fail", () => {
    const oneFalseSilent = evaluateTierFloors(
      pairs([
        ["SILENT", "SILENT", 9],
        ["QUEUE", "SILENT", 1], // one real mail buried
        ["QUEUE", "QUEUE", 40],
      ]),
    );
    expect(check(oneFalseSilent, "SILENT precision").pass).toBe(true);

    const twoFalseSilent = evaluateTierFloors(
      pairs([
        ["SILENT", "SILENT", 9],
        ["QUEUE", "SILENT", 2],
        ["QUEUE", "QUEUE", 39],
      ]),
    );
    expect(check(twoFalseSilent, "SILENT precision").pass).toBe(false);
  });

  it("overall accuracy: 39/50 fails the 0.80 bar, 40/50 passes", () => {
    const failing = evaluateTierFloors(
      pairs([
        ["QUEUE", "QUEUE", 39],
        ["QUEUE", "PUSH", 11],
      ]),
    );
    expect(check(failing, "overall accuracy").pass).toBe(false);

    const passing = evaluateTierFloors(
      pairs([
        ["QUEUE", "QUEUE", 40],
        ["QUEUE", "AUTO", 10],
      ]),
    );
    expect(check(passing, "overall accuracy").pass).toBe(true);
  });

  it("reports QUEUE and AUTO recall without gating on them", () => {
    // AUTO fully collapses (0/4) and QUEUE misses some, but every GATING check
    // is clean — report.pass must stay true. Report-only is visibility, not a
    // verdict. overall = 42/50 = 0.84; predicted-SILENT stays pure.
    const report = evaluateTierFloors(
      pairs([
        ["PUSH", "PUSH", 13],
        ["SILENT", "SILENT", 12],
        ["QUEUE", "QUEUE", 17],
        ["QUEUE", "AUTO", 4], // QUEUE recall 17/21
        ["AUTO", "QUEUE", 4], // AUTO recall 0/4
      ]),
    );
    const queue = check(report, "QUEUE recall");
    const auto = check(report, "AUTO recall");
    expect(queue.gating).toBe(false);
    expect(auto.gating).toBe(false);
    expect(queue.value).toBeCloseTo(17 / 21);
    expect(auto.value).toBe(0);
    expect(auto.pass).toBe(false); // below the 0.5 target...
    expect(report.pass).toBe(true); // ...but report-only, so the gate still passes
  });

  it("the gating set is exactly overall accuracy + PUSH recall + SILENT precision", () => {
    const report = evaluateTierFloors(pairs([["QUEUE", "QUEUE", 50]]));
    expect(
      report.checks
        .filter((c) => c.gating)
        .map((c) => c.name)
        .sort(),
    ).toEqual(["PUSH recall", "SILENT precision", "overall accuracy"].sort());
  });

  it("vacuous tiers pass (no PUSH support / nothing predicted SILENT), empty input fails", () => {
    const noSupport = evaluateTierFloors(pairs([["QUEUE", "QUEUE", 50]]));
    expect(check(noSupport, "PUSH recall").pass).toBe(true);
    expect(check(noSupport, "SILENT precision").pass).toBe(true);
    expect(noSupport.pass).toBe(true);

    // No data must never green-light a gate.
    const empty = evaluateTierFloors([]);
    expect(empty.pass).toBe(false);
  });
});

describe("PUSH precision (S0 §16-4 B-1: report-only until JUDGE_TIME_ANCHOR)", () => {
  // Stage SA's readout: 14 gold PUSH right, plus eval-058/060 pushed.
  const saRun = pairs([
    ["PUSH", "PUSH", 14],
    ["QUEUE", "PUSH", 2],
    ["QUEUE", "QUEUE", 44],
  ]);

  it("is reported but does not gate a flag-off run", () => {
    const report = evaluateTierFloors(saRun);
    const precision = check(report, "PUSH precision");
    expect(precision.value).toBeCloseTo(14 / 16);
    expect(precision.floor).toBe(0.9);
    expect(precision.pass).toBe(false);
    expect(precision.gating).toBe(false);
    expect(precision.detail).toMatch(/^14\/16 predicted-PUSH.*report-only/);
    expect(report.pass).toBe(true);
  });

  it("gates a time-anchored run at 0.90: one false PUSH in 16 passes, two in 16 fail", () => {
    const anchored = anchoredGateOverrides(true);
    expect(anchored).toEqual({ "push-precision": 0.9 });
    expect(anchoredGateOverrides(false)).toEqual({});
    expect(evaluateTierFloors(saRun, anchored).pass).toBe(false);
    const oneFalse = evaluateTierFloors(
      pairs([
        ["PUSH", "PUSH", 15],
        ["QUEUE", "PUSH", 1],
        ["QUEUE", "QUEUE", 44],
      ]),
      anchored,
    );
    expect(check(oneFalse, "PUSH precision").gating).toBe(true);
    expect(oneFalse.pass).toBe(true);
  });

  it("is vacuous when nothing is predicted PUSH (recall catches that)", () => {
    const none = evaluateTierFloors(pairs([["QUEUE", "QUEUE", 10]]), anchoredGateOverrides(true));
    expect(check(none, "PUSH precision").detail).toMatch(/vacuous/);
    expect(check(none, "PUSH precision").pass).toBe(true);
  });

  it("parses as a gate-floor override", () => {
    expect(parseGateFloorOverrides("push-precision=0.95")).toEqual({ "push-precision": 0.95 });
  });
});

describe("evaluateTierFloors overrides (#650 — configurable per-tier gating)", () => {
  it("promotes a report-only check to gating at the given floor", () => {
    // 3/4 AUTO caught (0.75): passes a 0.5 floor, fails a 0.8 one.
    const data = pairs([
      ["AUTO", "AUTO", 3],
      ["AUTO", "QUEUE", 1],
      ["QUEUE", "QUEUE", 46],
    ]);

    const promoted = evaluateTierFloors(data, { "auto-recall": 0.5 });
    const auto = check(promoted, "AUTO recall");
    expect(auto.gating).toBe(true);
    expect(auto.floor).toBe(0.5);
    expect(promoted.pass).toBe(true);

    const strict = evaluateTierFloors(data, { "auto-recall": 0.8 });
    expect(check(strict, "AUTO recall").pass).toBe(false);
    expect(strict.pass).toBe(false);
  });

  it("tightens an already-gating floor", () => {
    // 12/13 PUSH (0.923): passes the default 0.90, fails a 0.95 override.
    const data = pairs([
      ["PUSH", "PUSH", 12],
      ["PUSH", "QUEUE", 1],
      ["QUEUE", "QUEUE", 37],
    ]);
    expect(evaluateTierFloors(data).pass).toBe(true);
    const tightened = evaluateTierFloors(data, { "push-recall": 0.95 });
    expect(check(tightened, "PUSH recall").pass).toBe(false);
    expect(tightened.pass).toBe(false);
  });

  it("leaves untouched checks at their defaults", () => {
    const report = evaluateTierFloors(pairs([["QUEUE", "QUEUE", 50]]), { "auto-recall": 0.5 });
    expect(check(report, "PUSH recall").floor).toBe(0.9);
    expect(check(report, "QUEUE recall").gating).toBe(false);
  });
});

describe("parseGateFloorOverrides", () => {
  it("parses a comma-separated list", () => {
    expect(parseGateFloorOverrides("auto-recall=0.5,push-recall=0.95")).toEqual({
      "auto-recall": 0.5,
      "push-recall": 0.95,
    });
  });

  it("rejects unknown check ids", () => {
    expect(() => parseGateFloorOverrides("spam-recall=0.5")).toThrow(/spam-recall/);
  });

  it("rejects values outside [0, 1] and malformed tokens", () => {
    expect(() => parseGateFloorOverrides("auto-recall=1.5")).toThrow(/auto-recall/);
    expect(() => parseGateFloorOverrides("auto-recall")).toThrow(/auto-recall/);
    expect(() => parseGateFloorOverrides("auto-recall=high")).toThrow(/auto-recall/);
  });

  it("enforces the ratchet: a default-gating floor can only tighten", () => {
    expect(() => parseGateFloorOverrides("push-recall=0.5")).toThrow(/ratchet/i);
    expect(() => parseGateFloorOverrides("overall=0.7")).toThrow(/ratchet/i);
    // Equal to the default is allowed (no-op), and report-only checks may
    // gate at any floor — they had no committed floor to lower.
    expect(parseGateFloorOverrides("push-recall=0.9")).toEqual({ "push-recall": 0.9 });
    expect(parseGateFloorOverrides("queue-recall=0.1")).toEqual({ "queue-recall": 0.1 });
  });
});

describe("poolGateRuns (the gate decides on 3 pooled runs, 2026-12-16)", () => {
  // The shape of the committed gate set: 14 PUSH, 12 SILENT, 34 other.
  // `misses` lists the PUSH items predicted QUEUE in this run.
  function run(misses: string[] = []): GateRunRow[] {
    const rows: GateRunRow[] = [];
    for (let i = 0; i < 14; i++) {
      const id = `push-${i}`;
      rows.push({ id, truth: "PUSH", predicted: misses.includes(id) ? "QUEUE" : "PUSH" });
    }
    for (let i = 0; i < 12; i++)
      rows.push({ id: `silent-${i}`, truth: "SILENT", predicted: "SILENT" });
    for (let i = 0; i < 34; i++)
      rows.push({ id: `queue-${i}`, truth: "QUEUE", predicted: "QUEUE" });
    return rows;
  }

  it("a flipping item cannot fail the gate: one run alone fails, the pool passes", () => {
    // The 2026-11-28 shape: eval-039 flips, and in one run a second urgent
    // item misses with it. Under the old gate that run decided the verdict.
    const report = poolGateRuns([run(["push-0", "push-1"]), run(["push-0"]), run([])]);
    expect(report.perRun.map((r) => r.pass)).toEqual([false, true, true]);
    expect(check(report, "PUSH recall").detail).toMatch(/^39\/42/);
    expect(report.pass).toBe(true);
  });

  it("an urgent mail missed in every run still counts in full: two of them fail", () => {
    const always = ["push-0", "push-1"];
    const report = poolGateRuns([run(always), run(always), run(always)]);
    expect(check(report, "PUSH recall").detail).toMatch(/^36\/42/);
    expect(report.pass).toBe(false);
  });

  it("the floors are unchanged: the pool allows the per-run miss budget on average", () => {
    // 0.90 of 42 pooled PUSH = 37.8 → at most 4 misses over 3 runs.
    const four = poolGateRuns([run(["push-0", "push-1"]), run(["push-0"]), run(["push-2"])]);
    const five = poolGateRuns([
      run(["push-0", "push-1"]),
      run(["push-0", "push-1"]),
      run(["push-2"]),
    ]);
    expect(four.pass).toBe(true);
    expect(five.pass).toBe(false);
    expect(check(four, "PUSH recall").floor).toBe(0.9);
    expect(check(four, "overall accuracy").floor).toBe(0.8);
    expect(check(four, "SILENT precision").floor).toBe(0.9);
  });

  it("lists the items wrong in any run, most often wrong first", () => {
    const report = poolGateRuns([run(["push-3", "push-0"]), run(["push-3"]), run([])]);
    expect(report.unstable).toEqual([
      { id: "push-3", truth: "PUSH", wrong: 2, predicted: ["QUEUE", "QUEUE", "PUSH"] },
      { id: "push-0", truth: "PUSH", wrong: 1, predicted: ["QUEUE", "PUSH", "PUSH"] },
    ]);
  });

  it("refuses runs that scored different items, and an empty pool", () => {
    expect(() => poolGateRuns([run(), run().slice(1)])).toThrow(/different items/);
    expect(() => poolGateRuns([])).toThrow(/no runs/);
  });
});

describe("24h contrast pairs (S0 §16-4 B-2)", () => {
  // A near (truth PUSH) / far (truth QUEUE) pair; `pushed` lists the ids
  // predicted PUSH in this run.
  function pairRun(pushed: string[]): GateRunRow[] {
    return [
      { id: "near", truth: "PUSH", predicted: pushed.includes("near") ? "PUSH" : "QUEUE" },
      { id: "far", truth: "QUEUE", predicted: pushed.includes("far") ? "PUSH" : "QUEUE" },
      // Filler so the tier floors pass and only the pair can decide.
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `q-${i}`,
        truth: "QUEUE" as const,
        predicted: "QUEUE" as const,
      })),
    ];
  }
  const PAIRS = [["near", "far"]] as const;
  const held = pairRun(["near"]);
  const farPushed = pairRun(["near", "far"]);
  const nearMissed = pairRun([]);

  it("holds when near is PUSH and far is not in at least 2 of 3 runs", () => {
    const two = evaluateContrastPairs([held, held, farPushed], PAIRS);
    expect(two).toEqual([{ near: "near", far: "far", held: 2, required: 2, pass: true }]);
    const one = evaluateContrastPairs([held, farPushed, nearMissed], PAIRS);
    expect(one[0]).toMatchObject({ held: 1, pass: false });
    // Stage SA: far pushed in 9 of 9 runs → 0 of 3.
    expect(evaluateContrastPairs([farPushed, farPushed, farPushed], PAIRS)[0].pass).toBe(false);
  });

  it("one run needs its one run; a missing item is an error", () => {
    expect(evaluateContrastPairs([held], PAIRS)[0]).toMatchObject({ required: 1, pass: true });
    expect(() => evaluateContrastPairs([[held[0]]], PAIRS)).toThrow(/no item far/);
  });

  it("decides the pool only when gating (a time-anchored run)", () => {
    const runs = [farPushed, farPushed, held];
    const reportOnly = poolGateRuns(runs, {}, { pairs: PAIRS, gating: false });
    expect(reportOnly.contrast[0].pass).toBe(false);
    expect(reportOnly.contrastGating).toBe(false);
    expect(reportOnly.pass).toBe(true);
    const gating = poolGateRuns(runs, {}, { pairs: PAIRS, gating: true });
    expect(gating.contrastGating).toBe(true);
    expect(gating.pass).toBe(false);
    const fine = poolGateRuns([held, held, held], {}, { pairs: PAIRS, gating: true });
    expect(fine.pass).toBe(true);
  });

  it("no pairs: nothing to gate, the pool's own verdict stands", () => {
    const report = poolGateRuns([held, held, held], {}, { pairs: [], gating: true });
    expect(report.contrast).toEqual([]);
    expect(report.contrastGating).toBe(false);
  });
});

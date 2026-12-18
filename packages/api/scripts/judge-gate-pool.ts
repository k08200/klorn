/**
 * Decides the judge accuracy gate from several poc-accuracy runs.
 *
 * Usage (from packages/api; scripts/judge-gate.sh calls it):
 *   npx tsx scripts/judge-gate-pool.ts <run-1.json> <run-2.json> <run-3.json>
 *
 * Each file is a poc-accuracy `--out` result. The runs' (truth, predicted)
 * pairs are pooled and the committed floors are applied to the pool, so each
 * floor is checked against the mean of the runs (src/eval-floors.ts,
 * poolGateRuns). Exit 0 = pass, 2 = a floor failed, 1 = unreadable input.
 *
 * Time anchor (S0 §16-4 B): every run records whether JUDGE_TIME_ANCHOR was on
 * (metadata.timeAnchor) and the set's 24h contrast pairs
 * (metadata.contrastPairs). PUSH precision ≥ 0.90 and the contrast pairs (near
 * PUSH and far not PUSH in at least 2 of 3 runs) gate only an anchored run;
 * a flag-off run prints them as report-only.
 */

import { readFileSync } from "node:fs";
import {
  anchoredGateOverrides,
  type ContrastPair,
  type GateRunRow,
  poolGateRuns,
} from "../src/eval-floors.js";
import { TIERS, type Tier } from "../src/judge/tiers.js";

interface GateRun {
  rows: GateRunRow[];
  timeAnchor: boolean;
  contrastPairs: ContrastPair[];
}

function readContrastPairs(path: string, raw: unknown): ContrastPair[] {
  if (raw === undefined) return [];
  if (
    !Array.isArray(raw) ||
    !raw.every(
      (p) => Array.isArray(p) && p.length === 2 && p.every((id: unknown) => typeof id === "string"),
    )
  ) {
    throw new Error(`${path}: metadata.contrastPairs must be [near, far] id pairs`);
  }
  return raw as ContrastPair[];
}

function readRun(path: string): GateRun {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as {
    rows?: unknown;
    metadata?: { timeAnchor?: unknown; contrastPairs?: unknown };
  };
  if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) {
    throw new Error(`${path}: no rows — not a poc-accuracy --out result`);
  }
  const rows = parsed.rows.map((row, i) => {
    const r = row as Partial<GateRunRow>;
    if (
      typeof r.id !== "string" ||
      !TIERS.includes(r.truth as Tier) ||
      !TIERS.includes(r.predicted as Tier)
    ) {
      throw new Error(`${path}: row ${i} lacks id / truth / predicted`);
    }
    return { id: r.id, truth: r.truth as Tier, predicted: r.predicted as Tier };
  });
  return {
    rows,
    timeAnchor: parsed.metadata?.timeAnchor === true,
    contrastPairs: readContrastPairs(path, parsed.metadata?.contrastPairs),
  };
}

function main(): void {
  const paths = process.argv.slice(2);
  if (paths.length === 0) throw new Error("usage: judge-gate-pool.ts <run.json>...");
  const runs = paths.map(readRun);
  const anchored = runs[0].timeAnchor;
  if (runs.some((r) => r.timeAnchor !== anchored)) {
    throw new Error("runs disagree on JUDGE_TIME_ANCHOR — every run must score the same prompt");
  }
  const report = poolGateRuns(
    runs.map((r) => r.rows),
    anchoredGateOverrides(anchored),
    { pairs: runs[0].contrastPairs, gating: anchored },
  );
  const mode = anchored ? "on — PUSH precision and contrast pairs gate" : "off — report-only";
  console.log(`\nJUDGE_TIME_ANCHOR ${mode}`);

  console.log(`\n=== Judge gate: ${report.runs} runs pooled ===`);
  report.perRun.forEach((run, i) => {
    // Predicted PUSH per run: the eval's stand-in for weekly interrupts, read
    // when comparing a flag-off run with a time-anchored one.
    const pushed = runs[i].rows.filter((r) => r.predicted === "PUSH").length;
    console.log(
      `  run ${i + 1}: ${run.correct}/${run.total} correct, ${pushed} predicted PUSH, ${run.pass ? "would pass" : "would fail"} on its own`,
    );
  });
  console.log("\nGate checks (pooled — the mean of the runs):");
  for (const check of report.checks.filter((c) => c.gating)) {
    console.log(
      `  [${check.pass ? "PASS" : "FAIL"}] ${check.name}: ${(check.value * 100).toFixed(1)}% (floor ${(check.floor * 100).toFixed(0)}%) — ${check.detail}`,
    );
  }
  const reportOnly = report.checks.filter((c) => !c.gating && c.name === "PUSH precision");
  for (const check of reportOnly) {
    console.log(
      `  [REPORT] ${check.name}: ${(check.value * 100).toFixed(1)}% (floor ${(check.floor * 100).toFixed(0)}%, ${check.pass ? "would pass" : "would fail"}) — ${check.detail}`,
    );
  }
  if (report.contrast.length > 0) {
    console.log(
      `\n24h contrast pairs (near PUSH and far not PUSH, in ${report.contrast[0].required} of ${report.runs} runs; ${report.contrastGating ? "gating" : "report-only"}):`,
    );
    for (const c of report.contrast) {
      const mark = report.contrastGating ? (c.pass ? "PASS" : "FAIL") : "REPORT";
      console.log(`  [${mark}] ${c.near} / ${c.far}: held in ${c.held}/${report.runs}`);
    }
  }
  if (report.unstable.length > 0) {
    console.log(`\nItems wrong in at least one run (wrong / ${report.runs}):`);
    for (const item of report.unstable) {
      console.log(
        `  ${item.id} truth ${item.truth}: wrong ${item.wrong}/${report.runs} (predicted ${item.predicted.join(", ")})`,
      );
    }
  }
  console.log(
    report.pass
      ? "\nRESULT: PASS — the pooled runs meet every floor."
      : "\nRESULT: FAIL — a floor is below its bar over the pooled runs.",
  );
  if (!report.pass) process.exit(2);
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

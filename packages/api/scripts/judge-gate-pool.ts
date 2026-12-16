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
 */

import { readFileSync } from "node:fs";
import { type GateRunRow, poolGateRuns } from "../src/eval-floors.js";
import { TIERS, type Tier } from "../src/judge/tiers.js";

function readRun(path: string): GateRunRow[] {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { rows?: unknown };
  if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) {
    throw new Error(`${path}: no rows — not a poc-accuracy --out result`);
  }
  return parsed.rows.map((row, i) => {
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
}

function main(): void {
  const paths = process.argv.slice(2);
  if (paths.length === 0) throw new Error("usage: judge-gate-pool.ts <run.json>...");
  const report = poolGateRuns(paths.map(readRun));

  console.log(`\n=== Judge gate: ${report.runs} runs pooled ===`);
  report.perRun.forEach((run, i) => {
    console.log(
      `  run ${i + 1}: ${run.correct}/${run.total} correct, ${run.pass ? "would pass" : "would fail"} on its own`,
    );
  });
  console.log("\nGate checks (pooled — the mean of the runs):");
  for (const check of report.checks.filter((c) => c.gating)) {
    console.log(
      `  [${check.pass ? "PASS" : "FAIL"}] ${check.name}: ${(check.value * 100).toFixed(1)}% (floor ${(check.floor * 100).toFixed(0)}%) — ${check.detail}`,
    );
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

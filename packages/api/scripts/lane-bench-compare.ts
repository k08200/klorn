/**
 * Lane benchmark before/after: two directories of scripts/lane-bench.ts run
 * files (the same pipeline, with and without a change) side by side, on the
 * whole set and on each split. No LLM calls.
 *
 *   npx tsx scripts/lane-bench-compare.ts --before=<dir> --after=<dir> [--pipeline=v2]
 *
 * Prints markdown: the headline, per-lane precision and recall, the safety
 * counts, and which items the change fixed or broke (ids and synthetic subjects).
 * A regression above 1 point of recall or precision on any lane is marked.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseLaneBenchSet } from "../src/eval-v3/lane-bench.js";
import { LANES, type LaneRow, summarizeLanes } from "../src/eval-v3/metrics.js";
import { fmtScoreRuns } from "../src/eval-v3/report.js";

interface RunFile {
  meta: {
    pipeline: string;
    run: number;
    degraded: number;
    servedByOther: number;
    costUsd: number;
    flags?: Record<string, string>;
  };
  rows: Array<{ id: string; predicted: LaneRow["predicted"]; source: string; confidence?: number }>;
}

function arg(name: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

const set = parseLaneBenchSet(JSON.parse(readFileSync(resolve("eval/lane-bench-v1.json"), "utf8")));
const items = new Map(set.items.map((i) => [i.id, i]));
const pipeline = arg("pipeline") ?? "v2";

function load(dir: string): RunFile[] {
  const abs = resolve(dir);
  return readdirSync(abs)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(abs, f), "utf8")) as RunFile)
    .filter((f) => f.meta?.pipeline === pipeline && f.meta.servedByOther === 0)
    .filter((f) => pipeline === "v3" || f.meta.degraded === 0)
    .sort((a, b) => a.meta.run - b.meta.run);
}

function rowsOf(f: RunFile, split: string): LaneRow[] {
  return f.rows.flatMap((r) => {
    const item = items.get(r.id);
    if (!item || (split !== "all" && item.split !== split)) return [];
    return [
      {
        id: r.id,
        truth: item.gold,
        predicted: r.predicted,
        rule: item.rule,
        boundary: item.boundary,
      },
    ];
  });
}

const pct = (hit: number, n: number) => (n === 0 ? "—" : `${((hit / n) * 100).toFixed(1)}%`);
const delta = (a: number, b: number) => `${b - a >= 0 ? "+" : ""}${(b - a).toFixed(1)}`;

function main(): void {
  const before = load(arg("before") ?? "");
  const after = load(arg("after") ?? "");
  if (before.length === 0 || after.length === 0)
    throw new Error("no usable runs in --before or --after");
  console.log(
    `Pipeline ${pipeline}: ${before.length} run(s) before, ${after.length} after. Flags after: ${JSON.stringify(after[0].meta.flags ?? {})}. Spend after: $${after.reduce((s, f) => s + f.meta.costUsd, 0).toFixed(2)}.\n`,
  );
  console.log(
    "| split | Lane Score before | after | Δ | exact before | after | phishing rang before → after | needed mail hidden before → after |",
  );
  console.log("|---|---|---|---|---|---|---|---|");
  const regressions: string[] = [];
  for (const split of ["all", "dev", "heldout"]) {
    const b = before.map((f) => summarizeLanes(rowsOf(f, split)));
    const a = after.map((f) => summarizeLanes(rowsOf(f, split)));
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const sb = mean(b.map((x) => x.score));
    const sa = mean(a.map((x) => x.score));
    const acc = (xs: typeof b) => mean(xs.map((x) => (x.accuracy.hit / x.accuracy.n) * 100));
    console.log(
      `| ${split} | ${fmtScoreRuns(b.map((x) => x.score))} | ${fmtScoreRuns(a.map((x) => x.score))} | ${delta(sb, sa)} | ${acc(b).toFixed(1)}% | ${acc(a).toFixed(1)}% | ${b.map((x) => x.safety.neverInterruptRang).join("·")} → ${a.map((x) => x.safety.neverInterruptRang).join("·")} | ${b.map((x) => x.safety.neededHidden).join("·")} → ${a.map((x) => x.safety.neededHidden).join("·")} |`,
    );
  }
  for (const split of ["all", "heldout"]) {
    const b = summarizeLanes(before.flatMap((f) => rowsOf(f, split)));
    const a = summarizeLanes(after.flatMap((f) => rowsOf(f, split)));
    console.log(`\nPer lane, runs pooled, split ${split}:\n`);
    console.log(
      "| lane | precision before | after | recall before | after |\n|---|---|---|---|---|",
    );
    for (const lane of LANES) {
      const lb = b.lanes.find((l) => l.lane === lane);
      const la = a.lanes.find((l) => l.lane === lane);
      if (!lb || !la) continue;
      const rate = (r: { hit: number; n: number }) => (r.n === 0 ? 0 : (r.hit / r.n) * 100);
      const dp = rate(la.precision) - rate(lb.precision);
      const dr = rate(la.recall) - rate(lb.recall);
      if (dp < -1) regressions.push(`${split}: ${lane} precision ${dp.toFixed(1)} pt`);
      if (dr < -1) regressions.push(`${split}: ${lane} recall ${dr.toFixed(1)} pt`);
      console.log(
        `| ${lane} | ${pct(lb.precision.hit, lb.precision.n)} | ${pct(la.precision.hit, la.precision.n)} (${delta(rate(lb.precision), rate(la.precision))}) | ${pct(lb.recall.hit, lb.recall.n)} | ${pct(la.recall.hit, la.recall.n)} (${delta(rate(lb.recall), rate(la.recall))}) |`,
      );
    }
  }
  console.log(
    regressions.length === 0
      ? "\nNo lane lost more than 1 point of precision or recall."
      : `\n**Regressions above 1 point:** ${regressions.join("; ")}`,
  );

  // Item-level movement: right in most runs before vs after.
  const mostlyRight = (files: RunFile[]) => {
    const hits = new Map<string, number>();
    for (const f of files) {
      for (const r of f.rows) {
        if (items.get(r.id)?.gold === r.predicted) hits.set(r.id, (hits.get(r.id) ?? 0) + 1);
      }
    }
    return (id: string) => (hits.get(id) ?? 0) * 2 > files.length;
  };
  const wasRight = mostlyRight(before);
  const isRight = mostlyRight(after);
  const lastLane = (files: RunFile[], id: string) =>
    files[0].rows.find((r) => r.id === id)?.predicted;
  const fixed = set.items.filter((i) => !wasRight(i.id) && isRight(i.id));
  const broken = set.items.filter((i) => wasRight(i.id) && !isRight(i.id));
  const list = (title: string, pool: typeof fixed) => {
    console.log(
      `\n${title}: ${pool.length} (${pool.filter((i) => i.split === "heldout").length} held-out)\n`,
    );
    for (const i of pool.slice(0, 40)) {
      console.log(
        `- \`${i.id}\` [${i.split}, ${i.rule} → ${i.gold}] ${lastLane(before, i.id)} → ${lastLane(after, i.id)} — "${i.subject.slice(0, 70)}"`,
      );
    }
  };
  list("Fixed (wrong in most runs before, right in most after)", fixed);
  list("Broken (right in most runs before, wrong in most after)", broken);
}

main();

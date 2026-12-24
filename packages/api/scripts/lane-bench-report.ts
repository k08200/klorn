/**
 * Lane benchmark report: aggregates scripts/lane-bench.ts run files into the
 * markdown tables of docs/judge/baseline-*.md. No LLM calls.
 *
 *   npx tsx scripts/lane-bench-report.ts --dir=/tmp/lane [--split=dev|heldout] [--clusters=8]
 *
 * Reads every *.json in --dir, groups runs by pipeline, skips degraded runs,
 * and also re-scores the stored v3 facts under policy v3.2 (no new calls).
 * Prints aggregate numbers, item ids and the items' synthetic subjects.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LiveTier } from "@klorn/contract";
import { type LaneBenchItem, parseLaneBenchSet } from "../src/eval-v3/lane-bench.js";
import { type LaneResult, laneFromStoredFacts } from "../src/eval-v3/lane-runner.js";
import {
  type LaneRow,
  type LaneSummary,
  runAgreement,
  summarizeLanes,
} from "../src/eval-v3/metrics.js";
import {
  boundaryTable,
  confusionTable,
  errorClusters,
  type LaneCell,
  laneHeadlineTable,
  laneTable,
  median,
  sliceTable,
} from "../src/eval-v3/report.js";

interface RunFile {
  meta: {
    pipeline: string;
    model: string;
    run: number;
    split: string;
    items: number;
    degraded: number;
    servedByOther: number;
    calls: number;
    costUsd: number;
    p50Ms: number | null;
    p90Ms: number | null;
    includeBody: boolean;
    timeAnchor: string;
  };
  summary: LaneSummary;
  rows: LaneResult[];
}

function arg(name: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

const LABELS: Record<string, string> = {
  keyword: "no LLM (front + keyword fallback)",
  v2: "v2 — production",
  v3: "v3.1 — facts + policy",
  "v3.2": "v3.2 — same facts, first-contact gate (re-scored)",
  queue: "reference: everything QUEUE",
};

function cellOf(label: string, runs: LaneRow[][], files: RunFile[]): LaneCell {
  const costs = files
    .filter((f) => f.meta.calls > 0)
    .map((f) => (f.meta.costUsd / f.meta.items) * 1000);
  const nums = (pick: (f: RunFile) => number | null) =>
    files.map(pick).filter((x): x is number => x !== null);
  return {
    label,
    runs: runs.map((r) => summarizeLanes(r)),
    agreement: runs.length > 0 ? runAgreement(runs) : null,
    costPer1kMailsUsd: costs.length > 0 ? median(costs) : null,
    p50Ms: median(nums((f) => f.meta.p50Ms)),
    p90Ms: median(nums((f) => f.meta.p90Ms)),
  };
}

function detail(
  label: string,
  pooled: LaneRow[],
  items: Map<string, LaneBenchItem>,
  clusters: number,
) {
  const s = summarizeLanes(pooled);
  const get = (id: string) => items.get(id);
  console.log(`\n### ${label}\n`);
  console.log(`Runs pooled: ${pooled.length} (item, run) pairs.\n`);
  console.log(laneTable(pooled, s));
  console.log(`\nConfusion matrix (pooled):\n\n${confusionTable(s.confusion)}`);
  console.log(`\nBoundaries, worst first:\n\n${boundaryTable(s.boundaries)}`);
  const slice = (title: string, key: (i: LaneBenchItem) => string) =>
    console.log(
      `\n${sliceTable(title, pooled, (id) => {
        const it = get(id);
        return it ? key(it) : null;
      })}`,
    );
  slice("language", (i) => i.lang);
  slice("difficulty", (i) => i.difficulty);
  slice("split", (i) => i.split);
  slice("sender relationship", (i) => i.context.relationship);
  slice("mail class", (i) => i.mailClass);
  slice("rule", (i) => i.rule);
  if (s.calibration) {
    console.log(
      `\nCalibration of the model's own confidence (${s.calibration.n} scored answers): ECE ${s.calibration.ece.toFixed(3)}\n`,
    );
    console.log("| confidence bin | answers | mean confidence | accuracy |\n|---|---|---|---|");
    for (const b of s.calibration.bins) {
      console.log(
        `| ${b.lo.toFixed(1)}–${b.hi.toFixed(1)} | ${b.n} | ${b.meanConfidence.toFixed(2)} | ${(b.accuracy * 100).toFixed(1)}% |`,
      );
    }
  }
  console.log(`\nTop error clusters (by total cost):\n`);
  console.log(
    "| # | cluster | wrong (item, run) pairs | distinct items | cost |\n|---|---|---|---|---|",
  );
  const top = errorClusters(pooled).slice(0, clusters);
  top.forEach((c, i) => {
    console.log(`| ${i + 1} | ${c.key} | ${c.errors} | ${c.items.length} | ${c.cost} |`);
  });
  top.forEach((c, i) => {
    console.log(`\n${i + 1}. **${c.key}** — examples:`);
    for (const id of c.items.slice(0, 5)) {
      const it = get(id);
      const row = pooled.find((r) => r.id === id && r.truth !== r.predicted) as
        | LaneResult
        | undefined;
      const how = row?.decidedBy
        ? ` — decided by \`${row.decidedBy}\``
        : row
          ? ` — source \`${row.source}\``
          : "";
      console.log(`   - \`${id}\` [${it?.lang}] "${it?.subject.slice(0, 90)}"${how}`);
    }
  });
}

function main(): void {
  const dir = resolve(arg("dir") ?? ".");
  const split = arg("split") ?? "all";
  const clusters = Number(arg("clusters") ?? "8");
  const set = parseLaneBenchSet(
    JSON.parse(readFileSync(resolve("eval/lane-bench-v1.json"), "utf8")),
  );
  const items = new Map(set.items.map((i) => [i.id, i]));
  const inSplit = (id: string) => split === "all" || items.get(id)?.split === split;

  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as RunFile)
    .filter((f) => f.meta?.pipeline && Array.isArray(f.rows));
  // A v2 item on the keyword fallback, or a call served by another model, means
  // the run measured something else. A v3 item without facts is different: live,
  // the v2 lane stands for it (live-decision.ts), so the report does the same
  // with the v2 run of the same number, and counts those items.
  const skipped = files.filter(
    (f) => f.meta.servedByOther > 0 || (f.meta.pipeline !== "v3" && f.meta.degraded > 0),
  );
  const good = files.filter((f) => !skipped.includes(f)).sort((a, b) => a.meta.run - b.meta.run);
  const of = (p: string) => good.filter((f) => f.meta.pipeline === p);
  // Truth, rule and boundary always come from the committed set, so a compact
  // run file (lane-bench.ts --emit) and a full one read the same.
  const joined = (r: LaneResult): LaneResult => {
    const item = items.get(r.id);
    if (!item) throw new Error(`run row ${r.id} is not in the set`);
    return { ...r, truth: item.gold, rule: item.rule, boundary: item.boundary };
  };
  const rowsOf = (f: RunFile): LaneResult[] => f.rows.filter((r) => inSplit(r.id)).map(joined);

  const v2ByRun = new Map(
    of("v2").map((f) => [f.meta.run, new Map(rowsOf(f).map((r) => [r.id, r]))]),
  );
  const v3FromV2 = new Set<string>();
  const v3RowsOf = (f: RunFile): LaneResult[] =>
    rowsOf(f).map((r) => {
      if (r.source !== "v3-no-facts") return r;
      const v2 = v2ByRun.get(f.meta.run)?.get(r.id);
      if (!v2)
        throw new Error(`v3 run ${f.meta.run}: ${r.id} has no facts and no v2 run to stand in`);
      v3FromV2.add(`${f.meta.run}:${r.id}`);
      return { ...r, predicted: v2.predicted, decidedBy: `v2:${v2.decidedBy ?? v2.source}` };
    });

  const cells: LaneCell[] = [];
  const pooledBy = new Map<string, LaneRow[]>();
  for (const p of ["v2", "v3", "keyword"]) {
    const fs = of(p);
    if (fs.length === 0) continue;
    const runs = fs.map(p === "v3" ? v3RowsOf : rowsOf);
    cells.push(cellOf(LABELS[p], runs, fs));
    pooledBy.set(p, runs.flat());
  }
  const v3 = of("v3");
  if (v3.length > 0) {
    const rescored = v3.map((f) =>
      v3RowsOf(f).map((r): LaneRow => {
        const stored = (r as LaneResult & { predictedV32?: LiveTier }).predictedV32;
        if (stored) return { ...r, predicted: stored };
        const item = items.get(r.id);
        if (!item || r.source !== "v3" || !r.facts) return r;
        const { lane } = laneFromStoredFacts(item, r.facts, r.automatedSender === true, "v3.2");
        return { ...r, predicted: lane };
      }),
    );
    cells.push(cellOf(LABELS["v3.2"], rescored, []));
    pooledBy.set("v3.2", rescored.flat());
  }
  const anyRun = good[0] ? rowsOf(good[0]) : [];
  if (anyRun.length > 0) {
    cells.push(
      cellOf(
        LABELS.queue,
        [anyRun.map((r) => ({ ...r, predicted: "QUEUE" as LiveTier, confidence: null }))],
        [],
      ),
    );
  }

  console.log(
    `## Lane benchmark — set ${set.metadata.version}, standard ${set.metadata.standard}, split ${split}\n`,
  );
  console.log(
    `Runs read: ${good.length} (${good.map((f) => `${f.meta.pipeline}#${f.meta.run}`).join(", ")}). Skipped as degraded: ${skipped.length}.`,
  );
  const spend = good.reduce((s, f) => s + f.meta.costUsd, 0);
  const calls = good.reduce((s, f) => s + f.meta.calls, 0);
  if (v3FromV2.size > 0) {
    console.log(
      `v3 items with no usable facts, scored with the v2 lane of the same run (as live): ${v3FromV2.size} (item, run) pairs.`,
    );
  }
  console.log(`Measured spend: $${spend.toFixed(3)} over ${calls} successful LLM calls.\n`);
  console.log(laneHeadlineTable(cells));
  for (const [p, pooled] of pooledBy) detail(LABELS[p], pooled, items, clusters);
}

main();

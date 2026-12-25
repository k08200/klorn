/**
 * Lane benchmark: ONE run of one pipeline over eval/lane-bench-v1.json
 * (docs/judge/lane-standard.md is the definition of correct).
 *
 *   --pipeline=keyword   no LLM: the deterministic front + the v2 keyword fallback
 *   --pipeline=v2        the production judge (judgeEmail)
 *   --pipeline=v3        the production facts extractor + policy (JUDGE_V3_POLICY path)
 *
 * One process per run on purpose: the v2 judge keeps an in-process prompt
 * cache, so a second run in the same process would be a replay.
 *
 * Usage (from packages/api; the LLM pipelines need the eval env, as v3-bench):
 *   LLM_PROVIDER_ORDER=anthropic JUDGE_INCLUDE_BODY=true GLOBAL_DAILY_COST_CAP_CENTS=0 \
 *   LLM_USAGE_LOG_DISABLED=true DATABASE_URL=postgresql://eval:eval@localhost:5432/eval \
 *   npx tsx scripts/lane-bench.ts --pipeline=v2 --model=claude-haiku-5-5 --run=1 \
 *     --out=/tmp/lane/v2.1.json [--split=dev|heldout] [--limit=60] [--concurrency=4] [--delay=100] [--emit]
 *
 * Exit codes: 0 ok; 1 bad args or unsafe env; 3 instrument degraded (an item
 * fell to the keyword fallback, got no facts, or was served by another model).
 * Writes lanes, scores, facts and token usage only; never API keys.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { installCallTap } from "../src/eval-v3/call-tap.js";

// Before any app import: the provider SDK clients pick up the wrapped fetch.
const tap = installCallTap();

function arg(name: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function intArg(name: string, fallback: number, min: number, max: number): number {
  const raw = arg(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`--${name} must be an integer in [${min}, ${max}]`);
  }
  return n;
}

async function main(): Promise<number> {
  const [io, bench, runner, metrics] = await Promise.all([
    import("../src/eval-v3/bench-io.js"),
    import("../src/eval-v3/lane-bench.js"),
    import("../src/eval-v3/lane-runner.js"),
    import("../src/eval-v3/metrics.js"),
  ]);
  const pipeline = arg("pipeline");
  if (!(runner.LANE_PIPELINES as readonly string[]).includes(pipeline ?? "")) {
    throw new Error(`--pipeline must be one of ${runner.LANE_PIPELINES.join(", ")}`);
  }
  const model = arg("model") ?? "claude-haiku-5-5";
  const out = arg("out");
  if (!out) throw new Error("--out is required");
  const split = arg("split") ?? "all";
  if (!["all", "dev", "heldout"].includes(split))
    throw new Error("--split must be all, dev or heldout");
  const run = intArg("run", 1, 1, 1000);
  const concurrency = intArg("concurrency", 4, 1, 8);
  const delayMs = intArg("delay", 100, 0, 60_000);
  const limit = arg("limit") === undefined ? undefined : intArg("limit", 0, 1, 100_000);
  if (pipeline !== "keyword") io.assertEvalEnv(process.env);

  // --set=<name>: another set file under eval/ with the same schema.
  const setName = arg("set") ?? "lane-bench-v1";
  if (!/^[a-z0-9-]{1,60}$/.test(setName)) throw new Error("--set must be a file name in eval/");
  const set = bench.parseLaneBenchSet(
    JSON.parse(readFileSync(resolve(`eval/${setName}.json`), "utf8")),
  );
  const items = set.items.filter((i) => split === "all" || i.split === split).slice(0, limit);
  console.log(
    `lane-bench: ${pipeline} × ${model} run ${run}: ${items.length} items (split ${split}), concurrency ${concurrency}`,
  );

  // Eval branch only: a hard stop on spending, across all runs of this job.
  const CAP_USD = 0.3;
  const spentFile = resolve("lane-bench-out/spent.txt");
  const { existsSync } = await import("node:fs");
  const { callCostUsd: priceOf } = await import("../src/eval-v3/call-tap.js");
  const before = existsSync(spentFile) ? Number(readFileSync(spentFile, "utf8")) : 0;
  const spentNow = () => before + tap.calls.reduce((s, c) => s + priceOf(c), 0);
  const guard = () => {
    const spent = spentNow();
    if (pipeline !== "keyword") writeFileSync(spentFile, String(spent), "utf8");
    if (spent < CAP_USD) return;
    console.error(`COST CAP: $${spent.toFixed(4)} of $${CAP_USD} spent; stopped`);
    process.exit(9);
  };
  guard();
  const timer = setInterval(guard, 250);

  const started = Date.now();
  const { mapPool } = await import("../src/eval-v3/runner.js");
  const rows = await mapPool(items, concurrency, pipeline === "keyword" ? 0 : delayMs, (item) =>
    pipeline === "keyword"
      ? Promise.resolve(runner.judgeLaneKeyword(item))
      : pipeline === "v2"
        ? runner.judgeLaneV2(item, model)
        : runner.judgeLaneV3(item, model, pipeline === "v34" ? "v3.4" : "v3.1"),
  );
  await tap.settle();
  clearInterval(timer);
  if (pipeline !== "keyword") writeFileSync(spentFile, String(spentNow()), "utf8");

  const degraded =
    pipeline === "keyword"
      ? 0
      : rows.filter((r) => r.source === "keyword-fallback" || r.source === "v3-no-facts").length;
  const servedByOther = pipeline === "keyword" ? 0 : io.countServedByOther(tap.calls, model);
  const ok = tap.calls.filter((c) => c.status >= 200 && c.status < 300);
  const { callCostUsd } = await import("../src/eval-v3/call-tap.js");
  const costUsd = ok.reduce((s, c) => s + callCostUsd(c), 0);
  const summary = metrics.summarizeLanes(rows);
  const meta = {
    set: set.metadata.version,
    standard: set.metadata.standard,
    pipeline,
    model: pipeline === "keyword" ? "(none)" : model,
    run,
    split,
    items: items.length,
    ranAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    includeBody: ["1", "true", "yes"].includes(
      (process.env.JUDGE_INCLUDE_BODY ?? "").toLowerCase(),
    ),
    timeAnchor: process.env.JUDGE_TIME_ANCHOR ?? "(unset)",
    // Every judge flag set for this run, so a report can never mix conditions unnoticed.
    flags: Object.fromEntries(
      Object.entries(process.env)
        .filter(([k]) => /^(JUDGE|CI_NOISE|TIER)_/.test(k) && k !== "JUDGE_MODEL")
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
    degraded,
    servedByOther,
    calls: ok.length,
    costUsd,
    p50Ms: metrics.percentile(
      ok.map((c) => c.ms),
      50,
    ),
    p90Ms: metrics.percentile(
      ok.map((c) => c.ms),
      90,
    ),
  };
  writeFileSync(resolve(out), JSON.stringify({ meta, summary, rows }, null, 1), "utf8");
  // The same run in compact form: small enough to print to a CI log
  // (--emit), which is how a run leaves a runner whose artifacts cannot be fetched.
  const byId = new Map(items.map((i) => [i.id, i]));
  const compact = {
    meta,
    rows: rows.map((r) => {
      const item = byId.get(r.id);
      const v32 =
        item && r.source === "v3" && r.facts
          ? runner.laneFromStoredFacts(item, r.facts, r.automatedSender === true, "v3.2").lane
          : undefined;
      return {
        id: r.id,
        predicted: r.predicted,
        source: r.source,
        decidedBy: r.decidedBy,
        confidence: r.confidence ?? undefined,
        predictedV32: v32 !== undefined && v32 !== r.predicted ? v32 : undefined,
        // v3 facts and the one pre-fact the policy reads, for the same reason:
        // a policy change over the same facts can be measured offline.
        facts: r.source === "v3" ? r.facts : undefined,
        auto: r.source === "v3" && r.automatedSender === true ? true : undefined,
        other: r.source === "v3" && r.asksSomeoneElse === true ? true : undefined,
      };
    }),
  };
  if (process.argv.includes("--emit")) {
    const { gzipSync } = await import("node:zlib");
    const payload = gzipSync(Buffer.from(JSON.stringify(compact), "utf8")).toString("base64");
    const size = 4000;
    const parts = Math.ceil(payload.length / size);
    for (let i = 0; i < parts; i++) {
      console.log(
        `LANEBENCH ${pipeline}.${run} ${i + 1}/${parts} ${payload.slice(i * size, (i + 1) * size)}`,
      );
    }
  }
  console.log(
    `score ${summary.score.toFixed(1)} · exact ${summary.accuracy.hit}/${summary.accuracy.n} · macro-F1 ${summary.macroF1.toFixed(3)} · cost $${costUsd.toFixed(4)} over ${ok.length} calls`,
  );
  console.log(`wrote ${resolve(out)}`);
  if (degraded > 0 || servedByOther > 0) {
    console.error(
      `INSTRUMENT DEGRADED: ${degraded} item(s) without a model answer, ${servedByOther} call(s) served by another model.`,
    );
    return 3;
  }
  return 0;
}

main().then(
  // Exit only once stdout has drained: with --emit the run is printed as many
  // long lines, and an immediate exit cut the last ones off in CI (a pipe).
  (code) => process.stdout.write("", () => process.exit(code)),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);

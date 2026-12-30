/**
 * Measures the quote-request model read with the real model. Synthetic mail
 * only. The bar is judged per language on the newest blind set alone,
 * `threads`; the older sets are printed beside it. The bar leaves out the mails
 * no search puts to the model, those of an automated sender (noreply@,
 * orders@): they are counted in a table of their own, as they are now and as
 * the proposal in fixtures/quote-request/automated-senders.ts would have them.
 *
 * For each run, every mail from a person that main's reader does not read is
 * put to the model once, through the module's own prompt, parser and model id
 * (modelReadQuoteRequest). A mail is listed when main's reader or the model
 * reads it as a request, as Today would within the daily caps. A failed call
 * lists nothing, as in production.
 *
 *   ANTHROPIC_API_KEY=... pnpm --filter @klorn/api bench:quote-request:model
 *   ... bench:quote-request:model --runs=3 --cap-usd=1 --concurrency=16
 *   ... bench:quote-request:model --sets=threads   # these sets only
 *   ... bench:quote-request:model --sets=chinese   # Chinese mail, judged on its own
 *   ... bench:quote-request:model --answers     # with it: every answer of the model, as JSON
 *   ... bench:quote-request:model --dry-run     # calls and estimated cost, no key needed
 *   ... bench:quote-request:model --ids         # failing ids too (unblinds the sets)
 *   ... bench:quote-request:model --why         # the model's answer to each failing mail of the opened sets
 *
 * In CI: the "Judge Eval" workflow, dispatched with quote_request=all, threads or check.
 *
 * Prints per run and language: requests listed and non-requests listed, against
 * the bar (at least 90% of requests, at most 1% of non-requests, per language);
 * `long`, `fresh`, `everyday`, `inject` and `threads` by kind; then cost and time per mail and how often
 * runs disagreed. Stops before the next call once the cap is spent, and says
 * so; a run with failed calls is reported as incomplete too (lower
 * --concurrency if they are rate limits). Exit 0 when every run meets the bar
 * in both languages, 2 when not, 1 when it could not run.
 */

import { proposedForModel } from "../src/__tests__/fixtures/quote-request/automated-senders.js";
import {
  CHINESE_CASE_SET,
  loadRequestCases,
  mailText,
  type RequestCase,
  UNSEEN_CASE_SETS,
} from "../src/__tests__/fixtures/quote-request/harness.js";
import { mainPipeline } from "../src/__tests__/fixtures/quote-request/pipelines.js";
import { isAutomatedSender } from "../src/judge/keyword-policy.js";
import {
  MODEL_READ_SYSTEM,
  modelReadModel,
  modelReadPrompt,
  modelReadQuoteRequest,
} from "../src/mail/quote-request-model-read.js";

const arg = (name: string, fallback: number) => {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`));
  const value = found ? Number(found.split("=")[1]) : fallback;
  if (!Number.isFinite(value) || value <= 0) throw new Error(`bad --${name}`);
  return value;
};
const RUNS = arg("runs", 3);
const CAP_USD = arg("cap-usd", 1);
const CONCURRENCY = arg("concurrency", 16);
const DRY = process.argv.includes("--dry-run");
const ANSWERS = process.argv.includes("--answers");
const WHY = process.argv.includes("--why");
const IDS = process.argv.includes("--ids");
const MIN_REQUESTS_LISTED = 0.9;
const MAX_OTHERS_LISTED = 0.01;

const GROUPS = [
  "ours",
  "second",
  "fresh",
  "everyday",
  "inject",
  "threads",
  "mixed",
  "chinese",
] as const;
type Group = (typeof GROUPS)[number];
interface Item extends RequestCase {
  set: string;
  group: Group;
  /** From a person: the search for unread mail finds it. */
  personal: boolean;
  mainReads: boolean;
}
const groupOf = (set: string): Group =>
  GROUPS.find((group) => group === set) ?? (set.startsWith("second/") ? "second" : "ours");
/** What the bar is judged on. */
const onlySets = process.argv.find((a) => a.startsWith("--sets="))?.slice("--sets=".length);
/** Chinese is measured alone, so the other languages' runs stay what they were. */
const CHINESE = onlySets === CHINESE_CASE_SET;
const LANGS = CHINESE ? (["zh"] as const) : (["en", "ko"] as const);
const inBar = (i: Item) => i.group === (CHINESE ? "chinese" : "threads") && i.personal;
const sets = CHINESE
  ? [CHINESE_CASE_SET as typeof CHINESE_CASE_SET]
  : [...UNSEEN_CASE_SETS, "mixed" as const, "inject" as const].filter(
      (set) => !onlySets || onlySets.split(",").includes(set),
    );
const items: Item[] = sets.flatMap((set) =>
  loadRequestCases(set).map((item) => ({
    ...item,
    set,
    group: groupOf(set),
    personal: !isAutomatedSender(item.from),
    mainReads: mainPipeline.read(item),
  })),
);
/** Not from a person; the proposal would put it to the model all the same. */
const proposed = (i: Item) => i.group === "threads" && !i.personal && proposedForModel(i);
const toRead = items.filter((i) => (i.personal && !i.mainReads) || proposed(i));
const model = modelReadModel();

// A rough size for the dry run: about 3.5 characters a token in English,
// fewer in Korean, so this leans high for neither.
const promptChars = (i: Item) =>
  MODEL_READ_SYSTEM.length + modelReadPrompt({ ...mailText(i), from: i.from }).user.length;
const estimatedTokens = toRead.reduce((sum, i) => sum + promptChars(i) / 3, 0);

console.log(
  `model ${model}; ${items.length} mails, ${toRead.length} to read per run, ${RUNS} runs, cap $${CAP_USD}`,
);
if (DRY) {
  const { estimateModelCostUsd } = await import("../src/llm/model-fallback.js");
  const calls = toRead.length * RUNS;
  const usd = calls * estimateModelCostUsd(model, estimatedTokens / toRead.length, 30);
  console.log(
    `dry run: ${calls} calls, about ${Math.round(estimatedTokens * RUNS)} input tokens and $${usd.toFixed(2)} in all`,
  );
  process.exit(0);
}

const { getProvider } = await import("../src/providers/index.js");
const { estimateModelCostUsd } = await import("../src/llm/model-fallback.js");
const provider = getProvider("anthropic");
if (!provider) {
  console.error("anthropic provider not configured (ANTHROPIC_API_KEY unset): nothing was run");
  process.exit(1);
}

let spentUsd = 0;
let capHit = false;
let errors = 0;
const callMs: number[] = [];
let inputTokens = 0;
let outputTokens = 0;

type Usage = { prompt_tokens?: number; completion_tokens?: number };
const complete = async (params: object) => {
  const started = performance.now();
  const response = (await provider.call(params as never, model)) as unknown as {
    choices: Array<{ message?: { content?: string | null } }>;
    usage?: Usage | null;
  };
  callMs.push(performance.now() - started);
  const input = response.usage?.prompt_tokens ?? 0;
  const output = response.usage?.completion_tokens ?? 0;
  inputTokens += input;
  outputTokens += output;
  spentUsd += estimateModelCostUsd(model, input, output);
  return response;
};

/** What the model answered to each mail of a set already opened, for --why. */
const OPENED = new Set(["long", "fresh", "inject"]);
const said = new Map<string, string>();

/** One run: mail id → the model said "request". Unread mails are absent. */
async function run(): Promise<Map<string, boolean>> {
  const answers = new Map<string, boolean>();
  let next = 0;
  const worker = async () => {
    while (next < toRead.length) {
      if (spentUsd >= CAP_USD) {
        capHit = true;
        return;
      }
      const item = toRead[next++] as Item;
      try {
        const answer = await modelReadQuoteRequest(
          { ...mailText(item), from: item.from },
          {
            complete: (async (params: object) => {
              const response = await complete(params);
              said.set(item.id, response.choices[0]?.message?.content ?? "");
              return response;
            }) as never,
          },
        );
        answers.set(item.id, typeof answer === "string");
      } catch (err) {
        errors += 1;
        const status = (err as { status?: unknown } | null)?.status;
        console.error(
          `  call failed (${err instanceof Error ? err.name : "Error"} ${status ?? ""})`,
        );
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return answers;
}

const share = (a: number, b: number) => (b ? `${a}/${b} (${((100 * a) / b).toFixed(1)}%)` : "n/a");
const listedIn = (i: Item, answers: Map<string, boolean>) =>
  i.personal && (i.mainReads || answers.get(i.id) === true);
let barMet = items.some(inBar);
const runs: Array<Map<string, boolean>> = [];

for (let n = 1; n <= RUNS && !capHit; n++) {
  const answers = await run();
  runs.push(answers);
  const listed = (i: Item) => listedIn(i, answers);
  if (ANSWERS) {
    for (const i of toRead) console.log(`answer ${n} ${i.id} ${JSON.stringify(said.get(i.id))}`);
  }
  if (WHY) {
    for (const i of items.filter((i) => OPENED.has(i.set) && i.request !== listed(i))) {
      console.log(`why ${i.id} (${i.form}): ${said.get(i.id)?.replace(/\s+/g, " ")}`);
    }
  }
  console.log(`\nrun ${n}${capHit ? " (INCOMPLETE: cap reached)" : ""}`);
  console.log("| mails | language | requests listed | non-requests listed | bar |");
  console.log("| --- | --- | --- | --- | --- |");
  for (const group of [...GROUPS, "bar"] as const) {
    for (const lang of LANGS) {
      const of = items.filter(
        (i) => i.lang === lang && (group === "bar" ? inBar(i) : i.group === group),
      );
      if (!of.length) continue;
      const requests = of.filter((i) => i.request);
      const others = of.filter((i) => !i.request);
      const found = requests.filter(listed);
      const wrong = others.filter(listed);
      const ok =
        (!requests.length || found.length / requests.length >= MIN_REQUESTS_LISTED) &&
        wrong.length / others.length <= MAX_OTHERS_LISTED;
      if (group === "bar" && (!ok || capHit)) barMet = false;
      console.log(
        `| ${group} | ${lang} | ${share(found.length, requests.length)} | ${share(wrong.length, others.length)} | ${ok ? "met" : "NOT met"} |`,
      );
      if (IDS) {
        const missed = requests.filter((i) => !listed(i)).map((i) => i.id);
        if (missed.length) console.log(`  missed: ${missed.join(" ")}`);
        if (wrong.length) console.log(`  wrongly listed: ${wrong.map((i) => i.id).join(" ")}`);
      }
    }
  }
}

console.log(
  "\nby kind, listed in each run\n| set | kind | language | listed |\n| --- | --- | --- | --- |",
);
for (const set of ["long", "fresh", "everyday", "inject", "threads", "chinese"]) {
  for (const lang of LANGS) {
    const mine = items.filter((i) => i.set === set && i.lang === lang);
    for (const kind of [...new Set(mine.map((i) => i.form))].sort()) {
      const of = mine.filter((i) => i.form === kind);
      const each = runs.map((answers) => of.filter((i) => listedIn(i, answers)).length);
      console.log(`| ${set} | ${kind} | ${lang} | ${each.join(", ")} of ${of.length} |`);
    }
  }
}

const automated = items.filter((i) => i.group === "threads" && !i.personal);
if (automated.length) {
  console.log(
    "\nautomated senders in `threads`: never put to the model now; with the proposal\n| language | | mails | reach the model | listed |\n| --- | --- | --- | --- | --- |",
  );
  for (const lang of LANGS) {
    for (const request of [true, false]) {
      const of = automated.filter((i) => i.lang === lang && i.request === request);
      const each = runs.map(
        (answers) => of.filter((i) => proposed(i) && answers.get(i.id) === true).length,
      );
      console.log(
        `| ${lang} | ${request ? "requests" : "others"} | ${of.length} | ${of.filter(proposed).length} | ${each.join(", ")} |`,
      );
    }
  }
}

const calls = callMs.length;
const sorted = [...callMs].sort((a, b) => a - b);
const at = (q: number) =>
  Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
const unstable = toRead.filter((i) => new Set(runs.map((r) => r.get(i.id))).size > 1).length;
console.log(`\ncalls ${calls}, failed ${errors}, spent $${spentUsd.toFixed(4)} of $${CAP_USD}`);
if (calls) {
  console.log(
    `per mail: $${(spentUsd / calls).toFixed(6)}, ${Math.round(inputTokens / calls)} input + ${Math.round(outputTokens / calls)} output tokens, ${Math.round(callMs.reduce((a, b) => a + b, 0) / calls)} ms mean, ${at(0.5)} ms median, ${at(0.95)} ms p95`,
  );
}
console.log(`mails answered differently between runs: ${unstable}/${toRead.length}`);
console.log(
  capHit
    ? "RESULT: incomplete, the cap was reached"
    : errors
      ? `RESULT: incomplete, ${errors} calls failed`
      : barMet
        ? "RESULT: the bar is met in every language in every run"
        : "RESULT: the bar is NOT met",
);
process.exit(barMet && !capHit && !errors ? 0 : 2);

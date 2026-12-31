/**
 * Runs the detailed mail-flow standard (benchmark/mail-flow/situations.mjs) on set 3 or 4
 * against the judge's model. Costs money: it stops at --cap-usd.
 *
 *   npx tsx scripts/mail-flow-detail-bench.ts --run [--set=3] [--runs=3] [--replies] [--cap-usd=0.5]
 */

import type { DetailCase } from "../../../benchmark/mail-flow/score-detail.mjs";
import { loadDetailCases, scoreDetail } from "../../../benchmark/mail-flow/score-detail.mjs";
import { parseLlmJson } from "../src/llm/llm-json.js";
import { estimateModelCostUsd } from "../src/llm/model-fallback.js";
import { createCompletion, JUDGE_MODEL } from "../src/llm/openai.js";
import { REPLY_SYSTEM, SYSTEM, userPrompt } from "./mail-flow-prompts.js";

const arg = (name: string, fallback: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const model = arg("model", JUDGE_MODEL);
const cap = Number(arg("cap-usd", "0.5"));
let spent = 0;

async function call(system: string, c: DetailCase, json: boolean, mode = ""): Promise<string> {
  if (spent >= cap) throw new Error("cost limit reached");
  const r = await createCompletion({
    model,
    temperature: 0,
    max_tokens: 1500,
    ...(json ? { response_format: { type: "json_object" as const } } : {}),
    messages: [
      { role: "system", content: system },
      { role: "user", content: `${mode}${userPrompt(c)}` },
    ],
  });
  const { prompt_tokens = 0, completion_tokens = 0 } = r.usage ?? {};
  spent += estimateModelCostUsd(model, prompt_tokens, completion_tokens);
  return r.choices[0]?.message?.content ?? "";
}

type Given = { id: string } & Record<string, unknown>;

async function judge(c: DetailCase, again = true): Promise<Given> {
  try {
    const a = parseLlmJson<Record<string, unknown>>(await call(SYSTEM, c, true));
    if (typeof a.state === "string") return { ...a, id: c.id };
  } catch (err) {
    console.error(`${c.id}: ${err instanceof Error ? err.message.slice(0, 80) : "failed"}`);
  }
  return again && spent < cap ? judge(c, false) : { id: c.id };
}

async function inBatches<T>(cases: DetailCase[], f: (c: DetailCase) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < cases.length; i += 8)
    out.push(...(await Promise.all(cases.slice(i, i + 8).map(f))));
  return out;
}

const cases = loadDetailCases(Number(arg("set", "3")));
const replying = cases.filter((c) => c.reply);
if (!process.argv.includes("--run")) {
  const runs = Number(arg("runs", "3"));
  // Per mail: a sum over all mails would fall into the price for very long prompts.
  const usd = cases.reduce(
    (sum, c) =>
      sum + estimateModelCostUsd(model, (SYSTEM.length + userPrompt(c).length) / 2.8, 500),
    0,
  );
  console.log(
    `${cases.length} mails, ${replying.length} replies; ${runs} runs: about $${(usd * runs).toFixed(3)}, stops at $${cap}`,
  );
} else {
  for (let run = 1; run <= Number(arg("runs", "3")); run++) {
    const given = await inBatches(cases, (c) => judge(c));
    console.log(`DETAIL ${JSON.stringify({ run, model, ...scoreDetail(cases, given), given })}`);
  }
  if (process.argv.includes("--replies")) {
    const replies = await inBatches(replying, async (c) => ({
      id: c.id,
      text: await call(REPLY_SYSTEM, c, false, `Mode: ${c.gold.send}\n`).catch(() => ""),
    }));
    console.log(`REPLIES ${JSON.stringify(replies)}`);
  }
  console.log(`SPENT $${spent.toFixed(4)}`);
}

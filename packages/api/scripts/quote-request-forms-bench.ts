/**
 * Measures requests from a website's contact form (QUOTE_REQUEST_FORMS_ENABLED)
 * on made-up mail: how many are found, how many other mails are listed, and
 * whether the reply would go to the visitor. The path is the product's own
 * (fixtures/quote-request/forms.ts): form rule, main's rule, then the model
 * with the module's prompt and parser.
 *
 *   pnpm --filter @klorn/api bench:quote-request:forms --dry-run   # no model, no key
 *   ANTHROPIC_API_KEY=... pnpm --filter @klorn/api bench:quote-request:forms
 *   ... --runs=3 --cap-usd=0.5 --set=forms --ids    # failing ids too (unblinds)
 *   ... --set=forms --why                           # and what the model answered to them
 *
 * In CI: the "Judge Eval" workflow, dispatched with quote_request=forms.
 *
 * The bar, per language and run: at least 90% of requests found, at most 1% of
 * other mails listed, and no reply addressed to the wrong person. Exit 0 when
 * every run meets it, 2 when not, 1 when it could not run.
 */

import {
  addressResult,
  type FormCase,
  loadFormCases,
  readFormCase,
} from "../src/__tests__/fixtures/quote-request/forms.js";
import { snippetOf } from "../src/__tests__/fixtures/quote-request/harness.js";
import { modelReadModel, modelReadQuoteRequest } from "../src/mail/quote-request-model-read.js";

const text = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const number = (name: string, fallback: number) => {
  const value = Number(text(name) ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`bad --${name}`);
  return value;
};
const RUNS = number("runs", 3);
const CAP_USD = number("cap-usd", 0.5);
const CONCURRENCY = 16;
const IDS = process.argv.includes("--ids");
const WHY = process.argv.includes("--why");
const DRY = process.argv.includes("--dry-run");

const items = loadFormCases(text("set")).map((mail) => ({ mail, reading: readFormCase(mail) }));
type Item = (typeof items)[number];
const LANGS = ["en", "ko"] as const;
const share = (a: number, b: number) => (b ? `${a}/${b} (${((100 * a) / b).toFixed(1)}%)` : "n/a");
const of = (lang: string, request?: boolean) =>
  items.filter(({ mail }) => mail.lang === lang && (request ?? mail.request) === mail.request);
const results = (list: Item[], result: string) =>
  list.filter(({ mail, reading }) => addressResult(mail, reading) === result);

console.log(`${items.length} mails; before the model:\n`);
console.log(
  "| language | requests taken for a form | requests that reach a reader | others that reach the model | address right | none, rightly | missed | WRONG |\n| --- | --- | --- | --- | --- | --- | --- | --- |",
);
for (const lang of LANGS) {
  const requests = of(lang, true);
  const others = of(lang, false);
  const reach = requests.filter(({ reading }) => reading.asked || reading.mainReads);
  console.log(
    `| ${lang} | ${share(requests.filter(({ reading }) => reading.form).length, requests.length)} | ${share(reach.length, requests.length)} | ${share(others.filter(({ reading }) => reading.asked).length, others.length)} | ${["right", "none, rightly", "missed", "WRONG"].map((r) => results(requests, r).length).join(" | ")} |`,
  );
  if (IDS) {
    for (const r of ["missed", "WRONG"]) {
      const ids = results(requests, r).map(({ mail }) => mail.id);
      if (ids.length) console.log(`  ${r}: ${ids.join(" ")}`);
    }
  }
}
if (DRY) process.exit(0);

const { getProvider } = await import("../src/providers/index.js");
const { estimateModelCostUsd } = await import("../src/llm/model-fallback.js");
const provider = getProvider("anthropic");
if (!provider) {
  console.error("anthropic provider not configured (ANTHROPIC_API_KEY unset): nothing was run");
  process.exit(1);
}
const model = modelReadModel();
let spentUsd = 0;
let calls = 0;
let failed = 0;
let capHit = false;
const said = new Map<string, string>();
const complete = async (params: object) => {
  const response = (await provider.call(params as never, model)) as unknown as {
    choices: Array<{ message?: { content?: string | null } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  };
  calls += 1;
  const { prompt_tokens = 0, completion_tokens = 0 } = response.usage ?? {};
  spentUsd += estimateModelCostUsd(model, prompt_tokens, completion_tokens);
  return response;
};

async function run(): Promise<Set<FormCase>> {
  const listed = new Set(items.filter((i) => i.reading.mainReads).map(({ mail }) => mail));
  const toRead = items.filter(({ reading }) => reading.asked);
  let next = 0;
  const worker = async () => {
    while (next < toRead.length) {
      if (spentUsd >= CAP_USD) {
        capHit = true;
        return;
      }
      const { mail, reading } = toRead[next++] as Item;
      const { from, subject, body } = mail;
      try {
        const answer = await modelReadQuoteRequest(
          {
            from,
            subject,
            body,
            snippet: snippetOf(body),
            ...(reading.form ? { form: true } : {}),
          },
          {
            complete: (async (params: object) => {
              const response = await complete(params);
              said.set(mail.id, response.choices[0]?.message?.content ?? "");
              return response;
            }) as never,
          },
        );
        if (typeof answer === "string") listed.add(mail);
      } catch (err) {
        failed += 1;
        console.error(`  call failed (${err instanceof Error ? err.name : "Error"})`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return listed;
}

let barMet = LANGS.every((lang) => results(of(lang, true), "WRONG").length === 0);
const runs: Array<Set<FormCase>> = [];
console.log(
  `\nmodel ${model}, ${RUNS} runs, cap $${CAP_USD}\n\n| run | language | requests listed | others listed | bar |\n| --- | --- | --- | --- | --- |`,
);
for (let n = 1; n <= RUNS && !capHit; n++) {
  const listed = await run();
  runs.push(listed);
  for (const lang of LANGS) {
    const requests = of(lang, true);
    const others = of(lang, false);
    const found = requests.filter(({ mail }) => listed.has(mail));
    const wrong = others.filter(({ mail }) => listed.has(mail));
    const met = found.length >= 0.9 * requests.length && wrong.length <= 0.01 * others.length;
    if (!met) barMet = false;
    console.log(
      `| ${n} | ${lang} | ${share(found.length, requests.length)} | ${share(wrong.length, others.length)} | ${met ? "met" : "NOT met"} |`,
    );
    if (IDS) {
      const missed = requests.filter(({ mail }) => !listed.has(mail));
      console.log(`  not listed: ${missed.map(({ mail }) => mail.id).join(" ") || "none"}`);
      console.log(`  wrongly listed: ${wrong.map(({ mail }) => mail.id).join(" ") || "none"}`);
    }
    if (WHY) {
      for (const { mail, reading } of of(lang).filter(
        ({ mail }) => mail.request !== listed.has(mail),
      )) {
        const answer = said.get(mail.id)?.replace(/\s+/g, " ") ?? "(not asked)";
        console.log(`  why ${mail.id} (${mail.form}, form ${reading.form}): ${answer}`);
      }
    }
  }
}
console.log("\n| kind | language | listed in each run |\n| --- | --- | --- |");
for (const lang of LANGS) {
  for (const kind of [...new Set(of(lang).map(({ mail }) => mail.form))].sort()) {
    const mails = of(lang).filter(({ mail }) => mail.form === kind);
    const each = runs.map((listed) => mails.filter(({ mail }) => listed.has(mail)).length);
    console.log(`| ${kind} | ${lang} | ${each.join(", ")} of ${mails.length} |`);
  }
}
console.log(
  `\ncalls ${calls}, failed ${failed}, spent $${spentUsd.toFixed(4)} of $${CAP_USD}, $${(spentUsd / Math.max(1, calls)).toFixed(6)} a mail`,
);
const whole = !capHit && failed === 0;
console.log(
  `RESULT: ${whole ? (barMet ? "the bar is met in both languages in every run" : "the bar is NOT met") : "incomplete"}`,
);
process.exit(barMet && whole ? 0 : 2);

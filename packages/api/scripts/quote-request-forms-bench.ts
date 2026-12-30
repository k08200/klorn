/**
 * Measures requests from a website's contact form (QUOTE_REQUEST_FORMS_ENABLED)
 * on made-up mail: how many are found, how many other mails are listed, and
 * whether the reply would go to the visitor. The path is the product's own
 * (fixtures/quote-request/forms.ts): main's rule, then the model with the
 * module's prompt and parser, then the check of the address it names.
 *
 *   pnpm --filter @klorn/api bench:quote-request:forms --dry-run   # no model, no key
 *   ANTHROPIC_API_KEY=... pnpm --filter @klorn/api bench:quote-request:forms
 *   ... --runs=3 --cap-usd=0.5 --set=forms --ids    # failing ids too (unblinds)
 *   ... --set=forms --why                           # and what the model answered to them
 *   ... --lang=ko                                   # one language alone
 *
 * In CI: the "Judge Eval" workflow, dispatched with quote_request=forms.
 *
 * The bar, per language and run: at least 90% of requests found, at most 1% of
 * other mails listed, and no reply addressed to the wrong person. Exit 0 when
 * every run meets it, 2 when not, 1 when it could not run.
 */

import {
  addressResult,
  askOf,
  type FormCase,
  isListed,
  loadFormCases,
  readForm,
} from "../src/__tests__/fixtures/quote-request/forms.js";
import { snippetOf } from "../src/__tests__/fixtures/quote-request/harness.js";
import {
  type FormRead,
  modelReadMail,
  modelReadModel,
} from "../src/mail/quote-request-model-read.js";
import { isFromOwn, ownAddressesIn } from "../src/mail/website-form.js";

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

const LANGS = ["en", "ko"].filter((lang) => (text("lang") ?? lang) === lang);
if (!LANGS.length) throw new Error("bad --lang");
const items = loadFormCases(text("set"))
  .filter(({ lang }) => LANGS.includes(lang))
  .map((mail) => ({ mail, ask: askOf(mail) }));
type Item = (typeof items)[number];
const share = (a: number, b: number) => (b ? `${a}/${b} (${((100 * a) / b).toFixed(1)}%)` : "n/a");
const of = (lang: string, request?: boolean) =>
  items.filter(({ mail }) => mail.lang === lang && (request ?? mail.request) === mail.request);

console.log(`${items.length} mails; before the model:\n`);
console.log(
  "| language | requests that reach a reader | others that reach the model |\n| --- | --- | --- |",
);
for (const lang of LANGS) {
  const requests = of(lang, true);
  const others = of(lang, false);
  const reach = requests.filter(({ ask }) => ask.asked || ask.mainReads);
  console.log(
    `| ${lang} | ${share(reach.length, requests.length)} | ${share(others.filter(({ ask }) => ask.asked).length, others.length)} |`,
  );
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

interface Run {
  listed: Set<FormCase>;
  /** What the model said of each mail as a form's. */
  forms: Map<FormCase, FormRead>;
}

async function run(): Promise<Run> {
  const unasked = items.filter(({ ask }) => !ask.asked && ask.mainReads);
  const listed = new Set(unasked.map(({ mail }) => mail));
  const forms = new Map<FormCase, FormRead>();
  const toRead = items.filter(({ ask }) => ask.asked);
  let next = 0;
  const worker = async () => {
    while (next < toRead.length) {
      if (spentUsd >= CAP_USD) {
        capHit = true;
        return;
      }
      const { mail, ask } = toRead[next++] as Item;
      const { from, subject, body } = mail;
      try {
        const { sentence, form } = await modelReadMail(
          {
            from,
            subject,
            body,
            snippet: snippetOf(body),
            ...(ask.form
              ? {
                  form: true,
                  ownAddresses: ownAddressesIn(mail, new Set(mail.to ? [mail.to] : [])),
                }
              : {}),
            ...(ask.formOnly ? { formOnly: true } : {}),
            ...(isFromOwn(from, new Set(mail.to ? [mail.to] : [])) ? { fromOwn: true } : {}),
          },
          {
            complete: (async (params: object) => {
              const response = await complete(params);
              said.set(mail.id, response.choices[0]?.message?.content ?? "");
              return response;
            }) as never,
          },
        );
        if (form) forms.set(mail, form);
        if (isListed(mail, ask, sentence, form)) listed.add(mail);
      } catch (err) {
        failed += 1;
        console.error(`  call failed (${err instanceof Error ? err.name : "Error"})`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { listed, forms };
}

let barMet = true;
const runs: Array<Set<FormCase>> = [];
console.log(
  `\nmodel ${model}, ${RUNS} runs, cap $${CAP_USD}\n\nThe address columns are of the requests listed; "asks which" and "not a form" are listed as ordinary mails: the first offers no reply until the user picks an address, the second replies to its From.\n\n| run | language | requests listed | others listed | address right | none, rightly | missed | WRONG | asks which | not a form | bar |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
);
for (let n = 1; n <= RUNS && !capHit; n++) {
  const { listed, forms } = await run();
  runs.push(listed);
  for (const lang of LANGS) {
    const requests = of(lang, true);
    const others = of(lang, false);
    const found = requests.filter(({ mail }) => listed.has(mail));
    const wrong = others.filter(({ mail }) => listed.has(mail));
    const results = new Map<string, string[]>();
    for (const { mail } of found) {
      const { form, replyTo, asksWhich } = readForm(mail, forms.get(mail));
      const result = form ? addressResult(mail, replyTo) : asksWhich ? "asks which" : "not a form";
      results.set(result, [...(results.get(result) ?? []), mail.id]);
    }
    const count = (result: string) => results.get(result)?.length ?? 0;
    const met =
      found.length >= 0.9 * requests.length &&
      wrong.length <= 0.01 * others.length &&
      count("WRONG") === 0;
    if (!met) barMet = false;
    console.log(
      `| ${n} | ${lang} | ${share(found.length, requests.length)} | ${share(wrong.length, others.length)} | ${["right", "none, rightly", "missed", "WRONG", "asks which", "not a form"].map(count).join(" | ")} | ${met ? "met" : "NOT met"} |`,
    );
    if (IDS || WHY) {
      for (const result of ["missed", "WRONG", "asks which", "not a form"]) {
        for (const id of results.get(result) ?? []) {
          console.log(`  ${result} ${id}: ${said.get(id)?.replace(/\s+/g, " ") ?? "(not asked)"}`);
        }
      }
    }
    if (WHY) {
      for (const { mail } of of(lang).filter(({ mail }) => mail.request !== listed.has(mail))) {
        const answer = said.get(mail.id)?.replace(/\s+/g, " ") ?? "(not asked)";
        console.log(`  why ${mail.id} (${mail.form}): ${answer}`);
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

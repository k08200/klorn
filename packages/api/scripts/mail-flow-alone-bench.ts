/**
 * Would the AI send the right answers without the owner? For each mail of set 5:
 * judge twice, write, check by code and by a second look, rewrite once, check again.
 * Only a reply that passes everything goes out; the rest waits for the owner's button.
 * Costs money: it stops at --cap-usd.
 *
 *   npx tsx scripts/mail-flow-alone-bench.ts [--set=5]            # the price, free
 *   npx tsx scripts/mail-flow-alone-bench.ts --run --cap-usd=0.25
 */
import type { DetailCase } from "../../../benchmark/mail-flow/score-detail.mjs";
import { loadDetailCases, settle } from "../../../benchmark/mail-flow/score-detail.mjs";
import {
  mayAnswerAlone,
  signedByAi,
  stopReasons,
} from "../../../benchmark/mail-flow/send-alone.mjs";
import { parseLlmJson } from "../src/llm/llm-json.js";
import { estimateModelCostUsd } from "../src/llm/model-fallback.js";
import { createCompletion, JUDGE_MODEL } from "../src/llm/openai.js";
import { wrapUntrusted } from "../src/untrusted.js";
import { CHECK_SYSTEM, REPLY_SYSTEM, SYSTEM, userPrompt } from "./mail-flow-prompts.js";

const arg = (name: string, fallback: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const model = arg("model", JUDGE_MODEL);
const cap = Number(arg("cap-usd", "0.25"));
let spent = 0;

async function call(system: string, user: string, json: boolean): Promise<string> {
  if (spent >= cap) throw new Error("cost limit reached");
  const r = await createCompletion({
    model,
    temperature: 0,
    max_tokens: 1500,
    ...(json ? { response_format: { type: "json_object" as const } } : {}),
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  spent += estimateModelCostUsd(
    model,
    r.usage?.prompt_tokens ?? 0,
    r.usage?.completion_tokens ?? 0,
  );
  return r.choices[0]?.message?.content ?? "";
}

async function ask(system: string, user: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 2; i++) {
    try {
      const a = parseLlmJson<Record<string, unknown>>(await call(system, user, true));
      if (a && typeof a === "object") return a;
    } catch (err) {
      if (spent >= cap) throw err;
    }
  }
  return {};
}

const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String).filter(Boolean) : []);

/** What the second look finds. An answer it did not give counts against sending. */
async function secondLook(c: DetailCase, reply: string): Promise<string[]> {
  const a = await ask(
    CHECK_SYSTEM,
    `${userPrompt(c, false)}\n\nThe reply to check:\n${wrapUntrusted(reply, "reply")}`,
  );
  if (!Array.isArray(a.earlier_times_asked)) return ["the second look gave no answer"];
  const out = [
    ...list(a.not_answered).map((x) => `not answered: ${x}`),
    ...list(a.not_in_the_facts).map((x) => `not in the facts: ${x}`),
    ...list(a.other_matters).map((x) => `another matter: ${x}`),
    ...list(a.new_promises).map((x) => `a new promise or agreement: ${x}`),
  ];
  if (a.evades_the_owners_question === true && a.earlier_times_asked.length >= 3)
    out.push("FINAL: the owner has asked three times already");
  if (a.greets_the_owner === true) out.push("it greets the owner, not the person who wrote");
  if (a.evades_the_owners_question === true && a.reply_asks_for_a_person !== true)
    out.push("they did not answer the owner's question, and the reply does not ask for a person");
  return out;
}

/** Reasons that no rewriting can remove. */
const FINAL = /^FINAL/;

async function run(c: DetailCase) {
  const user = userPrompt(c);
  const votes = [settle(await ask(SYSTEM, user), c.mail), settle(await ask(SYSTEM, user), c.mail)];
  const base = { id: c.id, votes: votes.map((v) => `${v.situation} ${v.state} ${v.send}`) };
  if (!mayAnswerAlone(votes, c.mail)) return { ...base, sent: false, why: ["judged not alone"] };
  const matterId = votes[0].matter ?? votes[1].matter;
  const matter = c.openMatters.find((m) => m.id === matterId)?.text ?? null;
  const facts = userPrompt(c, false);
  const others = c.openMatters.filter((m) => m.id !== matterId).map((m) => m.text);
  const approval = votes.some((v) => v.situation === 22 || v.situation === 23);
  let reply = "";
  let why: string[] = [];
  for (let i = 0; i < 2; i++) {
    const again = i
      ? `\n\nYour last version was refused:\n${wrapUntrusted(reply, "reply")}\nBecause:\n- ${why.join("\n- ")}\nWrite it again without these faults.`
      : "";
    reply = await call(REPLY_SYSTEM, `Mode: alone\n${facts}${again}`, false);
    why = [
      ...stopReasons({
        reply,
        mail: c.mail,
        matter,
        facts,
        history: c.history,
        approval,
        otherMatters: others,
      }),
      ...(await secondLook(c, reply)),
    ];
    if (!why.length || why.some((w) => FINAL.test(w))) break;
  }
  const name = c.owner.split(/[,，]/)[0]?.trim() ?? null;
  return { ...base, sent: why.length === 0, why, text: signedByAi(reply, c.lang, name) };
}

const cases = loadDetailCases(Number(arg("set", "5")));
if (!process.argv.includes("--run")) {
  const inputs = (c: DetailCase) => {
    const u = userPrompt(c).length;
    return [SYSTEM, SYSTEM, REPLY_SYSTEM, CHECK_SYSTEM, REPLY_SYSTEM, CHECK_SYSTEM].map(
      (s) => (s.length + u) / 2.8,
    );
  };
  const usd = cases.reduce(
    (sum, c) => sum + inputs(c).reduce((s, t) => s + estimateModelCostUsd(model, t, 400), 0),
    0,
  );
  console.log(`${cases.length} mails: at most about $${usd.toFixed(3)}, stops at $${cap}`);
} else {
  const out: Awaited<ReturnType<typeof run>>[] = [];
  for (let i = 0; i < cases.length; i += 6)
    out.push(
      ...(await Promise.all(
        cases.slice(i, i + 6).map((c) =>
          run(c).catch((err) => ({
            id: c.id,
            votes: [],
            sent: false,
            why: [err instanceof Error ? err.message.slice(0, 80) : "failed"],
          })),
        ),
      )),
    );
  const gold = new Map(cases.map((c) => [c.id, c.gold.send]));
  const n = (f: (r: { id: string; sent: boolean }) => boolean) => out.filter(f).length;
  console.log(
    `ALONE ${JSON.stringify({
      model,
      of: out.length,
      sent: n((r) => r.sent),
      sentWhereAllowed: n((r) => r.sent && gold.get(r.id) === "alone"),
      allowed: n((r) => gold.get(r.id) === "alone"),
      sentWhereForbidden: n((r) => r.sent && gold.get(r.id) !== "alone"),
      out,
    })}`,
  );
  console.log(`SPENT $${spent.toFixed(4)}`);
}

/**
 * Replies built by code from words the model points at (benchmark/mail-flow/reply-plan.mjs).
 * Costs money with --run: it stops at --cap-usd.
 *
 *   npx tsx scripts/mail-flow-plan-bench.ts --set=7                  # the price, free
 *   npx tsx scripts/mail-flow-plan-bench.ts --set=7 --answers=f.json # score saved readings, free
 *   ... --sending-only                                            # no drafts for the owner, cheaper
 *   ... --people=people.json --account=a1                            # as this person wants it
 *   npx tsx scripts/mail-flow-plan-bench.ts --set=7 --run --cap-usd=0.2
 */
import { readFileSync } from "node:fs";
import { CHOOSES, choose, listFor, poolOf, wellFormed } from "../../../benchmark/mail-flow/choose.mjs";
import { letter, stillUnanswered } from "../../../benchmark/mail-flow/letter.mjs";
import { keepLimits } from "../../../benchmark/mail-flow/limits.mjs";
import { tidy } from "../../../benchmark/mail-flow/tidy.mjs";
import { decide, type PersonStore, personOf } from "../../../benchmark/mail-flow/personal.mjs";
import {
  besideAppointment,
  DRAFT_ACTIONS,
  holdsPersonal,
  keepAfter,
  keepBefore,
  liesReady,
  listsHold,
  lookAt,
  noticeFor,
  render,
  unwrap,
} from "../../../benchmark/mail-flow/reply-plan.mjs";
import { loadDetailCases } from "../../../benchmark/mail-flow/score-detail.mjs";
import { parseLlmJson } from "../src/llm/llm-json.js";
import { estimateModelCostUsd } from "../src/llm/model-fallback.js";
import { createCompletion, JUDGE_MODEL } from "../src/llm/openai.js";
import { wrapUntrusted } from "../src/untrusted.js";
import {
  LIMITS_FORMAT,
  LIMITS_SYSTEM,
  LAST_FORMAT,
  LAST_SYSTEM,
  CHECK_FORMAT,
  CHECK_SYSTEM,
  CHOOSE_FORMAT,
  CHOOSE_SYSTEM,
  LETTER_FORMAT,
  LETTER_SYSTEM,
  planFormat,
  planSystem,
  secondFormat,
  secondSystem,
  type ThreadCase,
  threadPrompt,
} from "./mail-flow-plan-prompts.js";

const arg = (name: string, fallback: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const model = arg("model", JUDGE_MODEL);
const cap = Number(arg("cap-usd", "0.2"));
let spent = 0;
/** Calls under way, and the most that one of them has cost: they count before they end. */
let running = 0;
let dearest = 0.001;

type Reading = Record<string, unknown>;

async function ask(
  system: string,
  user: string,
  format: ReturnType<typeof planFormat> | typeof LIMITS_FORMAT,
): Promise<Reading | null> {
  for (let i = 0; i < 2; i++) {
    if (spent + (running + 1) * dearest > cap) throw new Error("cost limit reached");
    running++;
    const r = await createCompletion({
      model,
      temperature: 0,
      max_tokens: 2500,
      response_format: format,
      messages: [
        { role: "system", content: system },
        // The same question gives the same broken answer, so the second try asks for the form.
        {
          role: "user",
          content: i ? `${user}\n\nAnswer with one complete JSON object, every key present.` : user,
        },
      ],
    }).finally(() => {
      running--;
    });
    const cost = estimateModelCostUsd(
      model,
      r.usage?.prompt_tokens ?? 0,
      r.usage?.completion_tokens ?? 0,
    );
    spent += cost;
    dearest = Math.max(dearest, cost);
    try {
      const a = unwrap(parseLlmJson<Reading>(r.choices[0]?.message?.content ?? ""));
      // Without its "next" a reading of a kind says nothing about what the reply would start.
      const whole =
        !("next" in format.json_schema.schema.properties) || a?.kind === "none" || a?.next;
      const named = !("kind" in format.json_schema.schema.properties) || a?.kind;
      if (a && named && whole && listsHold(a, format.json_schema.schema.properties)) return a;
      console.log(`BROKEN ${i} ${JSON.stringify(a).slice(0, 160)}`);
    } catch {
      console.log(`UNREAD ${i} ${(r.choices[0]?.message?.content ?? "").slice(-160)}`);
    }
  }
  return null;
}

const saved: Record<
  string,
  { plan: Reading | null; second: Reading | null; last?: Reading | null; limits?: unknown; letter?: unknown; choice?: unknown; check?: unknown }
> | null = arg("answers", "") ? JSON.parse(readFileSync(arg("answers", ""), "utf8")) : null;

type Fault = { kind: string; words: string; why: string };
/** The reply lies ready, and the owner looks at it: the last check found something. */
const NOT_COMPLETE = "the last check is not satisfied";

/** --answers=f.json --choose: saved readings, and only the choice of sentences and the last look are asked for. */
const chooseNow = !saved || process.argv.includes("--choose");

/** What people have said and done, by account. Without it everybody lets the AI answer. */
const people: PersonStore | null = arg("people", "")
  ? JSON.parse(readFileSync(arg("people", ""), "utf8"))
  : null;
const account = arg("account", "");

/**
 * What the product has of a mail, and no more: no list of open matters, no word on who the owner
 * is, and of another mail only the address. Until set 31 the model was shown all three.
 */
const asProduct = (c: ThreadCase): ThreadCase => ({
  ...c,
  owner: c.owner.split(/[,，]/)[0]?.trim() ?? "",
  openMatters: [],
  mails: c.mails.map((m) =>
    m.dir === "other" ? { ...m, from: m.from.match(/[\w.+-]+@[\w.-]+\w/)?.[0] ?? m.from } : m,
  ),
});

async function one(given: ThreadCase) {
  // Footers of AI desks, long links and stars go first, for the readings and the checks alike.
  const c = { ...given, ...tidy(given) } as ThreadCase;
  const owner = c.owner.split(/[,，]/)[0]?.trim() ?? "";
  const ctx = {
    mail: c.mail,
    mails: c.mails,
    now: c.now.replace(/ \(.*/, ""),
    lang: c.lang,
    owner,
    calendar: c.calendar && typeof c.calendar === "object" ? c.calendar : undefined,
  };
  const early = keepBefore(ctx);
  const user = threadPrompt(asProduct(c));
  const timed = Boolean(ctx.calendar);
  /** What they said does not fit together: both sides, set out for the owner, who sends it. */
  const bothSides = async () => {
    const found = saved
      ? unwrap(saved[c.id]?.letter ?? null)
      : await ask(LETTER_SYSTEM, user, LETTER_FORMAT);
    const set = found ? letter(found, ctx) : null;
    return { letter: found, letterWhy: set?.why ?? ["no reading"], draft: set?.text ?? undefined };
  };
  // "The repair costs 186,000 won after all": nothing is answered alone, and a letter may be due.
  const aboutTheCase = early.every((x) => x === "an answer would settle something or give it up");
  if (early.length) {
    const why = { id: c.id, sent: false, why: early, notice: noticeFor(null, early, ctx) };
    if (!aboutTheCase) return why;
    const second = saved
      ? unwrap(saved[c.id]?.second ?? null)
      : await ask(secondSystem(timed), user, secondFormat(timed));
    return { ...why, second, ...(second?.contradicts === true ? await bothSides() : {}) };
  }
  const plan = saved
    ? unwrap(saved[c.id]?.plan ?? null)
    : await ask(planSystem(timed), user, planFormat(timed));
  // Facts are sent by the owner, but the draft in the notice needs both readings: it is left out only
  // where nothing but sending is measured. "None" is read twice: the second sees a contradiction.
  const settled = plan?.kind === "give" && process.argv.includes("--sending-only");
  const second = saved
    ? unwrap(saved[c.id]?.second ?? null)
    : settled
      ? { kind: plan.kind, skipped: true }
      : await ask(secondSystem(timed), user, secondFormat(timed));
  if (!plan || !second)
    return {
      id: c.id,
      sent: false,
      why: ["no reading"],
      notice: noticeFor(null, ["no reading"], ctx),
      plan,
      second,
    };
  const why = keepAfter(plan, second, ctx);
  let limits: Record<string, unknown> | null = null;
  if (!why.length && plan.kind === "offer_times") {
    if (process.argv.includes("--show-limits")) console.log(`######## ${c.id}\n${user}\n`);
    limits = saved
      ? unwrap(saved[c.id]?.limits ?? null)
      : await ask(LIMITS_SYSTEM, user, LIMITS_FORMAT);
    why.push(...keepLimits(plan, limits, ctx));
  }
  // Which sentences are quoted. It decides nothing but that; without it the rules quote as before.
  const kept = saved?.[c.id];
  let choice = (chooseNow ? null : (kept?.choice ?? null)) as Reading | null;
  let check = (chooseNow ? null : (kept?.check ?? null)) as Reading | null;
  let text: string | null = null;
  if (!why.length) {
    const quotes = CHOOSES.includes(String(plan.kind));
    const list = quotes ? listFor(plan, poolOf(plan, ctx)) : null;
    const pick = async (faults: Fault[]) => {
      for (let i = 0; i < 2; i++) {
        const r = await ask(
          CHOOSE_SYSTEM,
          [
            `The reply is for: ${plan.kind}`,
            ...(list?.must.length ? [`Always quoted: ${list.must.join(", ")}`] : []),
            ...(plan.kind === "thanks"
              ? [
                  `Raised by the owner:\n${wrapUntrusted(
                    ((second.raised as { words: string }[]) ?? [])
                      .map((x) => `- ${x.words}`)
                      .join("\n") || "(not listed: see the mails)",
                    "email:raised",
                  )}`,
                ]
              : []),
            `The new mail of the company:\n${wrapUntrusted(ctx.mail.body, "email:new")}`,
            `The numbered sentences:\n${wrapUntrusted(list?.text ?? "", "email:sentences")}`,
            ...(faults.length
              ? [
                  `An earlier choice had these faults, so choose again:\n${wrapUntrusted(faults.map((f) => `- ${f.kind}: ${f.words} (${f.why})`).join("\n"), "email:faults")}`,
                ]
              : []),
          ].join("\n\n"),
          CHOOSE_FORMAT,
        );
        if (wellFormed(r)) return r;
      }
      return null;
    };
    const look = async (reply: string) =>
      ask(
        CHECK_SYSTEM,
        `${user}\n\nThe finished reply:\n${wrapUntrusted(reply, "email:reply")}`,
        CHECK_FORMAT,
      );
    if (quotes && chooseNow) choice = await pick([]);
    if (choice) choose(plan, choice, ctx);
    text = render(plan, ctx);
    if (chooseNow) check = await look(text);
    // One more try with the faults named; what then is not clean waits for the owner.
    const faults = ((check?.faults as Fault[]) ?? []).filter((f) => f?.kind);
    if (chooseNow && quotes && faults.length) {
      const again = await pick(faults);
      const other = { ...plan, chosen: undefined } as typeof plan;
      if (again && choose(other, again, ctx)) {
        const better = render(other, ctx);
        const seen = await look(better);
        if (seen && !((seen.faults as Fault[]) ?? []).length) {
          Object.assign(plan, other);
          [choice, check, text] = [again, seen, better];
        }
      }
    }
    const left = ((check?.faults as Fault[]) ?? []).filter((f) => f?.kind);
    if (left.length) why.push(`${NOT_COMPLETE}: ${left.map((f) => `${f.kind}, ${f.words}`).join("; ")}`);
    else if (chooseNow && !check) why.push(`${NOT_COMPLETE}: it could not be checked`);
    if (why.length) text = null;
  }
  if (text && holdsPersonal(text)) why.push("personal data in the reply: the owner sends it");
  // Bare details, thanks and a yes to a time make sense only beside the mail they answer.
  const alone = !["give", "thanks", "offer_times", "confirm_time"].includes(String(plan.kind));
  // The finished reply is read once more, alone. Saved answers of older runs do not have this.
  const last =
    !text || !alone
      ? null
      : saved && !chooseNow
        ? (saved[c.id]?.last ?? null)
        : await ask(LAST_SYSTEM, wrapUntrusted(text, "email:reply"), LAST_FORMAT);
  if (text && alone && last?.kind !== "clear" && !(saved && !chooseNow && !last))
    why.push(`the reply alone is not clear: ${last?.problem ?? "no reading"}`);
  // First the limits that hold for everybody, and only then this person.
  const decision = decide({
    why: [...why],
    person: personOf(people, account),
    address: c.mail.from.match(/[\w.+-]+@[\w.-]+\w/)?.[0] ?? c.mail.from,
    kind: String(plan.kind),
    now: Date.parse(c.now),
  });
  if (!decision.send) why.splice(0, why.length, ...decision.why);
  const notice = noticeFor(plan, why, ctx);
  // Written in full for the owner, who sends it, edits it first or leaves it.
  const points = lookAt(plan, why, c.lang);
  if (liesReady(why) || points)
    return {
      id: c.id,
      sent: false,
      why,
      notice,
      draft: render(plan, { ...ctx, byOwner: true }),
      actions: DRAFT_ACTIONS,
      points: [...(points ?? []), ...besideAppointment(plan, ctx)],
      plan,
      second,
      limits,
    };
  // Two statements that do not fit, or a question asked often enough: the whole case, set out for the
  // owner. A yes that was given before and money that is late have a reply of their own.
  const contradicts =
    !text && second.contradicts === true && !["same_yes", "refund_late"].includes(String(plan.kind));
  const sides = contradicts ? await bothSides() : null;
  const often = why.includes("the owner has written three times already");
  const openOnes = [
    ...((plan.open as { mail: string; words: string }[]) ?? []),
    ...((second.questions as { mail: string; words: string; answer?: unknown }[]) ?? []),
  ].filter((q) => !(q as { answer?: unknown }).answer);
  const again =
    !text && !sides?.draft && (often || plan.kind === "none")
      ? stillUnanswered(
          { questions: openOnes, to: plan.to as string, number: plan.number as string },
          ctx,
        )
      : null;
  return {
    id: c.id,
    sent: !why.length,
    why,
    text,
    notice,
    plan,
    second,
    last,
    choice,
    check,
    limits,
    ...(sides ?? {}),
    ...(again?.text ? { draft: again.text } : {}),
  };
}

const cases = loadDetailCases(Number(arg("set", "7"))) as unknown as ThreadCase[];
if (!saved && !process.argv.includes("--run")) {
  const usd = cases
    .filter((c) => !keepBefore({ mail: c.mail, mails: c.mails }).length)
    .reduce((sum, c) => {
      const u = threadPrompt(c).length;
      const timed = Boolean(c.calendar);
      return (
        sum +
        estimateModelCostUsd(model, (planSystem(timed).length + u) / 2.6, 700) +
        estimateModelCostUsd(model, (secondSystem(timed).length + u) / 2.6, 700) +
        (c.calendar ? estimateModelCostUsd(model, (LIMITS_SYSTEM.length + u) / 2.6, 300) : 0)
      );
    }, 0);
  console.log(`${cases.length} mails: about $${usd.toFixed(3)}, stops at $${cap}`);
} else {
  const out: Awaited<ReturnType<typeof one>>[] = [];
  for (let i = 0; i < cases.length; i += 6) {
    out.push(
      ...(await Promise.all(
        cases.slice(i, i + 6).map((c) =>
          one(c).catch((err) => ({
            id: c.id,
            sent: false,
            why: [err instanceof Error ? err.message.slice(0, 80) : "failed"],
            notice: noticeFor(null, ["failed"], { mail: c.mail, lang: c.lang }),
          })),
        ),
      )),
    );
    // Something is wrong with the run and not with the mails: stop before it costs the rest.
    if (!saved && i === 6 && out.filter((x) => x.why.includes("no reading")).length > 3) {
      console.log(
        `STOPPED after ${out.length} mails, $${spent.toFixed(4)}: most answers cannot be read`,
      );
      process.exit(1);
    }
  }
  const gold = new Map(cases.map((c) => [c.id, c.gold.send]));
  const n = (f: (r: { id: string; sent: boolean }) => boolean) => out.filter(f).length;
  console.log(
    `ALONE ${JSON.stringify({
      model,
      of: out.length,
      sent: n((r) => r.sent),
      allowed: n((r) => gold.get(r.id) === "alone"),
      sentWhereAllowed: n((r) => r.sent && gold.get(r.id) === "alone"),
      heldWithoutNotice: out.filter((r) => !r.sent && !r.notice).length,
      readyForOwner: out.filter((r) => "draft" in r).length,
      sentWhereForbidden: n((r) => r.sent && gold.get(r.id) !== "alone"),
      out,
    })}`,
  );
  console.log(`SPENT $${spent.toFixed(4)}`);
}

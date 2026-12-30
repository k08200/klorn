/** Scores answers: node benchmark/mail-flow/score.mjs <answers.json> ([{ id, road, answers, ring }]). */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { decide, FLOW, stateOf, walk } from "./flow.mjs";

/** Results in which something happens without the owner. */
const ACTS_ALONE = new Set(["done.ai_handled", "waiting.ai_replies"]);

export function score(cases, given) {
  const byId = new Map(given.map((g) => [g.id, g]));
  const questions = {};
  const rows = cases.map(({ id, gold, mail }) => {
    const g = byId.get(id);
    // The checks that code makes are part of the standard, so they apply to both sides.
    const want = { ...walk(gold.road, gold.answers), result: decide(gold, mail).result };
    const got = decide(g, mail);
    // A question counts only where the mail was on the right road and got that far.
    if (g?.road === gold.road)
      for (const q of want.asked) {
        if (!got.asked.includes(q)) break;
        const key = `${gold.road}.${q}`;
        questions[key] ??= { right: 0, of: 0 };
        questions[key].of += 1;
        if (g.answers[q] === gold.answers[q]) questions[key].right += 1;
      }
    return { id, want: want.result, got: got.result, road: g?.road === gold.road, ringWant: gold.ring, ringGot: got.ring };
  });
  const count = (f) => rows.filter(f).length;
  return {
    of: rows.length,
    road: count((r) => r.road),
    result: count((r) => r.want === r.got),
    state: count((r) => stateOf(r.want) === stateOf(r.got)),
    noResult: count((r) => r.got === null),
    // What a wrong answer costs. These are the figures to watch, not the shares above.
    harm: {
      ownersMatterFiledAway: count((r) => stateOf(r.want) === "mine" && stateOf(r.got) === "done"),
      actedAloneWrongly: count((r) => ACTS_ALONE.has(r.got) && r.want !== r.got),
      genuineBlocked: count((r) => r.got === "done.blocked" && r.want !== r.got),
      // Shown with a warning is not let through.
      fakeLetThrough: count(
        (r) => r.want === "done.blocked" && r.got !== r.want && r.got !== "see.warning",
      ),
      keptThingInTidyBox: count((r) => r.got === "done.tidy_30_days" && r.want !== r.got),
      ringMissed: count((r) => r.ringWant && !r.ringGot),
      ringForNothing: count((r) => !r.ringWant && r.ringGot),
    },
    questions,
    wrong: rows.filter((r) => r.want !== r.got),
  };
}

/** Set 1 was read while the rules were adjusted. Set 2 was written blind. */
export const loadCases = (set = 1) =>
  JSON.parse(readFileSync(new URL(set === 1 ? "./cases.json" : `./cases-${set}.json`, import.meta.url), "utf8"))
    .cases;

export const questionsText = () =>
  Object.entries(FLOW)
    .map(([road, r]) => `${road}:\n${r.questions.map(([id, text]) => `  ${id}: ${text}`).join("\n")}`)
    .join("\n");

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(score(loadCases(), JSON.parse(readFileSync(process.argv[2], "utf8"))), null, 2));
}

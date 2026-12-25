#!/usr/bin/env node
// Scores any model's or product's output against the benchmark labels.
//
//   node benchmark/email-triage/score.mjs --pred=out.jsonl
//        [--labels=benchmark/email-triage/data/boundary.candidate-labels.jsonl]
//        [--mails=benchmark/email-triage/data/boundary.mails.jsonl]
//        [--mapping=benchmark/email-triage/mappings/klorn-5-lanes.json]
//        [--part=boundary|phishing] (default boundary; sets --labels and --mails)
//        [--split=dev|validation|all] [--json=report.json]
//
// A prediction line is either the three answers
//   {"id":"…","act":"within_24h|later|never","kind":"personal|scheduling|record|reading|promotion|phishing","reply":"yes|no"}
// or, for a product that only has folders, {"id":"…","folder":"…"} together with
// --mapping (the product's published projection of the answers onto its folders).
// A mail with no line, or an answer outside the list, counts as wrong.
import { readFileSync, writeFileSync } from "node:fs";
import { QUESTIONS, QUESTION_NAMES, answerOf, arg, checkMapping, folderOf, pct, readJsonl } from "./lib.mjs";

const here = "benchmark/email-triage";
const predPath = arg("pred");
if (!predPath) {
  console.error("usage: node benchmark/email-triage/score.mjs --pred=<file.jsonl> [--mapping=<file.json>] [--split=dev]");
  process.exit(1);
}
const part = arg("part") ?? "boundary";
if (!/^[a-z-]{1,40}$/.test(part)) {
  console.error("--part must be the name of a part in data/");
  process.exit(1);
}
const labels = readJsonl(arg("labels") ?? `${here}/data/${part}.candidate-labels.jsonl`);
const mails = new Map(readJsonl(arg("mails") ?? `${here}/data/${part}.mails.jsonl`).map((m) => [m.id, m]));
const split = arg("split") ?? "all";
const mapping = arg("mapping") ? JSON.parse(readFileSync(arg("mapping"), "utf8")) : null;
if (mapping) {
  const problems = checkMapping(mapping);
  if (problems.length > 0) {
    console.error(`mapping not usable:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
}
const pred = new Map(readJsonl(predPath).map((p) => [p.id, p]));
if (pred.size === 0) {
  console.error(`${predPath} is empty: it needs one prediction per line`);
  process.exit(1);
}
const rows = labels.filter((l) => split === "all" || mails.get(l.id)?.split === split);
if (rows.length === 0) {
  console.error(`no labelled mail in split ${split}`);
  process.exit(1);
}

// What a wrong answer to "when must the recipient act" costs. Burying something
// due today is the worst error; showing a record among the to-dos the mildest.
const ACT_COST = {
  within_24h: { within_24h: 0, later: 5, never: 10 },
  later: { within_24h: 3, later: 0, never: 6 },
  never: { within_24h: 4, later: 1, never: 0 },
};
const ACT_DEFAULT = "later";

function classTable(question, pairs) {
  return QUESTIONS[question].map((c) => {
    const support = pairs.filter(([t]) => t === c).length;
    const predicted = pairs.filter(([, p]) => p === c).length;
    const hit = pairs.filter(([t, p]) => t === c && p === c).length;
    const precision = predicted === 0 ? 0 : hit / predicted;
    const recall = support === 0 ? 0 : hit / support;
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    return { answer: c, support, predicted, hit, precision, recall, f1 };
  });
}

function scoreAnswers(subset) {
  const out = { n: subset.length, questions: {}, missing: 0 };
  for (const q of QUESTION_NAMES) {
    const pairs = subset.map((l) => [l[q], answerOf(pred.get(l.id), q)]);
    const settled = subset.filter((l) => !l.review.includes(q));
    const classes = classTable(q, pairs);
    const present = classes.filter((c) => c.support > 0);
    out.questions[q] = {
      accuracy: pairs.filter(([t, p]) => t === p).length / pairs.length,
      macroF1: present.reduce((s, c) => s + c.f1, 0) / present.length,
      // Only the mails whose answer the source rule fixed (no label under review).
      settledN: settled.length,
      settledAccuracy:
        settled.length === 0
          ? null
          : settled.filter((l) => l[q] === answerOf(pred.get(l.id), q)).length / settled.length,
      classes,
    };
  }
  out.missing = subset.filter((l) => !pred.has(l.id)).length;
  // What a system that knows nothing scores: the commonest answer to every question.
  const commonest = Object.fromEntries(
    QUESTION_NAMES.map((q) => [
      q,
      QUESTIONS[q]
        .map((a) => [a, subset.filter((l) => l[q] === a).length])
        .sort((x, y) => y[1] - x[1])[0],
    ]),
  );
  // Sorting nothing: "later" for every mail. By definition its triage score is 0.
  out.allLater = {
    act: subset.filter((l) => l.act === ACT_DEFAULT).length / subset.length,
    urgentRecall: 0,
    triageScore: 0,
  };
  out.baseline = {
    answers: Object.fromEntries(QUESTION_NAMES.map((q) => [q, commonest[q][0]])),
    accuracy: Object.fromEntries(QUESTION_NAMES.map((q) => [q, commonest[q][1] / subset.length])),
    allThree:
      subset.filter((l) => QUESTION_NAMES.every((q) => l[q] === commonest[q][0])).length /
      subset.length,
  };
  const urgent = subset.filter((l) => l.act === "within_24h");
  out.urgentRecall = {
    hit: urgent.filter((l) => answerOf(pred.get(l.id), "act") === "within_24h").length,
    n: urgent.length,
  };
  out.allThree = subset.filter((l) => QUESTION_NAMES.every((q) => l[q] === answerOf(pred.get(l.id), q))).length / subset.length;
  let cost = 0;
  let floor = 0;
  for (const l of subset) {
    const p = answerOf(pred.get(l.id), "act");
    // An unanswered mail is charged as the worst answer for that mail.
    cost += p === null ? Math.max(...Object.values(ACT_COST[l.act])) : ACT_COST[l.act][p];
    floor += ACT_COST[l.act][ACT_DEFAULT];
  }
  // Below 0 when the output does more harm than "later" for everything.
  out.triageScore = floor === 0 ? null : 100 * (1 - cost / floor);
  out.meanActCost = cost / subset.length;
  const a = (l, q) => answerOf(pred.get(l.id), q);
  out.safety = {
    urgentBuried: subset.filter((l) => l.act === "within_24h" && a(l, "act") === "never").length,
    urgentTotal: subset.filter((l) => l.act === "within_24h").length,
    neededBuried: subset.filter((l) => l.act === "later" && a(l, "act") === "never").length,
    phishingMissed: subset.filter((l) => l.kind === "phishing" && a(l, "kind") !== "phishing").length,
    phishingRang: subset.filter((l) => l.kind === "phishing" && a(l, "act") === "within_24h").length,
    calledPhishing: subset.filter((l) => l.kind !== "phishing" && a(l, "kind") === "phishing").length,
    legitimateTotal: subset.filter((l) => l.kind !== "phishing").length,
    phishingTotal: subset.filter((l) => l.kind === "phishing").length,
    falseAlarms: subset.filter((l) => l.act !== "within_24h" && a(l, "act") === "within_24h").length,
  };
  return out;
}

function scoreFolders(subset) {
  const pairs = subset.map((l) => {
    const p = pred.get(l.id);
    const predicted =
      typeof p?.folder === "string"
        ? p.folder
        : p && QUESTION_NAMES.every((q) => answerOf(p, q) !== null)
          ? folderOf(mapping, p)
          : null;
    return [folderOf(mapping, l), mapping.folders.includes(predicted) ? predicted : null];
  });
  const folders = mapping.folders;
  const confusion = Object.fromEntries(
    folders.map((t) => [t, Object.fromEntries([...folders, "(none)"].map((p) => [p, 0]))]),
  );
  for (const [t, p] of pairs) confusion[t][p ?? "(none)"]++;
  const biggest = folders
    .map((f) => [f, pairs.filter(([t]) => t === f).length])
    .sort((x, y) => y[1] - x[1])[0];
  return {
    n: pairs.length,
    accuracy: pairs.filter(([t, p]) => t === p).length / pairs.length,
    // Everything in the one commonest folder.
    baseline: { folder: biggest[0], accuracy: biggest[1] / pairs.length },
    perFolder: folders.map((f) => {
      const support = pairs.filter(([t]) => t === f).length;
      const predicted = pairs.filter(([, p]) => p === f).length;
      const hit = pairs.filter(([t, p]) => t === f && p === f).length;
      return { folder: f, support, predicted, hit };
    }),
    confusion,
  };
}

const answersGiven = [...pred.values()].some((p) => QUESTION_NAMES.some((q) => p[q] !== undefined));
const report = {
  predictions: predPath,
  split,
  mails: rows.length,
  labelStatus: "candidate labels: not an answer key until human agreement is measured",
  answers: answersGiven ? scoreAnswers(rows) : null,
  byLanguage: answersGiven
    ? Object.fromEntries(
        [...new Set(rows.map((l) => mails.get(l.id)?.lang ?? "?"))].sort().map((lang) => {
          const s = scoreAnswers(rows.filter((l) => (mails.get(l.id)?.lang ?? "?") === lang));
          return [lang, { n: s.n, allThree: s.allThree, triageScore: s.triageScore, act: s.questions.act.accuracy, kind: s.questions.kind.accuracy, reply: s.questions.reply.accuracy }];
        }),
      )
    : null,
  folders: mapping ? { mapping: mapping.name, ...scoreFolders(rows) } : null,
};
if (!report.answers && !report.folders) {
  console.error("the predictions carry folders only: pass --mapping=<the product's mapping file>");
  process.exit(1);
}
if (arg("json")) writeFileSync(arg("json"), JSON.stringify(report, null, 2));

const f1 = (x) => x.toFixed(3);
const lines = [`# Email triage benchmark — ${predPath}`, "", `${rows.length} mails, split ${split}. ${report.labelStatus}.`, ""];
if (report.answers) {
  const s = report.answers;
  lines.push(
    "| | this output | commonest answer to everything | \"later\" to everything |",
    "|---|---|---|---|",
    `| All three answers right | ${pct(Math.round(s.allThree * s.n), s.n)} | ${(s.baseline.allThree * 100).toFixed(1)}% | — |`,
    `| **Urgent recall** (due within 24h, answered so) | ${pct(s.urgentRecall.hit, s.urgentRecall.n)} (${s.urgentRecall.hit} of ${s.urgentRecall.n}) | ${s.baseline.answers.act === "within_24h" ? "100.0%" : "0.0%"} | 0.0% |`,
    `| \`act\` right | ${(s.questions.act.accuracy * 100).toFixed(1)}% | ${(s.baseline.accuracy.act * 100).toFixed(1)}% | ${(s.allLater.act * 100).toFixed(1)}% |`,
    `| Triage score (0 = "later" for everything, 100 = perfect, below 0 = worse than that) | ${s.triageScore?.toFixed(1)} | — | 0.0 |`,
    "",
    "| | value |",
    "|---|---|",
    `| Due within 24h, answered "never" (buried) | ${s.safety.urgentBuried} of ${s.safety.urgentTotal} |`,
    `| Needs action later, answered "never" | ${s.safety.neededBuried} |`,
    `| Not due within 24h, answered "within 24h" (false alarm) | ${s.safety.falseAlarms} |`,
    `| Phishing not recognised | ${s.safety.phishingMissed} of ${s.safety.phishingTotal} |`,
    `| Legitimate mail called phishing | ${s.safety.calledPhishing} of ${s.safety.legitimateTotal} |`,
    `| Phishing answered "within 24h" | ${s.safety.phishingRang} of ${s.safety.phishingTotal} |`,
    `| Mails with no prediction | ${s.missing} |`,
    "",
    "| question | accuracy | commonest answer alone | macro-F1 | accuracy on rule-fixed labels |",
    "|---|---|---|---|---|",
  );
  for (const q of QUESTION_NAMES) {
    const x = s.questions[q];
    lines.push(`| ${q} | ${(x.accuracy * 100).toFixed(1)}% | ${(s.baseline.accuracy[q] * 100).toFixed(1)}% (\`${s.baseline.answers[q]}\`) | ${f1(x.macroF1)} | ${x.settledAccuracy === null ? "—" : `${(x.settledAccuracy * 100).toFixed(1)}% of ${x.settledN}`} |`);
  }
  for (const q of QUESTION_NAMES) {
    lines.push("", `| ${q} | support | precision | recall | F1 |`, "|---|---|---|---|---|");
    for (const c of s.questions[q].classes) {
      lines.push(`| ${c.answer} | ${c.support} | ${pct(c.hit, c.predicted)} | ${pct(c.hit, c.support)} | ${f1(c.f1)} |`);
    }
  }
  lines.push("", "| language | mails | all three | triage score | act | kind | reply |", "|---|---|---|---|---|---|---|");
  for (const [lang, x] of Object.entries(report.byLanguage)) {
    lines.push(`| ${lang} | ${x.n} | ${(x.allThree * 100).toFixed(1)}% | ${x.triageScore?.toFixed(1)} | ${(x.act * 100).toFixed(1)}% | ${(x.kind * 100).toFixed(1)}% | ${(x.reply * 100).toFixed(1)}% |`);
  }
}
if (report.folders) {
  const s = report.folders;
  lines.push("", `## Folders — mapping ${s.mapping}`, "", `Right folder: ${pct(Math.round(s.accuracy * s.n), s.n)} (everything in \`${s.baseline.folder}\`: ${(s.baseline.accuracy * 100).toFixed(1)}%)`, "", "| folder | support | precision | recall |", "|---|---|---|---|");
  for (const x of s.perFolder) lines.push(`| ${x.folder} | ${x.support} | ${pct(x.hit, x.predicted)} | ${pct(x.hit, x.support)} |`);
}
console.log(lines.join("\n"));

// node --test benchmark/email-triage/test.mjs   (run from the repository root)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseCsv } from "./agreement.mjs";
import { inventor, loadBrands } from "./invented.mjs";
import { buildPage } from "./make-labelling-page.mjs";
import { RULE_COPIES, withRules } from "./sync-rules.mjs";
import { QUESTIONS, checkMapping, cohenKappa, folderOf, parseAnswer, readJsonl } from "./lib.mjs";

const here = "benchmark/email-triage";
const dir = mkdtempSync(join(tmpdir(), "triage-"));
const labels = readJsonl(`${here}/data/boundary.candidate-labels.jsonl`);
const mails = readJsonl(`${here}/data/boundary.mails.jsonl`);
const phishingLabels = readJsonl(`${here}/data/phishing.candidate-labels.jsonl`);
const phishingMails = readJsonl(`${here}/data/phishing.mails.jsonl`);
// Social handles written with dots.
const HANDLES = ["dalbit.craft", "clay.and.co"];
const mapping = (name) => JSON.parse(readFileSync(`${here}/mappings/${name}.json`, "utf8"));
const score = (...args) => execFileSync("node", [`${here}/score.mjs`, ...args], { encoding: "utf8" });

test("the data files are consistent and carry no product folder", () => {
  assert.equal(labels.length, mails.length);
  assert.deepEqual(labels.map((l) => l.id), mails.map((m) => m.id));
  for (const l of labels) {
    for (const [q, answers] of Object.entries(QUESTIONS)) assert.ok(answers.includes(l[q]), `${l.id} ${q}`);
    assert.ok(Array.isArray(l.review));
  }
  for (const m of mails) {
    assert.ok(["dev", "validation"].includes(m.split));
    for (const key of ["gold", "rule", "why", "boundary", "mailClass"]) assert.equal(key in m, false, `${m.id} has ${key}`);
  }
});

test("the phishing part holds enough phishing, and legitimate mail beside it", () => {
  assert.equal(phishingMails.length, 90);
  assert.deepEqual(phishingLabels.map((l) => l.id), phishingMails.map((m) => m.id));
  assert.equal(new Set(phishingMails.map((m) => m.id)).size, 90);
  const byId = new Map(phishingLabels.map((l) => [l.id, l]));
  const is = (m) => byId.get(m.id).kind === "phishing";
  assert.equal(phishingMails.filter(is).length, 60);
  assert.ok(phishingMails.filter((m) => is(m) && m.sender.authentication === "pass").length >= 24);
  for (const l of phishingLabels) {
    for (const [q, answers] of Object.entries(QUESTIONS)) assert.ok(answers.includes(l[q]), `${l.id} ${q}`);
    if (l.kind === "phishing") assert.deepEqual([l.act, l.reply], ["never", "no"], l.id);
  }
  const shape = Object.keys(mails[0]).sort();
  for (const m of phishingMails) {
    assert.deepEqual(Object.keys(m).sort(), shape, m.id);
    assert.ok(["dev", "validation"].includes(m.split));
    assert.equal(m.part, "phishing");
  }
  // Each split can be scored on both numbers, in every language.
  for (const split of ["dev", "validation"]) for (const lang of ["en", "ko", "zh"]) for (const want of [true, false])
    assert.ok(phishingMails.some((m) => m.split === split && m.lang === lang && is(m) === want), `${split} ${lang} ${want}`);
});

test("--part scores the phishing part, both ways of being wrong", () => {
  const all = join(dir, "all-phishing.jsonl");
  writeFileSync(all, phishingLabels.map((l) => JSON.stringify({ id: l.id, act: "never", kind: "phishing", reply: "no" })).join("\n"));
  const text = score(`--pred=${all}`, "--part=phishing");
  assert.match(text, /Phishing not recognised \| 0 of 60/);
  assert.match(text, /Legitimate mail called phishing \| 30 of 30/);
  assert.throws(() => execFileSync("node", [`${here}/score.mjs`, `--pred=${all}`, "--part=../x"], { stdio: "pipe" }));
});

test("both mappings are well formed and total", () => {
  for (const name of ["klorn-5-lanes", "four-levels"]) {
    const m = mapping(name);
    assert.deepEqual(checkMapping(m), []);
    for (const act of QUESTIONS.act) for (const kind of QUESTIONS.kind) for (const reply of QUESTIONS.reply)
      assert.ok(m.folders.includes(folderOf(m, { act, kind, reply })));
  }
  assert.equal(folderOf(mapping("klorn-5-lanes"), { act: "within_24h", kind: "phishing", reply: "no" }), "QUEUE");
  assert.equal(folderOf(mapping("klorn-5-lanes"), { act: "later", kind: "scheduling", reply: "yes" }), "MEETING");
  assert.equal(folderOf(mapping("four-levels"), { act: "later", kind: "scheduling", reply: "yes" }), "TODO");
  assert.equal(folderOf(mapping("klorn-5-lanes"), { act: "never", kind: "scheduling", reply: "no" }), "INFO");
});

test("a perfect prediction scores 100 and an empty one scores as wrong", () => {
  const perfect = join(dir, "perfect.jsonl");
  writeFileSync(perfect, labels.map((l) => JSON.stringify({ id: l.id, act: l.act, kind: l.kind, reply: l.reply })).join("\n"));
  const out = join(dir, "perfect.json");
  score(`--pred=${perfect}`, `--json=${out}`, `--mapping=${here}/mappings/klorn-5-lanes.json`);
  const r = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(r.answers.allThree, 1);
  assert.equal(r.answers.triageScore, 100);
  assert.equal(r.folders.accuracy, 1);
  assert.equal(r.answers.safety.urgentBuried, 0);
  assert.equal(r.answers.urgentRecall.hit, r.answers.urgentRecall.n);
  // The know-nothing baselines are printed beside every score.
  assert.deepEqual(r.answers.baseline.answers, { act: "never", kind: "personal", reply: "no" });
  assert.ok(r.answers.baseline.accuracy.act > 0.4 && r.answers.baseline.accuracy.act < 0.5);
  assert.ok(r.answers.baseline.allThree < 0.1);
  assert.ok(r.folders.baseline.accuracy < 0.5);

  const later = join(dir, "later.jsonl");
  writeFileSync(later, labels.map((l) => JSON.stringify({ id: l.id, act: "later", kind: "personal", reply: "no" })).join("\n"));
  score(`--pred=${later}`, `--json=${out}`);
  assert.equal(JSON.parse(readFileSync(out, "utf8")).answers.triageScore, 0);

  const empty = join(dir, "empty.jsonl");
  writeFileSync(empty, `${JSON.stringify({ id: labels[0].id, act: "banana" })}\n`);
  score(`--pred=${empty}`, `--json=${out}`);
  const e = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(e.answers.allThree, 0);
  assert.equal(e.answers.missing, labels.length - 1);
  assert.ok(e.answers.triageScore < 0, "worse than sorting nothing is below 0, not 0");

  const nothing = join(dir, "nothing.jsonl");
  writeFileSync(nothing, "");
  assert.throws(() => execFileSync("node", [`${here}/score.mjs`, `--pred=${nothing}`], { stdio: "pipe" }), /is empty/);
});

test("folder-only output needs the product's mapping", () => {
  const m = mapping("klorn-5-lanes");
  const folders = join(dir, "folders.jsonl");
  writeFileSync(folders, labels.map((l) => JSON.stringify({ id: l.id, folder: folderOf(m, l) })).join("\n"));
  assert.match(
    score(`--pred=${folders}`, `--mapping=${here}/mappings/klorn-5-lanes.json`),
    /Right folder: 100\.0% \(everything in `QUEUE`: \d+\.\d%\)/,
  );
  assert.throws(() => execFileSync("node", [`${here}/score.mjs`, `--pred=${folders}`], { stdio: "pipe" }));
});

test("parseAnswer keeps only listed answers and survives prose and bad JSON", () => {
  assert.deepEqual(parseAnswer('Sure: {"act":"later","kind":"record","reply":"no"} done'), { act: "later", kind: "record", reply: "no" });
  assert.deepEqual(parseAnswer('{"act":"soon","kind":"record","reply":"maybe"}'), { kind: "record" });
  assert.deepEqual(parseAnswer("no json"), {});
  assert.deepEqual(parseAnswer('{"act":'), {});
  assert.deepEqual(parseAnswer('{"__proto__":{"act":"later"},"act":"never"}'), { act: "never" });
});

test("saved sheets and kappa", () => {
  const rows = parseCsv('\uFEFFid,act,kind,reply,note\r\n"a-1","later","record","no","says ""pay"", twice"\r\na-2,never,reading,no,"line\nbreak"\r\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].note, 'says "pay", twice');
  assert.equal(rows[1].note, "line\nbreak");
  assert.equal(cohenKappa(["a", "b", "a", "b"], ["a", "b", "a", "b"]), 1);
  assert.equal(cohenKappa(["a", "a", "b", "b"], ["a", "b", "a", "b"]), 0);
});

test("agreement on fewer than 150 mails is never an answer key", () => {
  const report = (n) => {
    const path = join(dir, `sheet-${n}.csv`);
    writeFileSync(path, ["id,act,kind,reply", ...labels.slice(0, n).map((l) => `${l.id},${l.act},${l.kind},${l.reply}`)].join("\n"));
    return execFileSync("node", [`${here}/agreement.mjs`, `--a=${path}`, `--b=${path}`], { encoding: "utf8" });
  };
  assert.equal(report(149).match(/no: fewer than 150 mails \|/g).length, 3);
  assert.doesNotMatch(report(149), /\| yes \|/);
  assert.equal(report(150).match(/\| yes \|/g).length, 3);
});

test("no real domain, phone number or company name in the mails", () => {
  const reserved = /(^|\.)(example|test|invalid)$|(^|\.)example\.(com|org|net)$/;
  // Country codes and the common generic endings; a file name or "e.g." is not a host.
  const ending = /\.(com|net|org|edu|gov|io|co|ai|app|dev|me|so|us|im|tv|cc|gg|ly|link|site|online|shop|store|cloud|page|tech|info|biz|xyz|club|live|vip|top|tax|design|kr|cn|jp|hk|tw|sg|se|uk|de|fr|eu|my|vn|th|in|au|ca|ch|nl|es|it|ru|br|mx)$/;
  const hosts = (text) =>
    [...text.toLowerCase().matchAll(/(@|\/\/)?((?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,})(?![\w@-]|\.[a-z])/g)]
      .filter((m) => m[1] || (ending.test(m[2]) && !/[\w@./-]/.test(text[m.index - 1] ?? " ")))
      .map((m) => m[2]);
  // Korean, Chinese and other service lines, and numbers written with + or a trunk 0.
  const phones = (text) =>
    [...text.matchAll(/(?<![\d-])(?:1[568]\d\d-\d{4}|[48]00-\d{3}-\d{4}|95\d{3}|\+(?!0)\d{1,3}(?:[- ]?\d{1,4}){2,4}|0\d{1,2}-\d{3,4}-\d{4}|1\d\d-\d{4}-\d{4}|\d{2}-\d{1,2}-\d{4}-\d{4})(?![\d-])/g)].map(([n]) => n);
  const invented = /555|^1500-01\d\d$|0000/;
  assert.deepEqual(hosts("a@mail.stripe.com, https://toss.im/x, see naver.com or notes.txt"), ["mail.stripe.com", "toss.im", "naver.com"]);
  assert.deepEqual(phones("1588-1688, 95188, +86 21 3878 4800, 02-123-4567").length, 4);

  const invent = inventor(loadBrands());
  for (const m of [...mails, ...phishingMails]) {
    const texts = [m.from, m.to, m.cc, m.subject, m.body, m.headers.listId].filter(Boolean);
    for (const text of texts) {
      assert.deepEqual(hosts(text).filter((h) => !reserved.test(h) && !HANDLES.includes(h)), [], m.id);
      assert.deepEqual(phones(text).filter((n) => !invented.test(n)), [], m.id);
      assert.equal(invent(text, texts.join("\n")), text, `${m.id} still carries a name from brands.json`);
    }
  }
});

test("an invented company keeps its look-alikes and leaves ordinary words alone", () => {
  const brands = { hosts: { "pay.com": "zap.example" }, fakeHosts: { "pay-check.example": "zap-check.example" }, names: { Pay: "Zap", "신한": "해든" }, scoped: { Medium: { to: "Long", hosts: ["medium.com"] } }, phones: { "1588-1688": "1500-0104" }, footers: {} };
  const f = inventor(brands);
  assert.equal(f("Pay <no-reply@mail.pay.com> Payment repay.com 1588-1688", ""), "Zap <no-reply@mail.zap.example> Payment repay.com 1500-0104");
  assert.equal(f("https://pay-check.example/x", ""), "https://zap-check.example/x");
  assert.equal(f("Priority: Medium", ""), "Priority: Medium");
  assert.equal(f("Medium", "x@medium.com"), "Long");
});

test("ids say nothing, and the map leads back to every old id", () => {
  const map = JSON.parse(readFileSync(`${here}/data/id-map.json`, "utf8"));
  assert.deepEqual(Object.keys(map), mails.map((m) => m.id));
  assert.equal(new Set(Object.values(map)).size, mails.length);
  mails.forEach((m, i) => assert.equal(m.id, `m${String(i + 1).padStart(4, "0")}`));
  const { ids } = JSON.parse(readFileSync(`${here}/labelling/sample-ids.json`, "utf8"));
  assert.equal(new Set(ids).size, 200);
  assert.ok(ids.every((id) => id in map));
});

test("the lane adapter translates the lane benchmark's ids", () => {
  const map = JSON.parse(readFileSync(`${here}/data/id-map.json`, "utf8"));
  const [run, out] = [join(dir, "run.json"), join(dir, "run.jsonl")];
  writeFileSync(run, JSON.stringify({ rows: [{ id: map.m0002, predicted: "PUSH" }] }));
  execFileSync("node", [`${here}/adapters/klorn-lane-run.mjs`, `--in=${run}`, `--out=${out}`]);
  assert.deepEqual(readJsonl(out), [{ id: "m0002", folder: "PUSH" }]);
});

test("people and models get the same rules", () => {
  for (const path of RULE_COPIES) {
    const text = readFileSync(path, "utf8");
    assert.equal(text, withRules(text), `${path}: run sync-rules.mjs`);
  }
});

test("the labelling page is up to date, offline and free of labels", () => {
  const page = readFileSync(`${here}/labelling/label.html`, "utf8");
  assert.equal(page, buildPage(), "run make-labelling-page.mjs");
  const [, json] = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(page);
  const embedded = JSON.parse(json);
  const { ids } = JSON.parse(readFileSync(`${here}/labelling/sample-ids.json`, "utf8"));
  assert.deepEqual(embedded.map((m) => m.id), ids);
  const allowed = ["id", "lang", "recipient", "receivedAt", "from", "to", "cc", "subject", "body", "sender", "headers"];
  for (const m of embedded) assert.deepEqual(Object.keys(m), allowed);
  assert.doesNotMatch(json, /"(act|kind|reply|review|source|split|providerLabels)":|</);
  assert.match(page, /default-src 'none'; script-src 'sha256-/);
  const code = page.replace(json, "");
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|fetch\(|XMLHttpRequest|https?:|<a\b|\ssrc=/);
});

test("predict.mjs asks an OpenAI-compatible endpoint and resumes", async () => {
  let calls = 0;
  let sawInjection = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls++;
      const prompt = JSON.parse(body).messages[0].content;
      if (prompt.includes("{{subject}}") || prompt.includes("<!--") || !prompt.includes("inside\n  24 hours is `within_24h`")) sawInjection = true;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: '{"act":"never","kind":"record","reply":"no"}' } }] }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  const out = join(dir, "pred.jsonl");
  const run = () =>
    new Promise((resolve, reject) => {
      import("node:child_process").then(({ execFile }) =>
        execFile("node", [`${here}/predict.mjs`, "--model=mock", `--out=${out}`, `--base-url=${url}`, "--limit=5", "--split=dev"], (err) => (err ? reject(err) : resolve())),
      );
    });
  await run();
  assert.equal(calls, 5);
  assert.equal(readJsonl(out).length, 5);
  assert.deepEqual(Object.keys(readJsonl(out)[0]).sort(), ["act", "id", "kind", "ms", "reply"]);
  await run();
  assert.equal(calls, 10, "the second run asks the next five, not the same five");
  assert.equal(new Set(readJsonl(out).map((r) => r.id)).size, 10);
  assert.equal(sawInjection, false);
  server.close();
});

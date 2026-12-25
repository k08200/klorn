// node --test benchmark/email-triage/test.mjs   (run from the repository root)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseCsv } from "./agreement.mjs";
import { buildPage } from "./make-labelling-page.mjs";
import { QUESTIONS, checkMapping, cohenKappa, folderOf, parseAnswer, readJsonl } from "./lib.mjs";

const here = "benchmark/email-triage";
const dir = mkdtempSync(join(tmpdir(), "triage-"));
const labels = readJsonl(`${here}/data/boundary.candidate-labels.jsonl`);
const mails = readJsonl(`${here}/data/boundary.mails.jsonl`);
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
  assert.equal(e.answers.triageScore, 0);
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

test("CSV sheets and kappa", () => {
  const rows = parseCsv('\uFEFFid,act,kind,reply,note\r\n"a-1","later","record","no","says ""pay"", twice"\r\na-2,never,reading,no,"line\nbreak"\r\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].note, 'says "pay", twice');
  assert.equal(rows[1].note, "line\nbreak");
  assert.equal(cohenKappa(["a", "b", "a", "b"], ["a", "b", "a", "b"]), 1);
  assert.equal(cohenKappa(["a", "a", "b", "b"], ["a", "b", "a", "b"]), 0);
  const sheet = parseCsv(readFileSync(`${here}/labelling/sheet-A.csv`, "utf8").replace(/^\uFEFF/, ""));
  assert.equal(sheet.length, 200);
  assert.equal(new Set(sheet.map((r) => r.id)).size, 200);
  assert.ok(sheet.every((r) => r.act === "" && r.kind === "" && r.reply === ""));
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
      if (prompt.includes("{{subject}}")) sawInjection = true;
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

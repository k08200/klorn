import assert from "node:assert/strict";
import test from "node:test";
import { choose, listFor, pieces, poolOf } from "./choose.mjs";
import { render } from "./reply-plan.mjs";

const desk = "Help <help@shop.example>";
const M = (id, at, dir, text) => ({ id, at, dir, from: dir === "out" ? "me@home.example" : desk, text });
const mail = { from: desk, subject: "Your case", senderCheck: "pass", automaticHeaders: false, body: "Hello Ada,\nThe bow is insured. We were delighted by your photo!\nBea" };
const ctx = (mails, x = {}) => ({ mail, mails, now: "2027-03-20T10:00:00Z", lang: "en", owner: "Ada Quill", ...x });
const no = (pool, text) => pool.find((x) => x.text.includes(text)).n;
const pick = (pool, ...texts) => ({ points: [{ what: "", numbers: texts.map((t) => no(pool, t)) }] });

test("a mail is cut into lines and sentences, without the numbers of a list", () => {
  assert.deepEqual(pieces("Two things:\n1. Can it be washed? I hope so.\n- 물로 씻어도 되나요? 궁금합니다.\n可以洗吗？谢谢。"), ["Two things:", "Can it be washed?", "I hope so.", "물로 씻어도 되나요?", "궁금합니다.", "可以洗吗？", "谢谢。"]);
});

test("ask again: chatter stays out, the open question always stays", () => {
  const mails = [M("m1", "2027-03-01", "out", "The cat says hello.\nIn July I take the violin to Graz.\nIs it covered there?\nI have to know by 1 June.")];
  const plan = { kind: "ask_again", to: "Bea", number: null, open: [{ mail: "m1", words: "Is it covered there?", answer: null }] };
  const pool = poolOf(plan, ctx(mails));
  assert.deepEqual(listFor(plan, pool).must, [no(pool, "covered")]);
  assert.equal(choose(plan, pick(pool, "Graz", "1 June"), ctx(mails)), true);
  const text = render(plan, ctx(mails));
  assert.match(text, /“In July I take the violin to Graz\. Is it covered there\? I have to know by 1 June\.”/);
  assert.doesNotMatch(text, /cat/);
});

test("a number that is not on the list is nothing, and then the rules quote as before", () => {
  const mails = [M("m1", "2027-03-01", "out", "Is the violin covered in Graz?")];
  const plan = { kind: "ask_again", open: [{ mail: "m1", words: "Is the violin covered in Graz?", answer: null }] };
  assert.equal(choose(plan, { points: [{ what: "", numbers: [99] }] }, ctx(mails)), false);
  assert.equal(choose(plan, null, ctx(mails)), false);
  assert.equal(plan.chosen, undefined);
  assert.match(render(plan, ctx(mails)), /covered in Graz/);
});

test("a story needs its beginning and the last word of the company", () => {
  const mails = [M("m1", "2027-03-01", "out", "Channels 4 to 6 go dark."), M("m2", "2027-03-03", "in", "The fan is broken."), M("m3", "2027-03-05", "out", "It says a moth lives in it."), M("m4", "2027-03-07", "in", "We collect it free of charge on 12 March.")];
  const plan = () => ({ kind: "handover", old_number: "LB-1", new_number: "LB-2", steps: mails.map((m) => ({ mail: m.id, words: m.text })) });
  const pool = poolOf(plan(), ctx(mails));
  assert.equal(choose(plan(), pick(pool, "fan", "collect"), ctx(mails)), false);
  const p = plan();
  assert.equal(choose(p, pick(pool, "Channels", "fan", "collect"), ctx(mails)), true);
  const text = render(p, ctx(mails));
  assert.match(text, /Channels 4 to 6[\s\S]*fan is broken[\s\S]*free of charge on 12 March/);
  assert.doesNotMatch(text, /moth/);
});

test("thanks: no question, no order and no old promise is quoted as settled", () => {
  const mails = [M("m1", "2027-03-01", "out", "The fee was taken twice."), M("m2", "2027-03-03", "in", "We will pay it back. Please switch it off and on. The fee was paid back.")];
  const plan = { kind: "thanks", solved: ["The bow is insured."] };
  const pool = poolOf(plan, ctx(mails));
  const at = (x) => pick(pool, x).points[0];
  // A matter whose line is an old promise, an order or praise has none: the rules quote then.
  for (const x of ["We will", "Please switch", "delighted"]) assert.equal(choose({ ...plan }, { points: [at("bow is insured"), at(x)] }, ctx(mails)), false, x);
  assert.equal(choose(plan, { points: [at("was paid back"), at("bow is insured")] }, ctx(mails)), true);
  assert.deepEqual(plan.chosen.map((x) => x.text), ["The fee was paid back.", "The bow is insured."]);
  assert.match(render(plan, ctx(mails)), /- “The fee was paid back\.”\n- “The bow is insured\.”/);
});

test("thanks: one sentence that names every matter is enough, and the frame of a mail is never offered", () => {
  const body = "Case 55-0831 · Help desk\nWith that, all three of your points are finished: the tax is corrected, row F has ten seats, and the payout is with you.\nThe tax sheet is attached.\nUnsubscribe: https://x.example/u";
  const c = { ...ctx([M("m1", "2027-03-01", "out", "Three things are wrong.")]), mail: { ...mail, body } };
  const plan = { kind: "thanks", solved: [] };
  const pool = poolOf(plan, c);
  assert.ok(!pool.some((x) => /0831|https/.test(x.text)));
  assert.equal(choose(plan, { points: [pick(pool, "With that").points[0], pick(pool, "sheet").points[0]] }, c), true);
  assert.equal(plan.chosen.length, 1);
  assert.match(plan.chosen[0].text, /^With that, all three/);
});

test("a broken answer is not used in part, and a sentence that leans takes the one before it along", () => {
  const mails = [M("m1", "2027-03-01", "out", "The fee was wrong.\nFour singers live in Norway. May they print it there?")];
  const plan = { kind: "ask_again", open: [{ mail: "m1", words: "The fee was wrong.", answer: null }, { mail: "m1", words: "May they print it there?", answer: null }] };
  const pool = poolOf(plan, ctx(mails));
  // What is no question is never forced in, even when a reading took it for one.
  assert.deepEqual(listFor(plan, pool).must, [no(pool, "May they")]);
  assert.equal(choose(plan, { points: [pick(pool, "May they").points[0], "what"] }, ctx(mails)), false);
  assert.equal(choose(plan, pick(pool, "May they"), ctx(mails)), true);
  assert.equal(plan.chosen[0].text, "Four singers live in Norway. May they print it there?");
});

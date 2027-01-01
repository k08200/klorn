import assert from "node:assert/strict";
import test from "node:test";
import { letter } from "./letter.mjs";

const M = (id, at, dir, text) => ({ id, at, dir, from: dir === "out" ? "me@home.example" : "Help <help@desk.example>", text });
const mails = [
  M("t1", "2027-03-01", "in", "Hello. Your plan is cancelled and ends on 31 March. Kind regards"),
  M("t2", "2027-03-04", "out", "Thank you. Can my old files be downloaded after that day?"),
  M("t3", "2027-03-08", "in", "We will send you the files by 12 March. Bea"),
  M("t4", "2027-03-15", "out", "Nothing has come. Can my old files still be downloaded after that day?"),
];
const mail = { from: "Help <help@desk.example>", subject: "Case 4417", senderCheck: "pass", automaticHeaders: false, body: "Your plan renews on 1 April for $125. Bea" };
const at = (reading, x = {}) => letter(reading, { mail, mails, now: "2027-03-20T10:00:00Z", lang: "en", owner: "Ada Quill", ...x });
const q = (mail, words) => ({ mail, words });
const goesOn = { kind: "goes_on", then: q("t1", "Your plan is cancelled and ends on 31 March."), now: q("new", "Your plan renews on 1 April for $125."), by: null };
const late = { kind: "promise", then: q("t3", "We will send you the files by 12 March."), now: null, by: "2027-03-12" };
const files = [q("t2", "Can my old files be downloaded after that day?"), q("t4", "Can my old files still be downloaded after that day?")];

test("it sets both sides out with their days, asks what is open once, and numbers the wishes", () => {
  const { why, text } = at({ to: "Bea", number: "4417", points: [goesOn, late], questions: files });
  assert.deepEqual(why, []);
  assert.match(text, /^Hello Bea,\n\nI'm writing about 4417\./);
  assert.match(text, /on 1 March, from you: “Your plan is cancelled and ends on 31 March\.”[\s\S]*on 8 March, from you: “We will send you the files by 12 March\.”[\s\S]*in your latest mail, from you: “Your plan renews on 1 April for \$125\.”/);
  assert.equal(text.match(/old files/g).length, 1);
  assert.match(text, /\n1\. check that what was said on 1 March[\s\S]*\n2\. tell me what became of what you promised on 8 March[\s\S]*\n3\. answer the question above;\n4\. confirm the result/);
});

test("what cannot be shown makes no letter: invented words, one mail for both sides, a day not over", () => {
  const none = (points, questions = []) => at({ points, questions }).text;
  assert.equal(none([{ ...goesOn, then: q("t1", "Your plan is free for life.") }]), null);
  assert.equal(none([{ ...goesOn, now: q("t1", "ends on 31 March") }]), null);
  assert.equal(none([{ ...late, by: "2027-03-25" }]), null);
  assert.equal(none([{ ...goesOn, kind: "differs", then: q("t4", "Nothing has come.") }]), null);
  // One bad point spoils the good one beside it: the owner writes then.
  assert.equal(none([goesOn, { ...late, then: q("t9", "We will send it.") }]), null);
  assert.equal(none([], []), null);
});

test("open questions alone are enough, in three languages, and it threatens with nothing", () => {
  for (const [lang, re] of [["ko", /아직 답을 받지 못한 질문:[\s\S]*3월 15일, 제가 보낸 메일/], ["en", /had no answer to:[\s\S]*on 15 March, from me/], ["zh", /还没有得到答复的问题：[\s\S]*3月15日，我写的/]]) {
    const { text } = at({ points: [], questions: files }, { lang });
    assert.match(text, re);
    assert.doesNotMatch(text, /lawyer|legal|review|complain|법적|소송|신고|投诉|律师/i);
  }
});

test("a name or a number that no mail holds is left out", () => {
  const { text } = at({ to: "Mallory", number: "9999", points: [goesOn], questions: [] });
  assert.match(text, /^Hello,\n\nWhat I have been told/);
});

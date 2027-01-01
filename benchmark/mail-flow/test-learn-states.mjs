import assert from "node:assert/strict";
import test from "node:test";
import { ASKS_A_DAY, LEARNED, QUESTION, signsOf, stateFor, toAsk } from "./learn-states.mjs";

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 5, 1);
const plain = { asks: false, money: false, day: false, file: false, knows: false };
const mail = (x = {}) => ({ address: "news@shop.example", situation: 31, state: "see", signs: plain, verified: true, ...x });
const said = (state, days, x = {}) => ({ at: NOW - days * DAY, address: "news@shop.example", situation: 31, signs: plain, state, ...x });

test("nothing learned yet: the standard; in doubt it is theirs, and they are asked", () => {
  assert.deepEqual(stateFor(mail(), [], NOW), { state: "see", by: "standard", ask: false, because: null });
  assert.deepEqual(stateFor(mail({ unsure: true }), [], NOW), { state: "mine", by: "standard", ask: true, because: null });
});

test("one answer is enough for the same sender, and nobody is asked that again", () => {
  const r = stateFor(mail({ unsure: true }), [said("see", 1)], NOW);
  assert.deepEqual([r.state, r.by, r.ask], ["see", "person", false]);
  // Two at a house speak for its other addresses, three houses for everybody.
  const other = mail({ address: "team@shop.example", state: "mine" });
  assert.equal(stateFor(other, [said("see", 1)], NOW).by, "standard");
  assert.equal(stateFor(other, [said("see", 2), said("see", 1, { address: "b@shop.example" })], NOW).state, "see");
  const far = mail({ address: "a@far.example", state: "mine" });
  const three = ["x@one.example", "x@two.example", "x@three.example"].map((address, i) => said("see", i + 1, { address }));
  assert.equal(stateFor(far, three.slice(1), NOW).by, "standard");
  assert.equal(stateFor(far, three, NOW).state, "see");
});

test("wrong once: it finds the difference and has both right from then on", () => {
  const lessons = [said("see", 9), said("see", 8), said("see", 7), said("mine", 1, { signs: { ...plain, asks: true } })];
  const asking = stateFor(mail({ signs: { ...plain, asks: true } }), lessons, NOW);
  assert.deepEqual([asking.state, asking.ask, asking.because], ["mine", false, "address, asks"]);
  // What was right before stays right: it does not stop.
  assert.equal(stateFor(mail(), lessons, NOW).state, "see");
});

test("wrong and no difference to be seen: the last word holds, and it asks once more", () => {
  const r = stateFor(mail(), [said("see", 9), said("mine", 1)], NOW);
  assert.deepEqual([r.state, r.ask], ["mine", true]);
});

test("an exception at one house leaves the others alone", () => {
  const houses = ["a@one.example", "a@two.example", "a@three.example", "a@four.example"];
  const lessons = houses.map((address, i) => said("see", 10 + i, { address }));
  const more = [...lessons, said("mine", 1, { address: houses[0], signs: { ...plain, money: true } })];
  const at = (address, signs = plain) => stateFor(mail({ address, state: "mine", signs }), more, NOW).state;
  assert.equal(at(houses[1]), "see");
  assert.equal(at(houses[0], { ...plain, money: true }), "mine");
});

test("what nothing moves: a sender not verified, safety and money, and who wrote last", () => {
  const lessons = [said("done", 3), said("done", 2)];
  assert.equal(stateFor(mail({ verified: false, state: "mine" }), lessons, NOW).by, "standard");
  assert.equal(stateFor(mail({ state: "waiting" }), lessons, NOW).state, "waiting");
  const risky = [said("see", 2, { situation: 45 })];
  const r = stateFor(mail({ situation: 45, state: "mine" }), risky, NOW);
  assert.deepEqual([r.state, r.by], ["mine", "limit"]);
});

test("an old habit fades, and is asked about anew", () => {
  assert.equal(stateFor(mail({ unsure: true }), [said("see", 800)], NOW).ask, true);
});

test("a few questions a day, one of each kind, the most useful first", () => {
  const m = (address, situation) => ({ address, situation });
  const list = [m("a@one.example", 7), m("a@two.example", 9), m("b@two.example", 9), m("a@three.example", 9), m("a@four.example", 5)];
  const first = toAsk(list, 0);
  assert.equal(first.length, ASKS_A_DAY);
  assert.deepEqual(first.map((x) => x.situation), [9, 9, 7]);
  assert.equal(toAsk(list, ASKS_A_DAY).length, 0);
});

test("the signs are seen in three languages, and the words are there in three", () => {
  for (const [subject, sign] of [["내일까지 회신 부탁드립니다", "asks"], ["내일까지 회신 부탁드립니다", "day"], ["청구 금액 32,000원", "money"], ["Please sign by Friday", "day"], ["Invoice $40", "money"], ["请确认", "asks"], ["金额 200元", "money"]])
    assert.equal(signsOf({ subject })[sign], true, `${subject}: ${sign}`);
  assert.deepEqual(signsOf({ subject: "이번 주 소식" }), plain);
  for (const lang of ["ko", "en", "zh"]) {
    assert.deepEqual(QUESTION[lang]("Shop").answers.map((a) => a[1]), ["mine", "see", "done"]);
    assert.match(LEARNED[lang]("Shop", "see"), /Shop/);
  }
});

test("a year of made-up people: what was put right is not wrong again", async () => {
  const { mean, people } = await import("./simulate-states.mjs");
  for (const p of people) {
    const [own, fixed] = [mean(p, "learns", 5), mean(p, "fixed", 5)];
    const again = own.reduce((n, x) => n + x.again, 0);
    const wrong = (r) => r.at(-1).wrong / r.at(-1).mails;
    assert.ok(again <= 4, `${p.name}: ${again} times the same mistake`);
    assert.ok(wrong(own) <= 0.02 && wrong(own) <= wrong(fixed), `${p.name}: ${wrong(own)}`);
  }
});

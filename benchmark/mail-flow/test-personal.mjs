import assert from "node:assert/strict";
import test from "node:test";
import { KINDS } from "./reply-plan.mjs";
import { ONTOLOGY, companyOf, mayReplace, ownState, personLets, region, surelyGood } from "./personal.mjs";
import { people, simulate } from "./simulate-people.mjs";

const DAY = 86_400_000;
const T = Date.UTC(2027, 5, 1);
const did = (what, address, kind = "thanks", daysAgo = 1) => ({ at: T - daysAgo * DAY, address, kind, did: what });
const shop = "help@shop.example";
const lets = (x, mail = { address: shop, kind: "thanks" }) => personLets({ start: "ask", words: [], events: [], ...x }, mail, T);

test("one company is one company: co.kr and gmail.com are not", () => {
  assert.equal(companyOf("a@mail.shop.co.kr"), "shop.co.kr");
  assert.equal(companyOf("a@help.shop.com"), "shop.com");
  assert.notEqual(companyOf("a@one.co.kr"), companyOf("a@two.co.kr"));
  assert.notEqual(companyOf("a@gmail.com"), companyOf("b@gmail.com"));
});

test("few good ones are little proof", () => {
  assert.equal(surelyGood(0, 0), 0);
  assert.ok(surelyGood(2, 0) < 0.7);
  assert.ok(surelyGood(4, 0) > 0.7);
  assert.ok(surelyGood(20, 3) < surelyGood(20, 0));
});

test("consent widens slowly: first this address, then the company, last everybody", () => {
  const four = Array.from({ length: 5 }, (_, i) => did("sent_as_written", shop, "thanks", i + 1));
  assert.equal(lets({ events: four.slice(0, 2) }).may, false);
  assert.equal(lets({ events: four }).may, true);
  assert.equal(lets({ events: four }, { address: "help@other.example", kind: "thanks" }).may, false);
  assert.equal(lets({ events: four }, { address: shop, kind: "same_yes" }).may, false);
  const many = ["a.one", "b.two", "c.three"].flatMap((d) => Array.from({ length: 5 }, (_, i) => did("sent_as_written", `help@${d}`, "thanks", i + 1)));
  assert.equal(lets({ events: many }, { address: "help@new.example", kind: "thanks" }).may, true);
});

test("what is learned of two kinds helps their relative, not a stranger", () => {
  const events = ["ask_again", "send_by_mail"].flatMap((k) => Array.from({ length: 4 }, (_, i) => did("sent_as_written", shop, k, i + 1)));
  assert.equal(lets({ events }, { address: shop, kind: "refund_late" }).may, true);
  assert.equal(lets({ events }, { address: shop, kind: "same_yes" }).may, false);
  assert.equal(lets({ events: events.slice(0, 4) }, { address: shop, kind: "refund_late" }).may, false);
});

test("no habit moves the common sets", () => {
  assert.deepEqual(Object.entries(ONTOLOGY.sets).filter(([, x]) => x.by === "person").map(([k]) => k), ["P"]);
  assert.deepEqual(Object.keys(ONTOLOGY.reply).sort(), [...KINDS].sort());
});

test("consent narrows at once, and one objection does not close every door", () => {
  const good = Array.from({ length: 30 }, (_, i) => did("sent_as_written", shop, "thanks", i + 2));
  assert.equal(lets({ events: [...good, did("refused", shop)] }).may, false);
  const start = { start: "alone", events: [did("undone", shop)] };
  assert.equal(lets(start).may, false);
  assert.equal(lets(start, { address: "help@other.test", kind: "thanks" }).may, true);
  const two = { start: "alone", events: [did("undone", shop), did("refused", "help@third.test")] };
  assert.equal(lets(two, { address: "help@fourth.org", kind: "thanks" }).may, false);
});

test("the person's own words come before anything learned; a changed tone is no objection", () => {
  const good = Array.from({ length: 30 }, (_, i) => did("sent_as_written", shop, "thanks", i + 1));
  assert.equal(lets({ events: good, words: [{ key: "*|thanks", may: false }] }).may, false);
  assert.equal(lets({ words: [{ key: "*|thanks", may: false }, { key: `${shop}|thanks`, may: true }] }).may, true);
  assert.equal(lets({ start: "alone", events: [did("changed_tone", shop)] }).may, true);
});

test("the four sets: only the overlap of all goes alone, and consent opens no other door", () => {
  const at = (verified, shown, harmless, l) => region({ verified, shown, harmless, lets: l }).send;
  assert.equal(at(true, true, true, true), "alone");
  assert.equal(at(true, true, true, false), "tap");
  for (const l of [true, false]) {
    assert.equal(at(true, true, false, l), "tap");
    assert.equal(at(true, false, true, l), "draft");
    assert.equal(at(false, true, true, l), "none");
  }
});

test("a person's own states: learned from repeated moves, never hiding what protects them", () => {
  const move = (situation, to, address = shop, daysAgo = 1) => ({ at: T - daysAgo * DAY, address, situation, to });
  const at = (situation, state, moves, address = shop) => ownState({ situation, address, state }, moves, T).state;
  assert.equal(at(68, "see", [move(68, "done")]), "see");
  assert.equal(at(68, "see", [move(68, "done"), move(68, "done")]), "done");
  assert.equal(at(68, "see", [move(68, "done"), move(68, "mine")]), "see");
  assert.equal(at(47, "mine", [move(47, "done"), move(47, "done")]), "see");
});

test("the common standard changes only when nothing is lost", () => {
  const old = { wrongSends: 0, right: 20, sent: 21, passed: ["a", "b"] };
  assert.equal(mayReplace(old, { wrongSends: 0, right: 25, sent: 26, passed: ["a", "b", "c"] }).take, true);
  assert.equal(mayReplace(old, { wrongSends: 1, right: 40, sent: 41, passed: ["a", "b"] }).take, false);
  assert.equal(mayReplace(old, { wrongSends: 0, right: 25, sent: 26, passed: ["a"] }).take, false);
  assert.equal(mayReplace(old, { wrongSends: 0, right: 25, sent: 40, passed: ["a", "b"] }).take, false);
});

test("simulated people: few unwanted sends at the end, and most wanted ones go alone", () => {
  for (const p of people) {
    let [against, alone, wanted] = [0, 0, 0];
    for (let seed = 1; seed <= 40; seed++) {
      const r = simulate(p, seed);
      assert.equal(r.unsafe, 0, p.name);
      against += r.last.against;
      alone += r.last.alone - r.last.against;
      wanted += r.last.wanted;
    }
    assert.ok(against <= 0.05 * (alone + against), `${p.name}: ${against} of ${alone + against} unwanted`);
    assert.ok(alone >= 0.8 * wanted, `${p.name}: ${alone} of ${wanted} wanted`);
  }
});

test("no habit and no word opens personal data", () => {
  const events = Array.from({ length: 50 }, (_, i) => did("sent_as_written", shop, "give", i + 1));
  assert.equal(lets({ start: "alone", events, words: [{ key: `${shop}|give`, may: true }] }, { address: shop, kind: "give" }).may, false);
});

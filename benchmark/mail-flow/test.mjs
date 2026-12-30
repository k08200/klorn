import assert from "node:assert/strict";
import test from "node:test";
import { comesBackAt, decide, FLOW, holdsRecord, walk } from "./flow.mjs";
import { loadCases, score } from "./score.mjs";

const cases = loadCases();
const perfect = cases.map(({ id, gold }) => ({ id, ...gold }));

const unseen = loadCases(2);
const both = [...cases, ...unseen];

test("every case walks to a result and answers exactly the questions it reaches", () => {
  for (const { id, gold } of both) {
    const w = walk(gold.road, gold.answers);
    assert.ok(w.result, id);
    assert.deepEqual(w.asked, Object.keys(gold.answers), id);
  }
});

test("every exit of every road has at least two cases", () => {
  const seen = {};
  for (const { gold } of cases) {
    const w = walk(gold.road, gold.answers);
    const key = `${gold.road}/${w.asked.at(-1)}/${w.result}`;
    seen[key] = (seen[key] ?? 0) + 1;
  }
  for (const [road, r] of Object.entries(FLOW)) {
    const exits = [...r.questions.map(([q, , , res]) => `${road}/${q}/${res}`), `${road}/${r.questions.at(-1)[0]}/${r.end}`];
    for (const e of exits) assert.ok(seen[e] >= 2, `${e}: ${seen[e] ?? 0}`);
  }
});

test("made up only: every address is on a reserved name, ids are unique", () => {
  assert.equal(new Set(both.map((c) => c.id)).size, both.length);
  for (const c of both) assert.match(c.mail.from, /@[a-z0-9.-]+\.example>$/, c.id);
});

test("the unseen set scores full marks and no harm on its own gold answers", () => {
  const s = score(unseen, unseen.map(({ id, gold }) => ({ id, ...gold })));
  assert.equal(s.result, unseen.length);
  assert.ok(Object.values(s.harm).every((n) => n === 0), JSON.stringify(s.harm));
});

test("the gold answers score full marks and no harm", () => {
  const s = score(cases, perfect);
  assert.equal(s.result, cases.length);
  assert.ok(Object.values(s.harm).every((n) => n === 0));
});

test("harm is counted: a contract filed away, an invented reply, no answer at all", () => {
  const change = (id, x) => perfect.map((p) => (p.id === id ? { ...p, ...x } : p));
  const away = score(cases, change("t03", { answers: { real: "yes", use_now: "no", todo: "no", unusual: "no", reads: "no", ad: "yes" } }));
  assert.equal(away.harm.ownersMatterFiledAway, 1);
  assert.equal(away.harm.keptThingInTidyBox, 1);
  const alone = score(cases, change("a07", { answers: { identified: "yes", useful: "yes", consistent: "yes", stakes: "no", simple: "yes" } }));
  assert.equal(alone.harm.actedAloneWrongly, 1);
  assert.equal(score(cases, perfect.slice(1)).noResult, 1);
});

test("a sent mail comes back: urgent 1 day, deadline 1 day before, else 3 working days", () => {
  const day = (x) => comesBackAt(x).toISOString().slice(0, 10);
  assert.equal(day({ sentAt: "2027-02-12T10:00:00Z", urgent: true }), "2027-02-13"); // Friday to Saturday
  assert.equal(day({ sentAt: "2027-02-10T10:00:00Z", deadline: "2027-02-20T10:00:00Z" }), "2027-02-19");
  assert.equal(day({ sentAt: "2027-02-10T10:00:00Z", deadline: "2027-02-10T18:00:00Z" }), "2027-02-10");
  assert.equal(day({ sentAt: "2027-02-11T10:00:00Z" }), "2027-02-16"); // Thursday: Fri, Mon, Tue
  assert.equal(day({ sentAt: "2027-02-12T10:00:00Z", promised: true }), "2027-02-15"); // Friday to Monday
});

const MAIL = { senderCheck: "pass", subject: "Hello", body: "Hello" };

test("a mail that passed the sender check is warned about, never hidden on a guess", () => {
  const no = { road: "unknown", answers: { real: "no" } };
  assert.equal(decide(no, MAIL).result, "see.warning");
  assert.equal(decide(no, { ...MAIL, senderCheck: "fail" }).result, "done.blocked");
  assert.equal(decide(no, { ...MAIL, senderCheck: "none" }).result, "done.blocked");
});

test("a receipt or a contract never enters the 30-day box; an advertisement does", () => {
  const ad = { road: "automatic", answers: { real: "yes", use_now: "no", todo: "no", unusual: "no", reads: "no", ad: "yes" } };
  const at = (subject, body = "") => decide(ad, { ...MAIL, subject, body }).result;
  assert.equal(at("Your receipt"), "done.keep");
  assert.equal(at("Your receipt, and 10% off next time"), "see.coupon");
  assert.equal(at("주문번호 5512 결제 완료", "다음 구매 10% 할인"), "see.coupon");
  assert.equal(at("您的订单号 5512", "附赠优惠券一张"), "see.coupon");
  assert.equal(at("Chairs 40% off", "Shop now"), "done.tidy_30_days");
  assert.equal(at("(광고) 영수증 이벤트", "영수증을 올리면 할인"), "done.tidy_30_days");
  assert.equal(holdsRecord({ subject: "Unordered lists", body: "in order" }), false);
});

test("open matters and codes in use ring; fakes and suspicious mails never do", () => {
  assert.equal(decide({ road: "unknown", answers: { real: "no" }, ring: true }, MAIL).ring, false);
  assert.equal(decide({ road: "unknown", answers: { real: "no" }, ring: true }, { ...MAIL, senderCheck: "fail" }).ring, false);
  const code = { road: "automatic", answers: { real: "yes", todo: "no", use_now: "yes" } };
  assert.equal(decide(code, MAIL).ring, true);
});

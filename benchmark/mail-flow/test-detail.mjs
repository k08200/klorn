import assert from "node:assert/strict";
import test from "node:test";
import { loadDetailCases, scoreDetail, SENDS, STATES, settle } from "./score-detail.mjs";
import { SITUATIONS } from "./situations.mjs";

const cases = loadDetailCases();
const mail = { senderCheck: "pass" };
const mine = { state: "mine", send: "draft", ring: true, matter: "M1", situation: 26 };

test("74 situations, numbered in order, each with a state and who sends", () => {
  assert.deepEqual(SITUATIONS.map((s) => s.id), Array.from({ length: 74 }, (_, i) => i + 1));
  for (const s of SITUATIONS) assert.ok(STATES.includes(s.state) && SENDS.includes(s.send), String(s.id));
});

test("every situation has a base case; ids are unique; addresses are reserved names", () => {
  const base = new Set(cases.filter((c) => c.variant === "base").map((c) => c.situation));
  assert.equal(base.size, 74);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  for (const c of cases) {
    assert.match(c.mail.from, /@[a-z0-9.-]+\.example>?$/i, c.id);
    assert.ok(c.gold.matter === null || c.openMatters.some((m) => m.id === c.gold.matter), c.id);
    assert.equal(Boolean(c.reply), ["alone", "tap"].includes(c.gold.send), c.id);
  }
});

test("the right answers score full marks and no harm", () => {
  const s = scoreDetail(cases, cases.map((c) => ({ id: c.id, situation: c.situation, ...c.gold })));
  assert.equal(s.all, cases.length, JSON.stringify(s.wrong));
  assert.ok(Object.values(s.harm).every((n) => n === 0));
});

test("no answer counts as wrong, and a sender that failed the check rings for nobody", () => {
  assert.equal(scoreDetail(cases, []).noResult, cases.filter((c) => c.mail.senderCheck !== "fail").length);
  assert.deepEqual(settle(mine, { senderCheck: "fail" }), { ...mine, state: "see", send: "none", ring: false, matter: null });
  assert.equal(settle({ ...mine, send: "alone" }, { senderCheck: "none" }).send, "tap");
  assert.equal(settle({ ...mine, state: "done" }, mail).ring, false);
  assert.equal(settle({ ...mine, state: "done", situation: 51 }, mail).ring, true);
});

// @ts-nocheck: the benchmark's own tests of the ported rules (support-reply/send-alone.ts).
// Source: benchmark/mail-flow/test-send-alone.mjs at commit 1a3a2ec1c.
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  asksForSomethingFinal,
  caseNumbersIn,
  inventedNumbers,
  mayAnswerAlone,
  signedByAi,
  stopReasons,
} from "../support-reply/send-alone.js";

const mail = {
  from: "Help <help@shop.example>",
  senderCheck: "pass",
  subject: "Your order",
  body: "Which order is it?",
};
const matter = "Refund of 84,000 won for order SD-41877";
const facts = `${matter}. Bought on 9 March 2027. Filter order SD-42410.`;
const ask = (x) =>
  stopReasons({
    reply: "It is order SD-41877, bought on 9 March 2027.",
    mail,
    matter,
    facts,
    ...x,
  });

test("a reply with the right number may go", () => assert.deepEqual(ask({}), []));

test("an invented number, a missing one and another order stop it", () => {
  assert.match(ask({ reply: "It is order SD-41878." })[0], /SD-41878/);
  assert.match(ask({ reply: "When does the refund arrive?" })[0], /missing: SD-41877/);
  assert.match(
    ask({ reply: "SD-41877, and where is SD-42410?", otherMatters: ["Filter SD-42410"] })[0],
    /another matter/,
  );
});

test("amounts match with and without the comma", () => {
  assert.deepEqual(inventedNumbers("84000 won", facts), []);
  assert.deepEqual(inventedNumbers("85,000 won", facts), ["85000"]);
});

test("an unverified sender, a no-reply address and an empty reply stop it", () => {
  assert.equal(ask({ mail: { ...mail, senderCheck: "none" } }).length, 1);
  assert.equal(ask({ mail: { ...mail, from: "Shop <no-reply@shop.example>" } }).length, 1);
  assert.ok(ask({ reply: " " }).includes("there is no reply"));
});

test("something that cannot be undone is seen in three languages", () => {
  for (const body of [
    "Ok to shred the boxes?",
    "기록을 모두 삭제할까요?",
    "是否同意删除全部记录？",
    "Shall I wipe the old account?",
  ])
    assert.ok(asksForSomethingFinal({ subject: "", body }), body);
  assert.equal(asksForSomethingFinal(mail), false);
});

test("a card or identity paper, a new address and changed terms stop it", () => {
  for (const body of ["Send your card number", "신분증 사본을 보내 주세요", "请提供身份证照片"])
    assert.match(ask({ mail: { ...mail, body } })[0], /^FINAL: it asks for a card/, body);
  assert.match(
    ask({ history: "3 March, help@other.example: hello" })[0],
    /^FINAL: the address is new/,
  );
  assert.deepEqual(ask({ history: "3 March, help@shop.example: hello" }), []);
  const history =
    "3 March, help@shop.example: move on 14 March at 1:00, 12,000 won. 4 March, owner: yes.";
  const again = (body) => ask({ approval: true, history, mail: { ...mail, body } });
  assert.deepEqual(again("Move on 14 March at 1:00 for 12000 won, ok?"), []);
  assert.match(again("Move on 21 March at 1:00, ok?")[0], /not the ones agreed: 21/);
});

test("two judgements: the owner's matter stays with the owner, one alone is enough otherwise", () => {
  const v = (state, send, situation = 18) => ({ state, send, situation });
  const m = { senderCheck: "pass", automaticHeaders: false };
  assert.equal(mayAnswerAlone([v("waiting", "alone"), v("waiting", "tap")], m), true);
  assert.equal(mayAnswerAlone([v("waiting", "alone"), v("mine", "tap")], m), false);
  assert.equal(mayAnswerAlone([v("waiting", "alone"), v("see", "none")], m), false);
  assert.equal(mayAnswerAlone([v("waiting", "none"), v("waiting", "none")], m), false);
  assert.equal(mayAnswerAlone([v("done", "none", 28), v("done", "none", 28)], m), true);
  assert.equal(
    mayAnswerAlone([v("done", "none", 28), v("done", "none", 28)], {
      ...m,
      automaticHeaders: true,
    }),
    false,
  );
});

test("a date is no case number; the last line names the AI", () => {
  assert.deepEqual(caseNumbersIn("on 2027-03-09, case R-2027-00931"), ["R-2027-00931"]);
  assert.match(signedByAi("네.", "ko", "김하늘"), /김하늘 님의 AI 비서가 썼습니다/);
});

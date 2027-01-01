import assert from "node:assert/strict";
import test from "node:test";
import { personLets } from "./personal.mjs";
import { inTheirWords, theirWords, whatChanged, WHY_NOT } from "./their-words.mjs";

const ours = `이든 님, 안녕하세요.

OG-R-318 건으로 연락드립니다.

1월 29일에 “154,000원은 2월 10일까지 돌려드립니다”라고 안내받았습니다. 확인해 주시면 감사하겠습니다.

구다민 드림`;
const SHOP = "cs@ongi.example";
const DAY = 86_400_000;
const NOW = Date.UTC(2027, 5, 1);

test("an edit says what it was: nothing, the tone, or a fact", () => {
  assert.equal(whatChanged(ours, `${ours}\n`).did, "sent_as_written");
  const soft = whatChanged(ours, ours.replace("확인해 주시면 감사하겠습니다.", "바쁘시겠지만 한번 봐 주세요!"));
  assert.deepEqual([soft.did, soft.pairs], ["changed_tone", [["확인해 주시면 감사하겠습니다.", "바쁘시겠지만 한번 봐 주세요!"]]]);
  assert.equal(whatChanged(ours, ours.replace("154,000", "145,000")).because, "wrong");
  assert.equal(whatChanged(ours, ours.replace("이든 님, 안녕하세요.", "이든 님, 안녕하세요. 저는 구다민입니다. 지난번에 전화도 드렸어요. 너무 늦네요.")).because, "wrong");
});

test("from then on it is written in their words, and no fact is ever touched", () => {
  const edit = (address, at, theirs = "바쁘시겠지만 한번 봐 주세요!") => ({ at, address, lang: "ko", pairs: [["확인해 주시면 감사하겠습니다.", theirs]] });
  const at = (edits, address = SHOP, lang = "ko") => inTheirWords(ours, theirWords(edits, { address, lang }));
  assert.match(at([edit(SHOP, 1)]), /2월 10일까지 돌려드립니다”라고 안내받았습니다\. 바쁘시겠지만 한번 봐 주세요!/);
  assert.equal(at([edit(SHOP, 1)], "help@other.example"), ours);
  assert.match(at([edit(SHOP, 1), edit("a@two.example", 2)], "help@other.example"), /바쁘시겠지만/);
  assert.equal(at([edit(SHOP, 1)], SHOP, "en"), ours);
  // Left out is left out; something with a number or a link is not learned.
  assert.doesNotMatch(at([edit(SHOP, 1, "")]), /감사하겠습니다/);
  assert.equal(at([edit(SHOP, 1, "계좌는 110-22-3333입니다.")]), ours);
});

const lets = (events, kind = "refund_late") => personLets({ start: "alone", words: [], events }, { address: SHOP, kind }, NOW).may;
const did = (what, days, x = {}) => ({ at: NOW - days * DAY, address: SHOP, kind: "refund_late", did: what, ...x });

test("wrong once: the next one is shown, and after one sent as written it answers alone again", () => {
  const slip = did("changed_content", 3, { because: "wrong" });
  assert.equal(lets([slip]), false);
  assert.equal(lets([slip], "thanks"), true);
  assert.equal(lets([slip, did("sent_as_written", 1)]), true);
  assert.equal(lets([did("changed_tone", 1, { because: "tone" })]), true);
});

test("only 'I write to them myself' closes it", () => {
  const own = did("refused", 200, { because: "mine_to_write" });
  assert.equal(lets([own, did("sent_as_written", 1)]), false);
  for (const lang of ["ko", "en", "zh"]) assert.deepEqual(WHY_NOT[lang].answers.map((a) => a[1]), ["wrong", "not_needed", "mine_to_write"]);
});

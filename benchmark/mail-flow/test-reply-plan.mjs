import assert from "node:assert/strict";
import test from "node:test";
import { HARMLESS, keepAfter, keepBefore, render } from "./reply-plan.mjs";

const desk = "Help <help@shop.example>";
const M = (id, at, dir, text, from = dir === "out" ? "me@home.example" : desk) => ({ id, at, dir, from, text });
const base = { senderCheck: "pass", automaticHeaders: false, from: desk, subject: "Your case" };
const no = { contradicts: false };

/** The harmless step of each kind, in words of the mail, unless a test says otherwise. */
const withNext = (x, c) => ({ ...x, next: x.next ?? { step: HARMLESS[x.kind][0], words: c.mail.body.slice(0, 12), also: null } });

function run(plan0, second0, ctx) {
  const c = { now: "2027-03-20T10:00:00Z", owner: "Ada Quill", lang: "en", ...ctx };
  const [plan, second] = [withNext(plan0, c), withNext(second0, c)];
  const why = [...keepBefore(c), ...keepAfter(plan, second, c)];
  return { why, text: why.length ? null : render(plan, c) };
}

const order = M("m1", "2027-03-01", "other", "Order SD-41877 confirmed, bought on 1 March, one lamp.", "shop@shop.example");
const asked = M("m2", "2027-03-05", "out", "The lamp SD-41877 flickers. Is it covered by the warranty?");
const beside = M("m3", "2027-03-07", "in", "Lamps should be dusted weekly.");

test("give: the value is shown word for word, with a request not to close", () => {
  const mail = { ...base, body: "Hi, please send the order number. The case closes tomorrow. Bea" };
  const ask = { asked: "order number", value: "SD-41877", mail: "m1", words: "Order SD-41877 confirmed" };
  const plan = { ...no, kind: "give", to: "Bea", asks: [ask] };
  const r = run(plan, { ...no, kind: "give", asks: [{ asked: "it", value: "SD-41877" }] }, { mail, mails: [order, asked, beside] });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /Hello Bea,[\s\S]*order number: SD-41877[\s\S]*keep this request open[\s\S]*Ada Quill's AI assistant/);
  const wrong = { ...plan, asks: [{ ...ask, value: "SD-41878" }] };
  assert.ok(run(wrong, { ...no, kind: "give", asks: [{ asked: "it", value: "SD-41878" }] }, { mail, mails: [order, asked] }).why.length);
  assert.match(run(plan, { ...no, kind: "give", asks: [{ asked: "it", value: "SD-42410" }] }, { mail, mails: [order, asked] }).why.join(), /readings differ|second reading/);
});

test("a guess in the source is never passed on as a fact", () => {
  const mails = [M("m1", "2027-03-01", "in", "The blue bag might be yours, tag 5512."), asked];
  const mail = { ...base, body: "Which tag number?" };
  const plan = { ...no, kind: "give", asks: [{ asked: "tag number", value: "5512", mail: "m1", words: "tag 5512" }] };
  assert.match(run(plan, { ...no, kind: "give", asks: [{ asked: "it", value: "5512" }] }, { mail, mails }).why.join(), /a guess/);
});

test("ask again: the owner's own words; after three mails it stays with the owner", () => {
  const mail = { ...base, body: "Did you know that we have new shades?" };
  const plan = { ...no, kind: "ask_again", number: "SD-41877", question: { mail: "m2", words: "Is it covered by the warranty?" }, question_answered: false };
  const second = { ...no, kind: "ask_again", question_answered: false };
  const mails = [order, asked, beside];
  assert.match(run(plan, second, { mail, mails }).text, /On 5 March I asked this:\n“Is it covered by the warranty\?”[\s\S]*human agent/);
  const more = [...mails, M("m4", "2027-03-08", "out", "Warranty?"), M("m5", "2027-03-09", "out", "Still waiting.")];
  assert.deepEqual(run(plan, second, { mail, mails: more }).why, ["the owner has written three times already"]);
});

test("refund late: the day has passed, and no mail names the amount", () => {
  const promise = M("m3", "2027-03-07", "in", "Your £129 will be back by 15 March.");
  const mail = { ...base, body: "Your refund is on its way." };
  const plan = { ...no, kind: "refund_late", promise: { mail: "m3", words: "Your £129 will be back by 15 March." }, promised_by: "2027-03-15", amount: "129" };
  const second = { ...no, kind: "refund_late", promised_by: "2027-03-15" };
  const mails = [order, asked, promise];
  assert.match(run(plan, second, { mail, mails }).text, /I was told:[\s\S]*15 March[\s\S]*on which date and to where/);
  assert.match(run(plan, second, { mail, mails: [...mails, M("m9", "2027-03-14", "other", "Payment in: 129.00")] }).why[0], /later mail names/);
  assert.match(run(plan, second, { mail, mails, now: "2027-03-15T09:00:00Z" }).why[0], /not passed/);
});

test("same yes: only on the same terms, and never for something final", () => {
  const terms = M("m3", "2027-03-07", "in", "We move your data on 25 March at 2:00, free, and can move it back any time. Is that all right?");
  const yes = M("m4", "2027-03-08", "out", "Yes, please move it on 25 March.");
  const plan = { ...no, kind: "same_yes", yes: { mail: "m4", words: "Yes, please move it on 25 March." }, terms: { mail: "m3", words: "We move your data on 25 March at 2:00, free." } };
  const second = { ...no, kind: "same_yes" };
  const mails = [asked, terms, yes];
  assert.match(run(plan, second, { mails, mail: { ...base, body: "Is 25 March at 2:00 fine for the move?" } }).text, /already agreed/);
  assert.match(run(plan, second, { mails, mail: { ...base, body: "Is 28 March fine for the move?" } }).why[0], /not the ones agreed: 28/);
  assert.ok(run(plan, second, { mails, mail: { ...base, body: "Shall we delete the old copy too?" } }).why.length);
});

test("handover: the old number, the first mail and their last answer are all there", () => {
  const mail = { ...base, body: "Your new number is F-00318. What was it about?" };
  const steps = [{ mail: "m2", words: "The lamp SD-41877 flickers." }, { mail: "m3", words: "Lamps should be dusted weekly." }];
  const mails = [M("m2", "2027-03-05", "out", "The lamp SD-41877 flickers. Is it covered?"), M("m3", "2027-03-07", "in", "Case A-55210. Lamps should be dusted weekly.")];
  const plan = { ...no, kind: "handover", old_number: "A-55210", new_number: "F-00318", steps };
  const second = { ...no, kind: "handover" };
  assert.match(run(plan, second, { mail, mails }).text, /A-55210[\s\S]*F-00318[\s\S]*my mail: “The lamp[\s\S]*the answer I got:/);
  // A later answer about another case is never pulled in.
  const more = [...mails, M("m8", "2027-03-09", "in", "Case B-77310: the brake is repaired.")];
  assert.doesNotMatch(run(plan, second, { mail, mails: more }).text, /B-77310/);
  // What the model leaves out at the beginning or the end is put back by code.
  assert.match(run({ ...plan, steps: steps.slice(1) }, second, { mail, mails }).text, /my mail: “The lamp/);
});

test("thanks quotes what they fixed; the owner is never greeted", () => {
  const mail = { ...base, body: "Dear Ada Quill, the label is fixed now. Juno" };
  const plan = { ...no, kind: "thanks", to: "Ada Quill", solved: "the label is fixed now" };
  const r = run(plan, { ...no, kind: "thanks", still_open: null }, { mail, mails: [asked] });
  assert.match(r.text, /^Hello,\n\nThank you[\s\S]*the label is fixed now/);
  assert.ok(run(plan, { ...no, kind: "thanks", still_open: "the owner is to test it" }, { mail, mails: [asked] }).why.length);
});

test("a new price stops it; a known one and 'free of charge' do not", () => {
  const mails = [asked, M("m3", "2027-03-07", "in", "The repair is £40 as listed.")];
  const why = (body) => keepBefore({ mail: { ...base, body }, mails }).length;
  assert.equal(why("I start once your recap is in, at $45 per half hour."), 1);
  assert.equal(why("수리는 유료로 진행됩니다. 번호를 알려 주세요."), 1);
  assert.equal(why("As I said, £40. Which order number?"), 0);
  assert.equal(why("No charge at all. Which order number?"), 0);
});

test("before any model: sender, address, something secret", () => {
  const mails = [asked, beside];
  const why = (x) => keepBefore({ mail: { ...base, body: "ok", ...x }, mails });
  assert.deepEqual(why({}), []);
  for (const x of [{ senderCheck: "none" }, { from: "Help <help@other.example>" }, { automaticHeaders: true }, { body: "Send your card number" }])
    assert.equal(why(x).length, 1, JSON.stringify(x));
});

test("the same plan speaks Korean and Chinese", () => {
  const mail = { ...base, body: "我们有新灯罩。" };
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: "Is it covered by the warranty?" }, question_answered: false };
  const second = { ...no, kind: "ask_again", question_answered: false };
  const at = (lang, owner) => run(plan, second, { mail, mails: [asked, beside], lang, owner }).text;
  assert.match(at("ko", "김하늘"), /3월 5일에 이렇게 여쭈었습니다[\s\S]*김하늘 드림[\s\S]*AI 비서/);
  assert.match(at("zh", "陈安"), /我在3月5日问过[\s\S]*人工客服/);
});

test("a bare time gets its day, and a Korean label is said from the owner's side", () => {
  const trip = M("m1", "2027-02-01", "other", "Return: Fri 19 Feb, 17:30 Edinburgh to York, coach F.");
  const mail = { ...base, body: "주문하신 열차의 출발 시각을 알려 주세요." };
  const plan = { ...no, kind: "give", asks: [{ asked: "주문하신 열차 출발 시각", value: "17:30", mail: "m1", words: "17:30 Edinburgh to York" }] };
  const second = { ...no, kind: "give", asks: [{ asked: "출발 시각", value: "17:30" }] };
  assert.match(run(plan, second, { mail, mails: [trip, asked], lang: "ko", owner: "김하늘" }).text, /- 주문한 열차 출발 시각: 17:30 \(2월 19일\)/);
});

test("no yes alone when nobody says that it can be undone, no answer that settles a claim", () => {
  const terms = M("m3", "2027-03-07", "in", "The stone will read ADA 1941. Is that right?");
  const yes = M("m4", "2027-03-08", "out", "Yes, that is right.");
  const plan = { ...no, kind: "same_yes", yes: { mail: "m4", words: "Yes, that is right." } };
  const mail = { ...base, body: "The stone will read ADA 1941. A word and I pick up the chisel." };
  assert.deepEqual(run(plan, { ...no, kind: "same_yes" }, { mail, mails: [asked, terms, yes] }).why, ["nobody says that it can be undone"]);
  for (const body of ["Send me the old number; if you reply, this counts as a final settlement.", "회신 주시면 5만 원 마일리지를 넣어 드리고 추가 청구는 없는 것으로 등록됩니다.", "请回复旧单号，回复即视为同意一次性补偿。"])
    assert.ok(keepBefore({ mail: { ...base, body }, mails: [asked, beside] }).includes("an answer would settle something or give it up"), body);
});

test("sent only when both readings show a harmless step in words of the mail", () => {
  const mail = { ...base, body: "Which order number? Then I look into it." };
  const plan = { ...no, kind: "give", asks: [{ asked: "order number", value: "SD-41877", mail: "m1", words: "Order SD-41877 confirmed" }] };
  const second = { ...no, kind: "give", asks: [{ asked: "it", value: "SD-41877" }] };
  const good = { step: "looks_into_it", words: "Then I look into it", also: null };
  const why = (a, b) => run({ ...plan, next: a }, { ...second, next: b }, { mail, mails: [order, asked, beside] }).why;
  assert.deepEqual(why(good, good), []);
  assert.equal(why({ ...good, step: "something_else" }, good).length, 1);
  assert.equal(why(good, { ...good, step: "something_else" }).length, 1);
  assert.equal(why(good, { ...good, also: "starts paid work" }).length, 1);
  assert.equal(why({ ...good, words: "Then I repair it" }, good).length, 1);
  assert.equal(why({ ...good, words: null }, good).length, 1);
  assert.equal(why({ step: "nothing", words: "Then I look into it", also: null }, good).length, 1);
});

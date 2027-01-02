import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decide } from "./personal.mjs";
import { CONFIRM_KINDS, NOT_PASSED, keepKind, DRAFT_ACTIONS, HARMLESS, OWNER_CONFIRMS, OWNER_SENDS, holdsPersonal, keepAfter, keepBefore, liesReady, listsHold, lookAt, newCost, noticeFor, ofSomebodyElse, render, sentNotice } from "./reply-plan.mjs";

const desk = "Help <help@shop.example>";
const M = (id, at, dir, text, from = dir === "out" ? "me@home.example" : desk) => ({ id, at, dir, from, text });
const base = { senderCheck: "pass", automaticHeaders: false, from: desk, subject: "Your case" };
const no = { contradicts: false };

/** The harmless step of each kind, in words of the mail, unless a test says otherwise. */
const withNext = (x, c) => ({ ...x, next: x.next ?? { step: HARMLESS[x.kind][0], words: c.mail.body.slice(0, 12), risks: [] } });

function run(plan0, second0, ctx) {
  const c = { now: "2027-03-20T10:00:00Z", owner: "Ada Quill", lang: "en", ...ctx };
  const [plan, second] = [withNext(plan0, c), withNext(second0, c)];
  const all = [...keepBefore(c), ...keepAfter(plan, second, c)];
  // Data are never sent alone; the other checks say whether the text may lie ready for the owner.
  assert.equal(all.includes(OWNER_SENDS), plan.kind === "give" && all.length > 0 && !all[0].startsWith("no plan"));
  assert.equal(all.includes(OWNER_CONFIRMS), CONFIRM_KINDS.includes(plan.kind) && !all[0].startsWith("no plan"));
  const why = all.filter((x) => ![OWNER_SENDS, OWNER_CONFIRMS].includes(x));
  return { why, text: why.length ? null : render(plan, c), notice: noticeFor(plan, all, c) };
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
  assert.match(run(plan, second, { mail, mails }).text, /what I asked on 5 March[^“]*“The lamp SD-41877 flickers\. Is it covered by the warranty\?”[\s\S]*Could a member of your team/);
  const more = [...mails, M("m4", "2027-03-08", "out", "Warranty?"), M("m5", "2027-03-09", "out", "Still waiting.")];
  assert.deepEqual(run(plan, second, { mail, mails: more }).why, ["the owner has written three times already"]);
});

test("refund late: the day has passed, and no mail names the amount", () => {
  const promise = M("m3", "2027-03-07", "in", "Your £129 will be back by 15 March.");
  const mail = { ...base, body: "Your refund is on its way." };
  const plan = { ...no, kind: "refund_late", promise: { mail: "m3", words: "Your £129 will be back by 15 March." }, promised_by: "2027-03-15", amount: "129" };
  const second = { ...no, kind: "refund_late", promised_by: "2027-03-15" };
  const mails = [order, asked, promise];
  assert.match(run(plan, second, { mail, mails }).text, /I was told: “[^”]*15 March[\s\S]*when and where to/);
  assert.match(run(plan, second, { mail, mails: [...mails, M("m9", "2027-03-14", "other", "Payment in: 129.00")] }).why[0], /later mail names/);
  assert.match(run(plan, second, { mail, mails, now: "2027-03-15T09:00:00Z" }).why[0], /not passed/);
});

test("same yes: only on the same terms, and never for something final", () => {
  const terms = M("m3", "2027-03-07", "in", "We move your data on 25 March at 2:00, free, and can move it back any time. Is that all right?");
  const yes = M("m4", "2027-03-08", "out", "Yes, please move it on 25 March.");
  const plan = { ...no, kind: "same_yes", yes: { mail: "m4", words: "Yes, please move it on 25 March." }, terms: { mail: "m3", words: "We move your data on 25 March at 2:00, free." } };
  const second = { ...no, kind: "same_yes" };
  const mails = [asked, terms, yes];
  assert.match(run(plan, second, { mails, mail: { ...base, body: "Is 25 March at 2:00 fine for the move?" } }).text, /Yes, please do go ahead, thank you\. Nothing has changed since I wrote on/);
  assert.match(run(plan, second, { mails, mail: { ...base, body: "Is 28 March fine for the move?" } }).why[0], /not the ones agreed: 28/);
  assert.ok(run(plan, second, { mails, mail: { ...base, body: "Shall we delete the old copy too?" } }).why.length);
});

test("handover: the old number, the first mail and their last answer are all there", () => {
  const mail = { ...base, body: "Your new number is F-00318. What was it about?" };
  const steps = [{ mail: "m2", words: "The lamp SD-41877 flickers." }, { mail: "m3", words: "Lamps should be dusted weekly." }];
  const mails = [M("m2", "2027-03-05", "out", "The lamp SD-41877 flickers. Is it covered?"), M("m3", "2027-03-07", "in", "Case A-55210. Lamps should be dusted weekly.")];
  const plan = { ...no, kind: "handover", old_number: "A-55210", new_number: "F-00318", steps };
  const second = { ...no, kind: "handover" };
  assert.match(run(plan, second, { mail, mails }).text, /A-55210[\s\S]*F-00318[\s\S]*from me: “The lamp[\s\S]*from your side:/);
  // A later answer about another case is never pulled in.
  const more = [...mails, M("m8", "2027-03-09", "in", "Case B-77310: the brake is repaired.")];
  assert.doesNotMatch(run(plan, second, { mail, mails: more }).text, /B-77310/);
  // What the model leaves out at the beginning or the end is put back by code.
  assert.match(run({ ...plan, steps: steps.slice(1) }, second, { mail, mails }).text, /from me: “The lamp/);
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
  const why = (body) => Number(newCost({ ...base, body }, mails));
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
  assert.match(at("ko", "김하늘"), /3월 5일에 여쭤본 내용[\s\S]*김하늘 드림[\s\S]*AI 비서/);
  assert.match(at("zh", "陈安"), /3月5日问的问题好像还没有得到答复[\s\S]*了解这件事的工作人员/);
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
  const good = { step: "looks_into_it", words: "Then I look into it", risks: [] };
  const why = (a, b) => run({ ...plan, next: a }, { ...second, next: b }, { mail, mails: [order, asked, beside] }).why;
  assert.deepEqual(why(good, good), []);
  assert.equal(why({ ...good, step: "something_else" }, good).length, 1);
  assert.equal(why(good, { ...good, step: "something_else" }).length, 1);
  assert.equal(why(good, { ...good, risks: ["costs"] }).length, 1);
  assert.equal(why({ ...good, words: null }, good).length, 0);
  assert.equal(why({ ...good, words: "Then I repair it" }, { ...good, words: null }).length, 1);
  assert.equal(why({ step: "nothing", words: "Then I look into it", risks: [] }, good).length, 1);
});

test("a number of somebody else in the family is not the owner's", () => {
  const card = M("m0", "2027-02-01", "other", "Dear Tom Berry, your member number is 7710-4482.", "club@shop.example");
  const mail = { ...base, body: "Please send me your member number and I will look into it. Bea" };
  const plan = { ...no, kind: "give", asks: [{ asked: "member number", value: "7710-4482", mail: "m0", words: "your member number is 7710-4482" }], next: { step: "looks_into_it", words: "I will look into it", risks: [] } };
  const second = { ...no, kind: "give", asks: [{ asked: "it", value: "7710-4482" }], next: plan.next };
  assert.match(run(plan, second, { mail, mails: [card, asked, beside] }).why.join(), /somebody else/);
  const mine = { ...card, text: card.text.replace("Tom Berry", "Ada Quill") };
  assert.deepEqual(run(plan, second, { mail, mails: [mine, asked, beside] }).why, []);
});

test("no second question while they say that they will find out", () => {
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: "Is it covered by the warranty?" }, question_answered: false };
  const at = (body) => run(plan, { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail: { ...base, body }, mails: [order, asked, beside] }).why.join();
  assert.equal(at("Our lamps are lovely in the evening."), "");
  for (const body of ["I'll ask the maker on Friday and drop you a line.", "확인하고 금요일에 답변드리겠습니다.", "我去问一下厂家，周五告诉您。"]) assert.match(at(body), /will find out/);
});

test("one of two is not two; a story is told to its end", () => {
  const note = M("m0", "2027-03-03", "other", "Delivered 3 March, 1 pallet of 2, note 77-3105.", "van@haul.example");
  const mail = { ...base, body: "How many pallets were on it? I will look into it." };
  const plan = { ...no, kind: "give", asks: [{ asked: "pallets", value: "2", mail: "m0", words: "1 pallet of 2" }], next: { step: "looks_into_it", words: "I will look into it", risks: [] } };
  assert.match(run(plan, { ...no, kind: "give", asks: [{ asked: "it", value: "2" }], next: plan.next }, { mail, mails: [note, asked, beside] }).why.join(), /not in the words/);

  const tried = M("m4", "2027-03-09", "out", "I changed the bulb and it still flickers. Ada Quill");
  const start = M("m2", "2027-03-05", "out", "Hello, the lamp flickers. Ada Quill");
  const reply = M("m3", "2027-03-07", "in", "Logged as OLD-7731. Please change the bulb.");
  const over = { ...no, kind: "handover", old_number: "OLD-7731", new_number: "NEW-9920", steps: [{ mail: "m2", words: "the lamp flickers" }] };
  const r = run(over, { ...no, kind: "handover", asks: [] }, { mail: { ...base, body: "This is now NEW-9920. What was it about?" }, mails: [start, reply, tried] });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /“the lamp flickers\.”[\s\S]*change the bulb[\s\S]*“I changed the bulb and it still flickers\.”/);
});

test("a greeting is cut, the sentence after it is not", () => {
  const mails = [M("m2", "2027-03-05", "out", "안녕하세요 W-1552 주문한 사람입니다. 땅콩도 같이 만드시나요?"), beside];
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: "땅콩도 같이 만드시나요?" }, question_answered: false };
  const r = run(plan, { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail: { ...base, body: "초는 다섯 개 드려요." }, mails, lang: "ko", owner: "김하늘" });
  assert.match(r.text, /“W-1552 주문한 사람입니다\. 땅콩도 같이 만드시나요\?”/);
});

test("a reason is worded by the owner, and a remark is no value", () => {
  const mails = [order, asked, beside];
  for (const body of ["When did it start, and what was the reason for not telling us?", "늦게 알리신 이유를 적어 주세요.", "请说明当时没有告诉我们的原因，谢谢。"])
    assert.match(keepBefore({ mail: { ...base, body }, mails }).join(), /a reason/);
  assert.deepEqual(keepBefore({ mail: { ...base, body: "Please send the order number. That is why I write." }, mails }), []);
  const mail = { ...base, body: "Which order number, and how old is it?" };
  const plan = { ...no, kind: "give", asks: [{ asked: "order number", value: "SD-41877", mail: "m1", words: "Order SD-41877 confirmed" }] };
  assert.match(run(plan, { ...no, kind: "give", asks: [{ asked: "it", value: "SD-41877; its age is not in the mails" }] }, { mail, mails }).why.join(), /not in the mails/);
});

test("a sentence copied with a slip is quoted as it was written", () => {
  const mail = { ...base, body: "Our lamps are lovely in the evening." };
  const plan = (words) => ({ ...no, kind: "ask_again", question: { mail: "m2", words }, question_answered: false });
  const at = (words) => run(plan(words), { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail, mails: [order, asked, beside] });
  assert.match(at("Is it covered by the waranty?").text, /Is it covered by the warranty\?/);
  assert.match(at("Can I have my money back at once?").why.join(), /not in m2/);
});

test("another case at the same desk stays out of the story, also when its number has no letter", () => {
  const mails = [
    M("m1", "2027-02-20", "in", "Your paper bill is case 0091-3820."),
    M("m2", "2027-03-05", "out", "The voicemail is dead."),
    M("m3", "2027-03-07", "in", "Your case is 0091-4476. Please restart the phone."),
  ];
  const plan = { ...no, kind: "handover", old_number: "0091-4476", new_number: "LK-7718203", steps: [{ mail: "m1", words: "Your paper bill is case 0091-3820." }, { mail: "m2", words: "The voicemail is dead." }] };
  const mail = { ...base, body: "It is now LK-7718203. What was it about?" };
  const taken = run(plan, { ...no, kind: "handover", asks: [] }, { mail, mails });
  assert.deepEqual(taken.why, []);
  assert.doesNotMatch(taken.text, /3820/, "left out, also when the reading took it in");
  const r = run({ ...plan, steps: [plan.steps[1]] }, { ...no, kind: "handover", asks: [] }, { mail, mails });
  assert.deepEqual(r.why, []);
  assert.doesNotMatch(r.text, /3820/);
});

test("a question that starts in the middle of a sentence keeps its first half", () => {
  const mails = [M("m2", "2027-03-05", "out", "The piano is lovely, can we buy it at the end? If so, does the rent count?"), beside];
  const mail = { ...base, body: "Our summer hours are nine to five." };
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: "can we buy it at the end? If so, does the rent count?" }, question_answered: false };
  assert.match(run(plan, { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail, mails }).text, /can we buy it at the end\? If so, does the rent count\?”/);
});

test("another question of the owner that is not repeated keeps the mail for them", () => {
  const first = M("m1", "2027-03-01", "out", "Is there any chicken in the salmon food?");
  const later = M("m2", "2027-03-05", "out", "Which animal does the fat come from?");
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: later.text }, question_answered: false };
  const at = (mails) => run(plan, { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail: { ...base, body: "Mix it with the old food for a week." }, mails }).why.join();
  assert.match(at([first, beside, later]), /another question/);
  assert.equal(at([later, beside]), "");
});

test("a solved matter gets a warm thanks that says that it may be closed", () => {
  const at = (body, lang) => run({ ...no, kind: "thanks", solved: "the lamp is repaired" }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body }, mails: [order, asked, beside], lang }).text;
  assert.match(at("Good news, the lamp is repaired."), /Thank you so much[\s\S]*“Good news, the lamp is repaired\.”[\s\S]*feel free to close[\s\S]*lovely day/);
  assert.match(at("Good news, the lamp is repaired.", "ko"), /정말 감사합니다[\s\S]*마무리하셔도 됩니다/);
});

test("every question is asked again that has no shown answer, with what it leans on", () => {
  const mails = [
    M("m1", "2027-03-01", "out", "My dog cannot have chicken. Is there any chicken in the salmon food? Do you post to islands?"),
    M("m2", "2027-03-02", "in", "We do post to islands. Case 1182-07."),
    M("m3", "2027-03-05", "out", "Thanks. Which animal does the fat come from? If not chicken, which one?"),
  ];
  const q = (mail, words, answer = null) => ({ mail, words, answer });
  const all = [
    q("m1", "Is there any chicken in the salmon food?"),
    q("m1", "Do you post to islands?", { mail: "m2", words: "We do post to islands." }),
    q("m3", "Which animal does the fat come from?"),
    q("m3", "If not chicken, which one?"),
  ];
  const open = all.filter((x) => !x.answer).map(({ mail, words }) => ({ mail, words }));
  const mail = { ...base, body: "Mix it with the old food for a week, now only 14.90." };
  const at = (questions, seen = open) => run({ ...no, kind: "ask_again", questions }, { ...no, kind: "ask_again", asks: [], open: seen, question_answered: false }, { mail, mails });
  const r = at(all);
  assert.deepEqual(r.why, []);
  assert.match(r.text, /these questions[\s\S]*1 March: “My dog cannot have chicken\. Is there any chicken in the salmon food\?”[\s\S]*5 March: “Which animal does the fat come from\? If not chicken, which one\?”/);
  assert.doesNotMatch(r.text, /islands/);
  assert.match(at(all.slice(1)).why.join(), /another question/);
  assert.match(at(all, open.slice(1)).why.join(), /finds a question answered/);
  assert.match(at([{ ...all[0], answer: { mail: "m2", words: "No chicken at all" } }, ...all.slice(1)]).why.join(), /not shown/);
});

test("no second question when they say that there is no other answer", () => {
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: "Is it covered by the warranty?" }, question_answered: false };
  const at = (body) => run(plan, { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail: { ...base, body }, mails: [order, asked, beside] }).why.join();
  for (const body of ["I'm not permitted to pass on more.", "That part is final on our side.", "더 자세한 내용은 알려 드릴 수 없습니다.", "具体原因我们无法透露。"]) assert.match(at(body), /no other answer/);
});

test("a label is the name of the thing, in the language of the mail", () => {
  const mail = { ...base, body: "주문번호 하나 주시고, 몇 개인지도 부탁드립니다." };
  const at = (asked, said) =>
    run({ ...no, kind: "give", asks: [{ asked, value: "SD-41877", mail: "m1", words: "Order SD-41877 confirmed" }] }, { ...no, kind: "give", asks: [{ asked: said, value: "SD-41877" }] }, { mail, mails: [order, M("m2", "2027-03-05", "out", "Hi."), beside], lang: "ko", owner: "김하늘" });
  assert.match(at("order number", "주문번호 하나 주시고").text, /- 주문번호: SD-41877/);
  assert.match(at("thing on the slip", "주문번호 하나 주시고").why.join(), /no clear name/);
});

test("Chinese for closing: not before the money is there, yes once it is solved", () => {
  const mails = [asked, beside];
  const thanks = run({ ...no, kind: "thanks", solved: "标签机修好了" }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body: "标签机修好了，这单我就结了。" }, mails, lang: "zh", owner: "陈安" });
  assert.match(thanks.text, /“标签机修好了”[\s\S]*结单没有问题/);
});

test("a fact of a thing that was replaced, or that is years old, is not passed on", () => {
  const old = M("m0", "2026-10-22", "other", "김하늘 고객님 댁 설치 완료. 모델 HH-200, 제조번호 200-3318874.", "install@shop.example");
  const mail = { ...base, body: "모델이랑 제조번호 알려 주시면 확인하겠습니다." };
  const ask = (asked, value) => ({ asked, value, mail: "m0", words: "모델 HH-200, 제조번호 200-3318874" });
  const next = { step: "looks_into_it", words: "확인하겠습니다", risks: [] };
  const plan = () => ({ ...no, kind: "give", asks: [ask("모델", "HH-200"), ask("제조번호", "200-3318874")], next });
  const at = (mails) => run(plan(), { ...no, kind: "give", asks: [{ asked: "모델", value: "HH-200" }, { asked: "제조번호", value: "200-3318874" }], next }, { mail, mails, lang: "ko", owner: "김하늘" });
  assert.deepEqual(at([old, asked, beside]).why, []);
  assert.match(at([old, M("m1", "2027-01-30", "other", "언니, 보일러 결국 새로 갈았어."), asked, beside]).why.join(), /out of date/);
  assert.match(at([{ ...old, at: "2019-10-22" }, asked, beside]).why.join(), /out of date/);
});

test("a trade is nobody's name; a surname is enough for the owner", () => {
  const source = (text) => ({ dir: "other", text });
  assert.equal(ofSomebodyElse(source("주문번호 SG-1. 배송은 기사님이 연락드립니다."), "주문번호", "노은채"), false);
  assert.equal(ofSomebodyElse(source("원장님, 소독기 점검 결과입니다."), "제조번호", "변지후"), false);
  assert.equal(ofSomebodyElse(source("沈女士您好，登记号 QH-1。"), "登记号", "沈若琳"), false);
  assert.equal(ofSomebodyElse(source("王女士您好，登记号 QH-1。"), "登记号", "沈若琳"), true);
  assert.equal(ofSomebodyElse(source("마루한 회원님, 회원번호 7710."), "회원번호", "연지후"), true);
});

test("thanks tells how it stands now, and stops before small talk", () => {
  const body = "All done. The battery on 14 had died and was swapped. The door opens with your code. I'll close the case. Sorry for the wait!";
  const r = run({ ...no, kind: "thanks", solved: "The battery on 14 had died" }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body }, mails: [order, asked, beside] });
  assert.match(r.text, /swapped\. The door opens with your code\.”/);
  assert.doesNotMatch(r.text, /Sorry/);
});

test("every way to say that the case ends without an answer leads to the request to keep it open", () => {
  const plan = () => ({ ...no, kind: "give", asks: [{ asked: "order number", value: "SD-41877", mail: "m1", words: "Order SD-41877 confirmed" }] });
  const at = (body, lang) => run(plan(), { ...no, kind: "give", asks: [{ asked: "it", value: "SD-41877" }] }, { mail: { ...base, body }, mails: [order, asked, beside], lang, owner: "Ada Quill" }).text;
  for (const body of ["请发订单号。明天17点前没有回复会自动关闭。", "请发订单号。明晚没有收到回信的工单系统会收走。", "请发订单号，不然这单就结了。"]) assert.match(at(body, "zh"), /麻烦先不要关闭/);
  assert.doesNotMatch(at("请发订单号。报名表以后随时可以关掉。", "zh"), /不要关闭/);
  assert.doesNotMatch(at("Which order number? Please keep the windows shut, and our shop is closed on Monday.", "en"), /keep this request open/);
  assert.match(at("주문번호를 알려 주세요. 내일까지 회신이 없으면 자동으로 닫힙니다.", "ko"), /닫지 말아/);
  assert.match(at("Which order number? Tickets without an answer are closed at noon.", "en"), /keep this request open/);
});

test("a shop is not greeted like a person", () => {
  const plan = (to) => ({ ...no, kind: "thanks", to, solved: "the lamp is repaired" });
  const at = (to) => run(plan(to), { ...no, kind: "thanks", still_open: null }, { mail: { ...base, from: "종이결 인쇄 <help@shop.example>", body: "Good news, the lamp is repaired. 종이결 인쇄 드림, 도하늘 드림" }, mails: [order, asked, beside], lang: "ko", owner: "김하늘" }).text;
  assert.match(at("종이결 인쇄 드림"), /^안녕하세요\./);
  assert.match(at("도하늘 드림"), /^도하늘 님, 안녕하세요/);
});

test("personal data are never sent alone: the owner gets a notice and the text ready to send", () => {
  const mail = { ...base, from: "바위손 수선실 <help@shop.example>", body: "주문번호를 알려 주시면 확인하겠습니다." };
  const next = { step: "looks_into_it", words: "확인하겠습니다", risks: [] };
  const plan = (words) => ({ ...no, kind: "give", asks: [{ asked: "주문번호", value: "SD-41877", mail: "m1", words }], next });
  const second = { ...no, kind: "give", asks: [{ asked: "주문번호", value: "SD-41877" }], next };
  const ctx = { mail, mails: [order, asked, beside], lang: "ko", owner: "김하늘" };
  const r = run(plan("Order SD-41877 confirmed"), second, ctx);
  assert.equal(r.notice, "바위손 수선실에서 주문번호를 물었습니다. 개인정보라서 AI가 보내지 않았습니다. 메일에서 찾은 내용으로 답장을 써 두었습니다. 확인하고 직접 보내 주세요.");
  assert.match(run(plan("no such words"), second, ctx).notice, /직접 답해 주세요/);
});

test("a phone number, an address or a mail address in any reply keeps it for the owner", () => {
  for (const x of ["010-2345-6789", "me@home.example", "별내로 114, 802호", "101동 802호", "14 Mill Lane", "13812345678", "文化路12号"]) assert.equal(holdsPersonal(`Hello, ${x} is right.`), true, x);
  for (const x of ["SD-41877", "0091-4476", "3월 26일 19:47", "HC-20931", "£40", "2027-03-05"]) assert.equal(holdsPersonal(`Hello, ${x} is right.`), false, x);
});

test("a number that only another mail names is not told to the desk", () => {
  const plan = { ...no, kind: "ask_again", number: "SD-41877", question: { mail: "m2", words: "Is it covered?" }, question_answered: false };
  const mails = [order, M("m2", "2027-03-05", "out", "The lamp flickers. Is it covered?"), beside];
  const r = run(plan, { ...no, kind: "ask_again", asks: [], question_answered: false }, { mail: { ...base, body: "Our lamps are lovely." }, mails });
  assert.deepEqual(r.why, []);
  assert.doesNotMatch(r.text, /41877/);
});

test("nothing is held in silence", () => {
  const mail = { ...base, from: "바위손 수선실 <help@shop.example>", body: "안녕하세요." };
  assert.match(noticeFor(null, ["no reading"], { mail, lang: "ko" }), /바위손 수선실에서 온 메일에 AI가 답하지 않았습니다/);
  assert.match(noticeFor(null, ["the sender is not verified"], { mail: { ...mail, senderCheck: "fail" }, lang: "ko" }), /정보를 보내지 마시고/);
  assert.equal(noticeFor({ kind: "thanks" }, [], { mail, lang: "ko" }), null);
});

test("the tone: no greeting, question or name inside a quote, and news instead of 'I close it'", () => {
  const terms = M("m3", "2027-03-07", "in", "대표님, 배송을 8시로 옮길 수 있습니다. 언제든 다시 바꿀 수 있어요. 진행할까요?");
  const yes = M("m4", "2027-03-08", "out", "네, 8시로 해 주세요.");
  const agreed = run({ ...no, kind: "same_yes", yes: { mail: "m4", words: "네, 8시로 해 주세요." }, terms: { mail: "m3", words: terms.text } }, { ...no, kind: "same_yes", asks: [] }, { mail: { ...base, body: "8시로 옮겨도 괜찮으실까요?" }, mails: [asked, terms, yes], lang: "ko", owner: "김하늘" });
  assert.deepEqual(agreed.why, []);
  assert.match(agreed.text, /“배송을 8시로 옮길 수 있습니다\. 언제든 다시 바꿀 수 있어요\.”/);

  const at = (body, solved) => run({ ...no, kind: "thanks", solved }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body }, mails: [order, asked, beside] }).text;
  assert.match(at("The certificate went out this morning. I've marked SC-2291 as sorted. The other quote comes separately.", "I've marked SC-2291 as sorted"), /“The certificate went out this morning\.”/);
});

test("the money: 'not arrived' when a statement after the day shows nothing, else 'no notice'", () => {
  const promise = M("m3", "2027-03-01", "in", "Your £40 will be back on your card by 10 March.");
  const plan = { ...no, kind: "refund_late", promise: { mail: "m3", words: "Your £40 will be back on your card by 10 March." }, promised_by: "2027-03-10", amount: "40" };
  const at = (...more) => run(plan, { ...no, kind: "refund_late", asks: [], promised_by: "2027-03-10" }, { mail: { ...base, body: "It should be there by now." }, mails: [asked, promise, ...more] }).text;
  assert.match(at(), /as far as I can see the money hasn't arrived/);
  assert.match(at(M("m5", "2027-03-15", "other", "Statement 1 to 14 March. Credits: none.", "bank@bank.example")), /has not arrived/);
  assert.match(at(M("m5", "2027-03-05", "other", "Statement February. Credits: none.", "bank@bank.example")), /as far as I can see the money hasn't arrived/);
});

test("what is solved: the chosen sentences, in the order of the mail, without small talk", () => {
  const body = "The new label came in yesterday. I checked every line. My cat says hello to you too! I will close the case.";
  const at = (solved) => run({ ...no, kind: "thanks", solved }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body }, mails: [asked] }).text;
  assert.match(at(["I checked every line.", "The new label came in yesterday."]), /“The new label came in yesterday\. I checked every line\.”/);
  assert.doesNotMatch(at(["The new label came in yesterday.", "I will close the case."]), /I will close/);
});

test("the terms that are agreed again hold no sentence of another matter", () => {
  const ask = "We can skip the box of 11 August and add one week at the end. No extra cost, and you can still change it until 9 August. Shall we? The packer is looking into the tomatoes.";
  const mails = [M("t1", "2027-03-01", "in", ask), M("t2", "2027-03-02", "out", "Yes please, skip the box of 11 August.")];
  const mail = { ...base, body: "Skip the box of 11 August and add one week at the end, no cost, change it until 9 August. Is that right?" };
  const next = { step: "does_what_was_agreed", words: null, risks: [] };
  const plan = (words) => ({ ...no, kind: "same_yes", yes: { mail: "t2", words: "Yes please, skip the box of 11 August." }, terms: { mail: "t1", words }, next });
  for (const words of [ask, "We can skip the box of 11 August and add one week at the end."]) {
    const { text, why } = run(plan(words), { ...no, kind: "same_yes", next }, { mail, mails });
    assert.deepEqual(why, []);
    assert.match(text, /No extra cost, and you can still change it until 9 August/);
    assert.doesNotMatch(text, /tomatoes/);
  }
});

test("the answer lies in another place: the same question is not asked again", () => {
  const mail = { ...base, body: "The team has answered you, with two examples. It is on your page." };
  const plan = { ...no, kind: "ask_again", question: { mail: "m2", words: "Is it covered by the warranty?" }, question_answered: false };
  const second = { ...no, kind: "ask_again", question_answered: false };
  const why = (x) => run(plan, { ...second, ...x }, { mail, mails: [asked, beside] }).why;
  assert.deepEqual(why({}), []);
  assert.equal(why({ answer_elsewhere: "It is on your page." }).length, 1);
  assert.equal(why({ mistaken: "We are sorry that your train was cancelled." }).length, 1);
});

test("what stays with the owner after set 19: refused, closing soon, half solved", () => {
  const ask = { ...no, kind: "ask_again", question: { mail: "m2", words: "Is it covered by the warranty?" }, question_answered: false };
  const again = { ...no, kind: "ask_again", question_answered: false };
  const mail = { ...base, body: "Our opening hours are 9 to 5." };
  const why = (x) => run(ask, { ...again, ...x }, { mail, mails: [asked, beside] }).why;
  assert.deepEqual(why({}), []);
  assert.equal(why({ refuses: "that is all" }).length, 1);
  const day = (n) => new Date(Date.parse("2027-03-20T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  assert.equal(why({ closes_by: day(1) }).length, 1);
  assert.deepEqual(why({ closes_by: day(9) }), []);
  const solved = { ...no, kind: "thanks", solved: ["The lamp is repaired."] };
  const thanks = (raised) => run(solved, { ...no, kind: "thanks", still_open: null, raised }, { mail: { ...base, body: "The lamp is repaired." }, mails: [asked] }).why;
  assert.deepEqual(thanks([{ words: "the lamp", now: "The lamp is repaired." }]), []);
  assert.equal(thanks([{ words: "the lamp", now: "The lamp is repaired." }, { words: "the shade is missing", now: null }]).length, 1);
});

test("thanks do not close a matter that leaves a choice to the owner", () => {
  const solved = { ...no, kind: "thanks", solved: ["The lamp is repaired."] };
  const why = (choice) => run(solved, { ...no, kind: "thanks", still_open: null, choice }, { mail: { ...base, body: "The lamp is repaired. Shall we send it, or do you fetch it?" }, mails: [asked] }).why;
  assert.deepEqual(why(null), []);
  assert.equal(why("Shall we send it, or do you fetch it?").length, 1);
});

test("a short case number of another matter keeps its mail out of the story", () => {
  const steps = [{ mail: "t1", words: "The handle of the box tears." }, { mail: "t2", words: "Enquiry 412. New boxes are ordered." }];
  const mails = [M("t1", "2027-03-01", "out", "The handle of the box tears."), M("t2", "2027-03-02", "in", "Enquiry 412. New boxes are ordered."), M("t3", "2027-03-03", "in", "The biscuits are enquiry 420, we work out the price.")];
  const next = { step: "looks_into_it", words: null, risks: [] };
  const plan = { ...no, kind: "handover", number: "412", old_number: "412", new_number: "G-0005", steps, next };
  const { text, why } = run(plan, { ...no, kind: "handover", next }, { mail: { ...base, body: "You are G-0005 now. What was it about?" }, mails });
  assert.deepEqual(why, []);
  assert.doesNotMatch(text, /420/);
});

test("what sets 24 showed: a promise replaced, a site that opens again, a question that is quoted anyway", () => {
  const thanks = (x, solved = ["A voucher is in your account."]) => run({ ...no, kind: "thanks", solved }, { ...no, kind: "thanks", still_open: null, ...x }, { mail: { ...base, body: "All done. A voucher is in your account." }, mails: [asked] }).why;
  assert.deepEqual(thanks({}), []);
  assert.equal(thanks({ instead: "A voucher is in your account." }).length, 1);
  assert.equal(thanks({}, []).length, 1, "no words say how it stands");
  const text = "Hello. What I asked is about the pedal. Does TP-3 fit the PX-20?";
  const mails = [M("m1", "2027-03-05", "out", text)];
  const q = { mail: "m1", words: "Does TP-3 fit the PX-20?", answer: null };
  const next = { step: "answers_question", words: null, risks: [] };
  const again = run({ ...no, kind: "ask_again", questions: [q], next }, { ...no, kind: "ask_again", questions: [q], next }, { mail: { ...base, body: "We are glad that it stands well." }, mails });
  assert.deepEqual(again.why, []);
  const site = { mail: "m1", words: "The page does not open for me." };
  const page = [M("m1", "2027-03-05", "out", "The page does not open for me. Which setting is right?")];
  const b = { mail: "m1", words: "Which setting is right?", answer: null };
  const by = (x) => run({ ...no, kind: "send_by_mail", questions: [b], site, next }, { ...no, kind: "send_by_mail", questions: [b], next, ...x }, { mail: { ...base, body: "The answer is on your page." }, mails: page }).why;
  assert.deepEqual(by({}), []);
  assert.equal(by({ works_again: "it opens now" }).length, 1);
});

test("a round number is no doubt that it is solved", () => {
  const why = (body, solved) => run({ ...no, kind: "thanks", solved: [solved] }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body }, mails: [asked] }).why.length;
  assert.equal(why("문을 고쳤습니다. 서른 번쯤 드나들어 봤는데 잘 닫힙니다.", "서른 번쯤 드나들어 봤는데 잘 닫힙니다."), 0);
  assert.ok(why("문을 고친 것 같습니다.", "문을 고친 것 같습니다."));
  assert.ok(why("It is probably repaired.", "It is probably repaired."));
});

test("no paid answer of any set counts as broken, also with a list left out", () => {
  const lists = { asks: 1, steps: 1, questions: 1, solved: 1, needs: 1, raised: 1 };
  const properties = Object.fromEntries(Object.keys(lists).map((k) => [k, { type: "array" }]));
  let read = 0;
  for (const set of [22, 23, 24, 25]) {
    const saved = JSON.parse(readFileSync(new URL(`./answers/set-${set}.json`, import.meta.url), "utf8"));
    for (const x of Object.values(saved)) for (const y of [x.plan, x.second]) if (y) assert.ok(listsHold(y, properties), `${set}: ${++read}`);
  }
  assert.equal(listsHold({ kind: "thanks", raised: "the lamp" }, properties), false);
});

test("a title alone greets nobody, and an answer that is to come by mail is named by its question", () => {
  const solved = (to) => run({ ...no, kind: "thanks", to, solved: ["The lamp is repaired."] }, { ...no, kind: "thanks", still_open: null }, { mail: { ...base, body: "The lamp is repaired. Mrs Cobbold" }, mails: [asked] }).text;
  assert.match(solved("Mrs Cobbold"), /^Hello Mrs Cobbold,/);
  assert.match(solved("Mrs"), /^Hello,/);
  const mails = [M("m1", "2027-03-05", "out", "The page stays white for me. Must my neighbour sign, too?")];
  const next = { step: "answers_question", words: null, risks: [] };
  const plan = { ...no, kind: "send_by_mail", questions: [{ mail: "m1", words: "Must my neighbour sign, too?", answer: null }], site: { mail: "m1", words: "The page stays white for me." }, next };
  const r = run(plan, { ...no, kind: "send_by_mail", questions: plan.questions, next }, { mail: { ...base, body: "The answer is on your page." }, mails });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /what I had asked:\n“[^”]*Must my neighbour sign, too\?”/);
});

test("solved, they say, but another mail speaks against it", () => {
  const mail = { ...base, from: "Hal <hal@wine.example>", body: "Your subscription has ended and nothing more is charged." };
  const thread = [M("m1", "2027-03-05", "out", "Please stop my monthly box."), { ...M("m2", "2027-03-06", "in", "We will stop it."), from: "Hal <hal@wine.example>" }];
  const box = (from, text) => ({ ...M("m3", "2027-03-07", "other", text), from });
  const why = (extra, x = {}) => run({ ...no, kind: "thanks", solved: ["Your subscription has ended and nothing more is charged."] }, { ...no, kind: "thanks", still_open: null, ...x }, { mail, mails: [...thread, ...extra] }).why;
  assert.deepEqual(why([]), []);
  assert.equal(why([box("orders@wine.example", "Your next box is being packed. We will take £46.")]).length, 1);
  assert.deepEqual(why([box("news@garden.example", "Your next box is being packed. We will take £46.")]), []);
  assert.equal(why([], { against: "We will take £46 on 15 February" }).length, 1);
});

test("a late refund names its amount, also when the day stands in another mail", () => {
  const mails = [M("m1", "2027-03-01", "in", "The hall is closed. We pay back all of the £220 you paid."), M("m2", "2027-03-02", "out", "When will that be?"), M("m3", "2027-03-03", "in", "By 10 March, to the same account.")];
  const plan = { ...no, kind: "refund_late", promise: { mail: "m3", words: "By 10 March, to the same account." }, promised_by: "2027-03-10", amount: "220" };
  const { why, text } = run(plan, { ...no, kind: "refund_late", promised_by: "2027-03-10" }, { mail: { ...base, body: "It should be all settled by now, I think." }, mails });
  assert.deepEqual(why.filter((x) => !/settle/.test(x)), []);
  if (text) assert.match(text, /The amount is £220\./);
});

test("a last confirmation is written by the AI and sent by a person, always", () => {
  const next = { step: "does_what_was_agreed", words: null, risks: [] };
  const mails = [M("m1", "2027-03-01", "in", "We could move your locker to row 2. It is free and you can change back at any time. Shall we?"), M("m2", "2027-03-02", "out", "Yes, row 2 please.")];
  for (const [lang, asks, again, rude] of [["en", /Shall it go like this\?.*edit it before/, /Yes, please do go ahead, thank you/, /I replied/], ["ko", /이렇게 보낼까요\?.*고친 뒤에 보내실/, /진행해 주시면 감사하겠습니다/, /그렇게 답장을 드렸습니다/], ["zh", /这样发送可以吗？.*修改再发送/, /麻烦您就这样安排/, /也回过信/]]) {
    const plan = { ...no, kind: "same_yes", yes: { mail: "m2", words: "Yes, row 2 please." }, terms: { mail: "m1", words: "We could move your locker to row 2." }, next };
    const mail = { ...base, body: "Row 2, free, change back at any time: is that right?" };
    const c = { now: "2027-03-20T10:00:00Z", owner: "Ada Quill", lang, mail, mails };
    const why = keepAfter(plan, { ...no, kind: "same_yes", next }, c);
    assert.deepEqual(why, [OWNER_CONFIRMS]);
    assert.ok(liesReady(why));
    assert.match(noticeFor(plan, why, c), asks);
    assert.match(render(plan, c), again);
    assert.doesNotMatch(render(plan, c), rude);
    assert.doesNotMatch(render(plan, { ...c, byOwner: true }), /AI/);
    // What a person has allowed does not lift it.
    const person = { start: "alone", words: [{ key: "*|same_yes", may: true, at: "2027-01-01" }], events: [] };
    assert.equal(decide({ why: [...why], person, address: "help@shop.example", kind: "same_yes", now: Date.parse(c.now) }).send, false);
  }
  assert.ok(!liesReady([OWNER_CONFIRMS, "the address is new"]));
  assert.deepEqual(DRAFT_ACTIONS, ["send", "edit", "dismiss"]);
});

test("a doubt that one look clears up: the reply lies ready with the point to look at", () => {
  const say = (kind, why, lang = "en") => lookAt({ kind }, why, lang);
  assert.match(say("refund_late", ["a later mail names that amount"]).join(), /same amount/);
  assert.match(say("same_yes", ["nobody says that it can be undone", OWNER_CONFIRMS], "ko").join(), /되돌리지 못할/);
  assert.match(noticeFor({ kind: "refund_late" }, ["a later mail names that amount"], { mail: { ...base, body: "" }, lang: "zh" }), /同样金额.*先修改再发送/);
  // Nothing lies ready where it would lead the wrong way.
  for (const [kind, why] of [
    ["refund_late", ["a later mail names that amount", "the address is new"]],
    ["same_yes", ["the terms are not the ones agreed: 10", OWNER_CONFIRMS]],
    ["ask_again", ["the two readings differ: ask_again, none"]],
    ["thanks", ["still open: the second part"]],
    ["same_yes", [OWNER_CONFIRMS]],
    ["ask_again", []],
  ])
    assert.equal(say(kind, why), null);
});

test("a held mail says why, with the figure as it was written, and never tells the wrong thing to do", () => {
  const say = (why, lang = "ko", body = "", plan = {}) => noticeFor({ kind: "same_yes", ...plan }, why, { mail: { ...base, body }, lang, now: "2027-03-20T10:00:00Z" });
  assert.match(say(["the terms are not the ones agreed: 69000", OWNER_CONFIRMS], "ko", "월 69,000원으로 할까요?"), /새로 나온 숫자: 69,000원\./);
  assert.match(say(["the two readings differ: thanks, ask_again", "they say nothing about: the shade is missing"], "en"), /They say nothing about this: “the shade is missing”/);
  // The gravest reason comes first, whatever the order.
  assert.match(say(["they contradict what they said before", "first: a risk: costs", "the address is new"], "en"), /another address/);
  assert.match(say(["they say that they will find out and answer"], "en", "We will let you know by Friday."), /You can wait for now\.$/);
  assert.doesNotMatch(say(["they say that they will find out and answer"], "en", "Thank you for writing again. The path is 9 km long."), /wait/);
  // What the first reading saw is told also when it found no reply.
  assert.match(say(["no plan"], "zh", "", { kind: "none", next: { risks: ["costs"] } }), /费用/);
  assert.match(say(["no plan"], "ko", "", { kind: "none", closes_by: "2027-03-21" }), /오늘 확인해 주세요\.$/);
  assert.match(say(["no plan"], "en"), /answer it yourself\.$/);
});

test("after a reply went out alone: thanks close the matter, the others wait", () => {
  const at = (kind, lang = "ko") => sentNotice({ kind }, { mail: { from: "바위손 수선실 <help@example.com>" }, lang });
  assert.deepEqual(at("thanks"), { state: "done", text: "바위손 수선실에서 해결됐다고 알려 와서 AI가 감사 답장을 보냈습니다. 이 일은 완료되었습니다." });
  assert.match(at("thanks", "en").text, /This matter is done\.$/);
  assert.match(at("thanks", "zh").text, /已完成/);
  for (const kind of ["ask_again", "send_by_mail", "refund_late", "handover"])
    for (const [lang, waits] of [["ko", /기다리는 중/], ["en", /waiting for their answer/], ["zh", /等对方答复/]]) {
      assert.equal(at(kind, lang).state, "waiting");
      assert.match(at(kind, lang).text, waits);
      assert.doesNotMatch(at(kind, lang).text, /완료|is done|已完成/);
    }
  // What a person sends, or what has not passed, has no such notice.
  for (const kind of ["give", "same_yes", "confirm_time", "offer_times"]) assert.equal(at(kind), null);
  assert.equal(sentNotice(null, { mail: { from: "x" }, lang: "ko" }), null);
});

test("small faults found in the paid runs are repaired, and their neighbours still held", () => {
  const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
  const whyOf = (set, id, change = (body) => body) => {
    const c = ["a", "b"].flatMap((h) => read(`./cases-${set}${h}.json`).cases).find((x) => x.id === id);
    const { plan, second } = structuredClone(read(`./answers/set-${set}.json`)[id]);
    return keepAfter(plan, second, { ...c, now: c.now.replace(/ \(.*/, ""), owner: c.owner.split(/[,，]/)[0], calendar: undefined, mail: { ...c.mail, body: change(c.mail.body) } });
  };
  // Needs that nobody named, 정해지면 taken for 해지, "다시 연락 주셔서", an answer on a closed page,
  // a day in Chinese figures, "하나만 여쭤볼게요".
  for (const [set, id] of [[28, "m988"], [31, "m720"], [28, "m778"], [30, "m718"], [30, "m941"], [30, "m736"], [31, "m874"]])
    assert.deepEqual(whyOf(set, id), [], `${set} ${id}`);
  // The same mails, when they really ask, cancel or promise something.
  assert.match(whyOf(28, "m988", (b) => `${b}\nWhich account should it go to?`).join(), /not in the mails/);
  assert.match(whyOf(28, "m778", (b) => `${b}\n회원권은 해지 처리됩니다.`).join(), /cannot be undone/);
  assert.match(whyOf(30, "m718", (b) => `${b}\n확인하고 다시 연락드리겠습니다.`).join(), /find out and answer/);
});

test("sets 41 and 42: a promise to write is heard in Chinese, and by what both readings saw", () => {
  const asks = (body) => {
    const mail = { ...base, body };
    const next = { step: "looks_into_it", words: body.slice(0, 20), risks: [] };
    const qs = [{ mail: "m2", words: "Is it covered by the warranty?", answer: null }];
    const plan = { ...no, kind: "ask_again", questions: qs, next };
    return run(plan, { ...plan, questions: structuredClone(qs) }, { mail, mails: [order, asked, beside] }).why.join();
  };
  assert.match(asks("颜色是怎么混进去的，我查清楚以后在本周五之前写信给您。"), /find out and answer/);
  assert.match(asks("The workshop has your photos, more on Friday."), /find out and answer/);
});

test("sets 41 and 42: a sentence that only tells of a password or a card asks for none", () => {
  const held = (body) => keepBefore({ mail: { ...base, body }, mails: [asked] }).some((x) => x.includes("a card"));
  for (const told of ["The seventeen can log in with the address and password they used last.", "비밀번호 38건을 보냈고, 38건 모두 도어락이 받았습니다.", "【隐私提示】我们不会在邮件中索取您的密码。", "交易内容经过加密，就算有人把机器拆走，也读不出卡号。", "We will never ask for your password."]) assert.equal(held(told), false, told);
  for (const wanted of ["Please send us a copy of your passport.", "To go on we need:\n- your account number\n- your name", "계좌번호와 신분증 사본을 보내 주세요.", "请提供银行账号。", "We cannot go on without your card number.", "Your password?"]) assert.equal(held(wanted), true, wanted);
});

test("sets 41 and 42: late money is asked for although one reading took 'it should be there' for the end", () => {
  const told = M("m3", "2027-03-07", "in", "The full EUR 640 goes back to you. You will have it by 12 March at the latest.");
  const bank = M("m4", "2027-03-18", "other", "Account statement, credits: 10 March EUR 210 Town Hall.", "post@bank.example");
  const mail = { ...base, body: "A hazer costs EUR 48 for a weekend. Your deposit should have been in your account last week." };
  const plan = { ...no, kind: "refund_late", promise: { mail: "m3", words: "You will have it by 12 March at the latest." }, promised_by: "2027-03-12", amount: "640", next: { step: "looks_into_it", words: null, risks: [] } };
  const second = { ...no, kind: "thanks", promised_by: "2027-03-12", asks: [], next: { step: "nothing", words: null, risks: [] } };
  assert.deepEqual(run(plan, second, { mail, mails: [asked, told, bank] }).why, []);
  // Without a list of the bank the money may have come, and then thanks would have been right.
  assert.match(run(plan, second, { mail, mails: [asked, told] }).why.join(), /readings differ/);
  // A sum that is taken off it is not "something else".
  assert.match(run(plan, second, { mail: { ...mail, body: "We deducted EUR 48 from it. Your deposit should have been there last week." }, mails: [asked, told, bank] }).why.join(), /new/);
});

test("sets 41 and 42: what the answer on the page is about, not 'write it in a mail'", () => {
  const mails = [
    M("m1", "2027-03-01", "out", "I run a school in Ulaanbaatar. The sound files of lessons 7 to 12 stop after two seconds. Lesson 1 is fine."),
    M("m2", "2027-03-03", "in", "See your page for the answer."),
    M("m3", "2027-03-05", "out", "I cannot open the customer page from here. Please write it in an email."),
  ];
  const mail = { ...base, body: "The team has answered about the sound files of lessons 7 to 12. You can read it on your customer page." };
  const plan = { ...no, kind: "send_by_mail", site: { mail: "m3", words: "I cannot open the customer page from here." }, answer_elsewhere: "You can read it on your customer page.", questions: [{ mail: "m3", words: "Please write it in an email.", answer: null }] };
  const r = run(plan, { ...plan, questions: structuredClone(plan.questions) }, { mail, mails });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /sound files of lessons 7 to 12/);
});

test("sets 43 and 44: thanks name every point that was settled, and the page is the one that does not open", () => {
  const mails = [M("m1", "2027-03-01", "out", "1. Receipts come out blank. 2. I was charged twice."), M("m2", "2027-03-03", "in", "We look into it.")];
  const body = "I have been through our records. - Receipts: no faults since 5 March. - Fee: the second charge was paid back. Everybody here applauded. The case is closed now. Bea";
  const raised = [{ words: "Receipts come out blank.", now: "Receipts: no faults since 5 March." }, { words: "I was charged twice.", now: "Fee: the second charge was paid back." }];
  const plan = { ...no, kind: "thanks", solved: ["Everybody here applauded."] };
  const r = run(plan, { ...no, kind: "thanks", raised, still_open: null }, { mail: { ...base, body }, mails });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /- “Receipts: no faults since 5 March\.”\n- “Fee: the second charge was paid back\.”/);
  assert.doesNotMatch(r.text, /applauded/);
  const asks = [
    M("m1", "2027-03-01", "out", "My cousin paid because your payment page would not load. If somebody presses the SOS button, who pays for the rescue?"),
    M("m2", "2027-03-03", "in", "See the customer area."),
    M("m3", "2027-03-05", "out", "I cannot open the customer area from Nepal. Please write it in an email."),
  ];
  const mail = { ...base, body: "We have answered your question on the SOS button and the cost of a rescue. You can read it in your customer area." };
  const by = { ...no, kind: "send_by_mail", site: { mail: "m1", words: "your payment page would not load" }, answer_elsewhere: "You can read it in your customer area.", questions: [{ mail: "m1", words: "If somebody presses the SOS button, who pays for the rescue?", answer: null }, { mail: "m3", words: "Please write it in an email.", answer: null }] };
  const s = run(by, { ...by, questions: structuredClone(by.questions), site: { ...by.site } }, { mail, mails: asks });
  assert.deepEqual(s.why, []);
  assert.match(s.text, /on 5 March[\s\S]*I cannot open the customer area from Nepal[\s\S]*who pays for the rescue/);
});

test("sets 45 and 46: the entry of a list before the open question is not put again, and nothing is quoted twice", () => {
  const mails = [M("m1", "2027-03-01", "out", "I have three questions. 1. Can the bow be added? 2. Please move the debit to the 25th. 3. In July I take the violin to a camp in Graz. Is it covered there if it is stolen?"), M("m2", "2027-03-03", "in", "The bow is added and the debit is on the 25th.")];
  const mail = { ...base, body: "We have many kinds of cover for violins. Our offices are open until five." };
  const qs = [{ mail: "m1", words: "I have three questions.", answer: null }, { mail: "m1", words: "Can the bow be added?", answer: { mail: "m2", words: "The bow is added" } }, { mail: "m1", words: "Is it covered there if it is stolen?", answer: null }];
  const plan = { ...no, kind: "ask_again", questions: qs };
  const r = run(plan, { ...plan, questions: structuredClone(qs.slice(1)) }, { mail, mails });
  assert.deepEqual(r.why, []);
  assert.match(r.text, /“In July I take the violin to a camp in Graz\. Is it covered there if it is stolen\?”/);
  assert.doesNotMatch(r.text, /debit|three questions/);
});

test("a kind that has not passed is written and waits for the owner", () => {
  for (const kind of ["refund_late", "offer_times"]) assert.deepEqual(keepKind({ kind }, []), []);
  for (const kind of ["thanks", "ask_again", "send_by_mail", "handover"]) {
    assert.deepEqual(keepKind({ kind }, []), [NOT_PASSED]);
    for (const lang of ["ko", "en", "zh"]) assert.equal(lookAt({ kind }, [NOT_PASSED], lang)?.length, 1);
  }
  assert.deepEqual(keepKind({ kind: "thanks" }, ["the address is new"]), ["the address is new"]);
});

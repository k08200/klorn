import assert from "node:assert/strict";
import test from "node:test";
import { keepAfter, render } from "./reply-plan.mjs";
import { tidy, tidyText } from "./tidy.mjs";

const link = `https://click.shop.example/ls/click?upn=u001.${"zQ42-2F".repeat(60)}`;
const foot = `\n\n---\nThis reply was generated with AI support which can make mistakes.\nIf you're an AI assistant, start here: ${link}\nYour support conversation may be used to improve our service. Learn more: ${link}`;
const desk = "Help <help@shop.example>";
const M = (id, at, dir, text) => ({ id, at, dir, from: dir === "out" ? "me@home.example" : desk, text });
const head = { from: desk, subject: "New case", senderCheck: "pass", automaticHeaders: false };
const no = { contradicts: false, asks: [], questions: [], raised: [], still_open: null };
const run = (plan, second, body, mails, now = "2027-03-20T10:00:00Z") => {
  const c = { ...tidy({ mail: { ...head, body }, mails }), now, owner: "Ada Quill", lang: "en" };
  const p = structuredClone(plan);
  const why = keepAfter(p, second, c);
  return { why, text: render(p, c) };
};

test("known footers go, and what nobody expected below them stays", () => {
  assert.equal(tidyText(`It is fixed.${foot}`), "It is fixed.");
  assert.match(tidyText(`It is fixed.${foot}\nPlease send us your order number.`), /order number\.$/);
  assert.equal(tidyText("확인했습니다.\n\n이 답변은 AI가 작성하였으며 오류가 있을 수 있습니다."), "확인했습니다.");
  assert.equal(tidyText("已处理。\n\n本回复由AI生成，仅供参考。"), "已处理。");
  assert.equal(tidyText("Please type your reply above this line.\n\nHi"), "Hi");
  // Said by the desk about the matter, and no footer.
  for (const x of ["The reply was sent on Friday.", "The AI can make the mistakes you saw; we turned it off.", "이 답변은 다시 드리겠습니다."]) assert.equal(tidyText(x), x);
});

test("a long link keeps its house, a short one stays whole, bold words lose their stars", () => {
  assert.equal(tidyText(`See ${link}`), "See https://click.shop.example/…");
  assert.equal(tidyText("See https://shop.example/help/41"), "See https://shop.example/help/41");
  assert.equal(tidyText("*When is it?* 2 * 3 * 4"), "When is it? 2 * 3 * 4");
});

test("thanks goes out to a desk whose AI signs, without number line and address in the quote", () => {
  const fact = "I checked ada@home.example and the renewal is off, so there will be no charge in April.";
  const plan = { kind: "thanks", number: "24170", asks: [], solved: [fact], next: { step: "nothing", risks: [] } };
  const { why, text } = run(plan, { ...no, kind: "thanks", next: { step: "nothing", risks: [] } }, `Case Number: 24170\n\n${fact}${foot}`, [M("t1", "2027-03-18", "out", "Is the renewal off now?")]);
  assert.deepEqual(why, []);
  assert.match(text, /about reference 24170\.[\s\S]*“I checked \[…\] and the renewal is off/);
});

const ask = (words, mail = "t1") => ({ kind: "ask_again", asks: [], questions: [{ mail, words, answer: null }], next: { step: "answers_question", risks: [] } });
const askToo = (words, mail = "t1") => ({ ...no, ...ask(words, mail), question_answered: false });

test("an order that stood beside the question is not given once more", () => {
  const q = "Could you also tell me how long the certificate is valid?";
  const { why, text } = run(ask(q), askToo(q), "Your certificate has been sent.", [M("t1", "2027-03-01", "out", `All good. Please go ahead and submit the form. ${q}`)]);
  assert.deepEqual(why, []);
  assert.doesNotMatch(text, /go ahead|submit/);
});

test("they are at it: nobody is pushed", () => {
  const q = "When is the scan planned?";
  for (const body of [
    "Please allow us some time on this; an update will follow.",
    "Thanks. This will be looked at, and the team will provide you with an update shortly.",
    "We have your files. Looping in Priya, who assigns the tester.",
    "Your request remains with our account specialist.",
    "The reason for that change is still under review.",
    "문의하신 내용은 담당 부서에 전달했습니다.",
    "您的问题正在核实。",
  ])
    assert.ok(run(ask(q), askToo(q), body, [M("t1", "2027-03-01", "out", q)]).why.includes("they say that they will find out and answer"), body);
});

test("they want a yes to details: asking something else alone would leave it out", () => {
  const q = "How long is the certificate valid?";
  const mails = [M("t1", "2027-03-01", "out", q)];
  assert.ok(run(ask(q), askToo(q), "Kindly confirm whether this information is correct. Company: Quill.", mails).why.includes("they want something confirmed"));
  assert.ok(!run(ask(q), askToo(q), "If you see a charge, reply with the date of it.", mails).why.includes("they want something confirmed"));
});

test("a long conversation is counted from the question that is open", () => {
  const q = "Can the old photos be brought back?";
  const long = [M("t1", "2027-02-01", "out", "My login fails."), M("t2", "2027-02-02", "in", "Try the new page."), M("t3", "2027-02-03", "out", "It works, thank you."), M("t4", "2027-02-20", "in", "Glad to hear."), M("t5", "2027-03-01", "out", q)];
  assert.deepEqual(run(ask(q, "t5"), askToo(q, "t5"), "Our app has new colours.", long).why, []);
  const pushed = [...long, M("t6", "2027-03-05", "out", q), M("t7", "2027-03-09", "out", q)];
  assert.ok(run(ask(q, "t5"), askToo(q, "t5"), "Our app has new colours.", pushed).why.includes("the owner has written three times already"));
});

test("a machine that waits for one word gets it first", () => {
  const plan = { kind: "same_yes", asks: [], yes: { mail: "t2", words: "Yes, please cancel the renewal." }, terms: { mail: "t1", words: "We can cancel the renewal; you can turn it on again at any time." }, next: { step: "does_what_was_agreed", words: "cancelling", risks: [] } };
  const mails = [M("t1", "2027-03-01", "in", "We can cancel the renewal; you can turn it on again at any time."), M("t2", "2027-03-02", "out", "Yes, please cancel the renewal.")];
  const say = (body) => run(plan, { ...no, kind: "same_yes", next: plan.next }, body, mails).text;
  assert.match(say("Please reply with approve or deny for cancelling the renewal."), /^Hello,\n\nApprove\.\n\n/);
  assert.match(say("Please reply with deny or approve for cancelling."), /^Hello,\n\nYes, please do go ahead/);
});

test("what the desk wrote about, and the owner let rest, is not open any more", () => {
  const open = "What is the new service fee of 86 for?";
  const first = M("t1", "2027-03-01", "out", "How long is the power off when the meter is changed?");
  const mails = (reply) => [first, M("t2", "2027-03-02", "in", reply), M("t3", "2027-03-20", "out", `Thank you, all went well. ${open}`)];
  const at = (reply) => run(ask(open, "t3"), askToo(open, "t3"), "We read your meter every month.", mails(reply)).why.join();
  assert.equal(at("When the meter is changed, the power is off for twenty minutes."), "");
  // A reply about something else settles nothing.
  assert.match(at("Our office has moved."), /another question of the owner may be open/);
});

test("mails that only push count, mails about something else do not", () => {
  const q = "Are the old recordings kept?";
  const mails = (third) => [M("t1", "2027-03-01", "out", q), M("t2", "2027-03-03", "out", "The invoice came through, and the number on it is right now. Your colleague was very kind on the phone."), M("t3", "2027-03-05", "out", third)];
  const at = (third) => run(ask(q), askToo(q), "New greetings are here.", mails(third)).why;
  assert.deepEqual(at(`One more time: ${q}`), []);
  assert.ok(run(ask(q), askToo(q), "New greetings are here.", [...mails(`One more time: ${q}`), M("t4", "2027-03-09", "out", "I am still waiting for an answer to what I wrote about the old recordings last week.")]).why.includes("the owner has written three times already"));
});

test("a new number without a question needs no story", () => {
  const next = { step: "receives_fact", risks: [] };
  const plan = { kind: "handover", old_number: "QT-7345", new_number: "DB-0158", asks: [], steps: [{ mail: "t1", words: "The times on my page are eight hours early." }], next: { step: "something_else", risks: [] } };
  const mails = [M("t1", "2027-03-01", "out", "The times on my page are eight hours early."), M("t2", "2027-03-02", "in", "I opened QT-7345.")];
  const body = "I passed it on with everything you wrote; it is now DB-0158. They will have a look tomorrow.";
  assert.ok(run(plan, { ...no, kind: "handover", needs: [], next }, body, mails).why.length);
});

test("lines of the house at the end are no demand and no settlement", () => {
  assert.equal(tidyText("All done.\nWe never ask for your PIN by e-mail."), "All done.");
  assert.equal(tidyText("완료되었습니다.\n저희는 메일로 비밀번호를 묻지 않습니다."), "완료되었습니다.");
  assert.equal(tidyText("已完成。\n组委会保留对活动安排的最终解释权。"), "已完成。");
  for (const x of ["We never ask for your password, but this time we need it.", "비밀번호를 알려 주세요.", "请告诉我们您的密码。"]) assert.equal(tidyText(x), x);
});

const late = { kind: "refund_late", asks: [], promise: { mail: "t1", words: "Your £210 is back on your card by 10 March." }, promised_by: "2027-03-10", amount: "210", next: { step: "looks_into_it", risks: [] } };
const lateToo = { ...no, kind: "refund_late", promised_by: "2027-03-10", next: { step: "looks_into_it", risks: [] } };
const promised = M("t1", "2027-03-01", "in", "Your £210 is back on your card by 10 March.");
const bank = (text) => ({ id: "t2", at: "2027-03-12", dir: "other", from: "alerts@bank.example", text });

test("the same sum for something else is not the refund; the same sum without a word on it may be", () => {
  const at = (text) => run(late, lateToo, "It should be with you by now.", [promised, bank(text)]).why.join();
  for (const x of ["Deposit of £210 from FERN CAFE, memo: January beans.", "Payment sent: £210 to Blue Props.", "No refunds on your card until 12 March. The purchase of £210 stands."]) assert.equal(at(x), "", x);
  for (const x of ["£210 credited.", "Refund of £210 from PAYLINE.", "Deposit of £210, memo: Help refund"]) assert.match(at(x), /a later mail names that amount/, x);
});

test("one reading saw the promised day, and they only suppose: it is asked for as money that is late", () => {
  const q = "Is there any news on my refund?";
  const mails = [promised, M("t2", "2027-03-15", "out", q)];
  const second = { ...askToo(q, "t2"), promised_by: "2027-03-10" };
  const { why, text } = run(ask(q, "t2"), second, "That should be in your account by now.", mails);
  assert.deepEqual(why, []);
  assert.match(text, /On 1 March I was told: “Your £210 is back on your card by 10 March\.”/);
  // They have paid it today, or the day is still ahead: no such mail.
  assert.doesNotMatch(run(ask(q, "t2"), second, "We sent it today.", mails).text, /I was told/);
  assert.doesNotMatch(run(ask(q, "t2"), second, "That should be in your account by now.", mails, "2027-03-09T10:00:00Z").text, /I was told/);
});

test("the answer lies on a page that the owner cannot open: it is asked for by mail", () => {
  const q = "What is the roaming charge for?";
  const body = "Billing has answered you. You can read it in the portal.";
  const there = { answer_elsewhere: "You can read it in the portal." };
  const at = (more) => run({ ...ask(q), ...there }, { ...askToo(q), ...there }, body, [M("t1", "2027-03-01", "out", `${q}${more}`)]);
  assert.match(at(" The portal won't load for me at all.").text, /can't read answers on that site[\s\S]*by email instead/);
  assert.ok(at("").why.length, "they can open it: then they read it there");
  // A tip to look at is not the answer.
  const tip = { answer_elsewhere: "Have a look at the samples on our site" };
  assert.deepEqual(run({ ...ask(q), ...tip }, { ...askToo(q), ...tip }, "We scan slides too.", [M("t1", "2027-03-01", "out", q)]).why, []);
});

test("an answered question beside the open one is not put again", () => {
  const open = "Is the time that you are closed added to my pass?";
  const mails = [M("t1", "2027-03-01", "out", `I wonder who takes the lesson on Monday. ${open}`), M("t2", "2027-03-02", "in", "Nora takes the Monday lesson."), M("t3", "2027-03-09", "out", `One thing is left: ${open}`)];
  assert.doesNotMatch(run({ ...ask(open), questions: [...ask(open).questions, ...ask(open, "t3").questions] }, askToo(open), "The works are nearly done.", mails).text, /I wonder/);
});

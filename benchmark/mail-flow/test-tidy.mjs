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

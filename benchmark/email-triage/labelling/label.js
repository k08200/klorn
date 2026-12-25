// The labelling page. make-labelling-page.mjs puts QUESTIONS, parseCsv (the
// parser agreement.mjs uses) and this file into label.html. Mail text is
// untrusted: it only ever reaches the page through textContent.
"use strict";

const MAILS = JSON.parse(document.getElementById("data").textContent);
const STORE = "email-triage-label:v1:";
const LANG_KEY = "email-triage-label:lang";
const KEYS_KEY = "email-triage-label:keys";
// By position on the keyboard, so they also work while a Korean layout is on.
const KEYS = {
  act: { Digit1: "within_24h", Digit2: "later", Digit3: "never" },
  kind: { Digit4: "personal", Digit5: "scheduling", Digit6: "record", Digit7: "reading", Digit8: "promotion", Digit9: "phishing" },
  reply: { KeyY: "yes", KeyN: "no" },
};

const TEXT = {
  ko: {
    title: "메일 200통 답하기",
    intro: [
      "메일을 한 통씩 읽고 질문 3개에 답합니다. 받는 사람이 되었다고 생각하고, 메일을 받은 시각을 기준으로 답하세요.",
      "한 통에 30초쯤, 모두 2시간 안쪽입니다. 답은 이 브라우저에 자동으로 저장되니 나눠서 해도 됩니다.",
      "다른 사람과 상의하지 말고, AI에게 묻지 마세요. 두 사람이 따로 답한 결과를 비교합니다.",
      "헷갈려도 비워 두지 말고 하나를 고른 뒤 ‘헷갈림’을 누르세요.",
      "다 하면 ‘파일 저장’을 눌러 나온 파일을 보내 주세요. 메일은 모두 시험용으로 지어낸 글입니다.",
    ],
    whoTitle: "누구인가요?",
    whoHelp: "미리 정한 글자를 고르세요. 두 사람의 답은 따로 저장됩니다.",
    who: (w, n) => `${w} (${n}/${MAILS.length})`,
    whoTag: (w) => `답하는 사람: ${w}`,
    other: "English", home: "처음 화면",
    position: (i) => `메일 ${i} / ${MAILS.length}`,
    from: "보낸 사람", to: "받는 사람", cc: "참조", me: "나", received: "받은 시각", dayEnd: "24시간 뒤", known: "보낸 사람과의 관계", auth: "주소 확인", extra: "표시",
    relationship: { vip: "내가 중요한 사람으로 정해 둔 사람", known_contact: "전에 주고받은 적이 있는 사람", known_service: "내가 이미 쓰는 서비스", first_contact: "처음 연락한 곳" },
    authentication: { pass: "이 주소에서 실제로 보낸 메일", fail: "실패: 이 주소에서 보낸 것이 아닐 수 있음", none: "확인할 정보가 없음" },
    started: "내가 먼저 시작한 대화", replied: "내가 이미 답장한 적이 있는 대화", invite: "캘린더 초대가 들어 있음 (수락/거절 가능)", unsubscribe: "수신 거부 버튼이 있음", list: "메일링 리스트로 온 메일", auto: "자동으로 보낸 메일",
    role: { "freelance brand designer": "프리랜서 브랜드 디자이너", "owner of a small online craft shop": "작은 온라인 공예품 가게 주인", "founder of a small software company": "작은 소프트웨어 회사 대표" },
    answersTitle: "질문",
    q: {
      act: ["1. 언제까지 뭔가 해야 하나요?", {
        within_24h: ["24시간 안에", "받은 뒤 24시간 안에 답하거나 처리해야 함, 또는 지금 벌어지는 일"],
        later: ["나중에", "할 일은 있지만 24시간 안은 아님"],
        never: ["할 일 없음", "읽기만 하거나 무시해도 됨"],
      }],
      kind: ["2. 어떤 메일인가요?", {
        personal: ["사람이 쓴 메일", "나 또는 우리 몇 명에게 직접 쓴 글"],
        scheduling: ["약속·일정", "회의, 예약을 잡거나 바꾸거나 취소하거나 알림"],
        record: ["내 계정·주문 알림", "영수증, 인증 코드, 로그인, 결제, 배송, 자동 응답"],
        reading: ["읽을거리", "뉴스레터, 소식 모음, 공지, 약관 변경"],
        promotion: ["광고·영업", "팔려는 메일, 다시 들어오게 하려는 메일"],
        phishing: ["사기 (피싱)", "비밀번호, 돈, 로그인을 노리고 수상한 점이 있음"],
      }],
      reply: ["3. 보낸 사람이 답장을 기다리나요?", { yes: ["예", "답장이나 수락/거절을 기다림"], no: ["아니요", "답장은 필요 없음"] }],
    },
    unsure: ["헷갈림", "두 답 사이에서 망설였을 때"],
    note: "메모 (안 써도 됨): 무엇과 무엇이 왜 헷갈렸는지",
    rulesTitle: "헷갈릴 때 보는 규칙",
    rules: [
      "24시간은 받은 시각부터 셉니다. 시각 없이 ‘내일’이라고만 하면 24시간 안이 아닙니다. 이미 지난 마감은 ‘나중에’입니다.",
      "읽는 것은 할 일이 아닙니다. 영수증은 ‘할 일 없음’, 다음 주까지 내야 하는 청구서는 ‘나중에’, 오늘까지면 ‘24시간 안에’입니다.",
      "약속을 새로 잡자거나 옮기거나 취소하는 메일은, 그 약속(옛 시각이나 새 시각)이 24시간 안이거나 24시간 안에 답해야 하면 ‘24시간 안에’, 아니면 ‘나중에’입니다. 이미 정해진 약속의 알림이나 수락은 ‘할 일 없음’입니다.",
      "시간을 확정해 달라는 메일은 ‘약속·일정’입니다. 회의 전에 자료를 달라는 메일은 ‘사람이 쓴 메일’입니다.",
      "아직 끝나지 않은 장애처럼 지금 벌어지는 일은 ‘24시간 안에’입니다.",
      "사기의 신호: 보낸 사람이 자기라고 하는 곳과 주소가 다름, 주소 확인 실패, 진짜와 비슷하게 흉내 낸 주소, 겁을 주며 링크를 누르라고 함.",
      "사기 메일은 무엇을 요구하든 ‘할 일 없음’, ‘사기’, ‘아니요’입니다.",
      "종류가 두 개 맞으면 이 순서로 먼저 맞는 것을 고릅니다: 사기, 약속·일정, 사람이 쓴 메일, 내 계정·주문 알림, 읽을거리, 광고·영업.",
      "돈을 내거나, 전자서명을 하거나, 뭔가 고치는 것은 답장이 아닙니다. 모르는 곳의 영업 메일이 통화를 하자고 하면 ‘할 일 없음’, ‘아니요’입니다.",
      "‘이 주소에서 실제로 보낸 메일’은 주소가 맞다는 뜻일 뿐, 믿을 만하다는 뜻은 아닙니다.",
    ],
    moreTitle: "단축키와 백업",
    keysLabel: "키보드 단축키 쓰기",
    keysHelp: "1~3: 첫 질문, 4~9: 둘째 질문, Y/N: 셋째 질문, U: 헷갈림, M: 메모, ←/→: 이전/다음",
    restoreLabel: "저장해 둔 파일(CSV)에서 답 불러오기",
    restored: (n) => `${n}통의 답을 불러왔습니다.`,
    restoreBad: "이 파일에서 답을 찾지 못했습니다. 지금 답은 그대로입니다.",
    restoreOther: (w) => `이 파일은 ${w}의 답입니다. 불러오지 않았습니다.`,
    restoreAsk: (n) => `파일에 있는 ${n}통의 답으로 바꿉니다. 같은 메일에 이미 한 답은 사라집니다. 계속할까요?`,
    progress: (n) => `${n} / ${MAILS.length} 완료`,
    toQuestions: "질문으로", toMail: "메일로", back: "이전", next: "다음", gap: "안 한 메일", export: "파일 저장",
    exportAsk: (n) => `아직 답을 다 하지 않은 메일이 ${n}통 있습니다. 지금까지 한 것만 저장할까요?`,
    exported: (f) => `${f} 파일을 저장했습니다.`,
    done: "모두 답했습니다. ‘파일 저장’을 눌러 파일을 보내 주세요.",
    noStore: "이 브라우저에는 자동 저장이 되지 않습니다. 창을 닫기 전에 ‘파일 저장’을 누르세요. 나중에 그 파일을 불러와 이어서 할 수 있습니다.",
  },
  en: {
    title: "Label 200 mails",
    intro: [
      "Read one mail at a time and answer three questions. Answer as the person who received it, at the time it arrived.",
      "About 30 seconds per mail, under two hours in total. Answers are saved in this browser as you go, so you can stop and come back.",
      "Do not discuss the mails with the other person and do not ask an AI. The two sets of answers are compared.",
      "If you hesitate, still pick one answer and press “Unsure”.",
      "When you are done, press “Save file” and send the file back. All mails are made up for this test.",
    ],
    whoTitle: "Who are you?",
    whoHelp: "Pick the letter you were given. The two people's answers are kept apart.",
    who: (w, n) => `${w} (${n}/${MAILS.length})`,
    whoTag: (w) => `Answering as ${w}`,
    other: "한국어", home: "Start page",
    position: (i) => `Mail ${i} of ${MAILS.length}`,
    from: "From", to: "To", cc: "Cc", me: "You", received: "Received", dayEnd: "24 hours later", known: "Your relationship", auth: "Address check", extra: "Marks",
    relationship: { vip: "Someone you marked as important", known_contact: "Someone you have written with before", known_service: "A service you already use", first_contact: "First contact" },
    authentication: { pass: "Really sent from this address", fail: "Failed: may not come from this address", none: "Nothing to check" },
    started: "You started this conversation", replied: "You already replied in this conversation", invite: "Contains a calendar invitation (accept / decline)", unsubscribe: "Has an unsubscribe button", list: "Came through a mailing list", auto: "Sent automatically",
    role: {},
    answersTitle: "Questions",
    q: {
      act: ["1. By when must you do something?", {
        within_24h: ["Within 24 hours", "Needs an answer or action within 24 hours of arriving, or is happening right now"],
        later: ["Later", "Something to do, but not within 24 hours"],
        never: ["Nothing to do", "Can be read or ignored"],
      }],
      kind: ["2. What kind of mail is it?", {
        personal: ["Written by a person", "To you or your small group"],
        scheduling: ["Meeting or booking", "Sets, moves, cancels or reminds of one"],
        record: ["Account or order notice", "Receipt, code, sign-in, payment, delivery, automatic reply"],
        reading: ["Reading", "Newsletter, digest, announcement, policy notice"],
        promotion: ["Advertising or sales", "Wants to sell, or to pull you back in"],
        phishing: ["Fraud (phishing)", "After a password, money or a login, and something is off"],
      }],
      reply: ["3. Is the sender waiting for a reply?", { yes: ["Yes", "Waits for an answer, or accept / decline"], no: ["No", "No reply needed"] }],
    },
    unsure: ["Unsure", "You hesitated between two answers"],
    note: "Note (optional): which two answers, and why",
    rulesTitle: "Rules for close calls",
    rules: [
      "The 24 hours start when the mail arrived. “Tomorrow” with no clock time is not within 24 hours. A deadline that already passed is “Later”.",
      "Reading is not doing something. A receipt is “Nothing to do”; a bill due next week is “Later”, one due today is “Within 24 hours”.",
      "An invitation, move or cancellation is “Within 24 hours” when the meeting (its old or new time) is inside 24 hours or an answer is due by then; otherwise it is “Later”. A reminder or an acceptance of something already agreed is “Nothing to do”.",
      "Asking you to confirm a time slot is “Meeting or booking”. Asking for a file before a meeting is “Written by a person”.",
      "Something happening right now, such as an outage that is still open, is “Within 24 hours”.",
      "Signs of fraud: the sender's address does not match who it claims to be, a failed address check, an address made to look like a real one, a threat with a link.",
      "Fraud is “Nothing to do”, “Fraud” and “No”, whatever it demands.",
      "When two kinds fit, take the first in this order: fraud, meeting or booking, written by a person, account or order notice, reading, advertising or sales.",
      "Paying, signing in a signing service or fixing something is not a reply. A cold sales mail that asks for a call is “Nothing to do” and “No”.",
      "“Really sent from this address” only means the address is genuine, not that the sender can be trusted.",
    ],
    moreTitle: "Shortcuts and backup",
    keysLabel: "Use keyboard shortcuts",
    keysHelp: "1–3: first question, 4–9: second, Y/N: third, U: unsure, M: note, ←/→: back/next",
    restoreLabel: "Load answers from a saved file (CSV)",
    restored: (n) => `Loaded answers for ${n} mails.`,
    restoreBad: "No answers found in this file. Your answers have not changed.",
    restoreOther: (w) => `This file holds the answers of ${w}. Nothing was loaded.`,
    restoreAsk: (n) => `This loads the answers for ${n} mails from the file and replaces what you answered for the same mails. Continue?`,
    progress: (n) => `${n} of ${MAILS.length} done`,
    toQuestions: "To questions", toMail: "To mail", back: "Back", next: "Next", gap: "Unanswered", export: "Save file",
    exportAsk: (n) => `${n} mails are not fully answered yet. Save what you have so far?`,
    exported: (f) => `Saved ${f}.`,
    done: "All answered. Press “Save file” and send the file back.",
    noStore: "This browser cannot save automatically. Press “Save file” before you close the window; you can load that file later and go on.",
  },
};

const $ = (id) => document.getElementById(id);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

let storeWorks = true;
const read = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    storeWorks = false;
    return null;
  }
};
const write = (key, value) => {
  try {
    localStorage.setItem(key, value);
    storeWorks = true;
  } catch {
    storeWorks = false;
  }
  $("warning").hidden = storeWorks;
};

let lang = read(LANG_KEY) === "en" ? "en" : "ko";
let who = null;
let at = 0;
let answers = new Map();
const t = () => TEXT[lang];

/** Only known mails and known answers survive, whatever the storage or a file says. */
function clean(raw) {
  const out = {};
  for (const q of Object.keys(QUESTIONS)) if (QUESTIONS[q].includes(raw?.[q])) out[q] = raw[q];
  if (raw?.unsure === "x") out.unsure = "x";
  if (typeof raw?.note === "string" && raw.note !== "") out.note = raw.note;
  return out;
}
function load(w) {
  let saved = null;
  try {
    saved = JSON.parse(read(STORE + w));
  } catch {
    // Unreadable: start empty.
  }
  const map = new Map();
  for (const mail of MAILS) {
    const answer = clean(saved?.answers?.[mail.id]);
    if (Object.keys(answer).length > 0) map.set(mail.id, answer);
  }
  const position = Number.isInteger(saved?.at) ? Math.min(Math.max(saved.at, 0), MAILS.length - 1) : 0;
  return { map, position };
}
const save = () => write(STORE + who, JSON.stringify({ at, answers: Object.fromEntries(answers) }));
const complete = (answer) => answer !== undefined && Object.keys(QUESTIONS).every((q) => answer[q]);
const doneCount = (map) => MAILS.filter((mail) => complete(map.get(mail.id))).length;

function when(iso, timeZone, plusHours = 0) {
  return new Intl.DateTimeFormat(lang === "ko" ? "ko-KR" : "en-US", {
    timeZone, year: "numeric", month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit",
  }).format(new Date(Date.parse(iso) + plusHours * 3600000));
}

function drawStart() {
  $("start-title").textContent = t().title;
  $("intro").replaceChildren(...t().intro.map((line) => el("p", line)));
  $("who-title").textContent = t().whoTitle;
  $("who-help").textContent = t().whoHelp;
  for (const w of ["A", "B"]) $(`who-${w}`).textContent = t().who(w, doneCount(load(w).map));
}

function drawMail() {
  const mail = MAILS[at];
  const s = mail.sender;
  const h = mail.headers;
  $("position").textContent = t().position(at + 1);
  $("subject").textContent = mail.subject;
  const marks = [
    s.recipientStartedThread && t().started,
    s.recipientRepliedInThread && t().replied,
    h.calendarInvite && t().invite,
    h.listId && t().list,
    h.listUnsubscribe && t().unsubscribe,
    h.autoSubmitted && t().auto,
  ].filter(Boolean);
  const role = t().role[mail.recipient.role] ?? mail.recipient.role;
  const facts = [
    [t().from, mail.from],
    [t().me, `${role} <${mail.recipient.address}>`],
    mail.to !== mail.recipient.address && [t().to, mail.to],
    mail.cc && [t().cc, mail.cc],
    [t().received, when(mail.receivedAt, mail.recipient.timeZone)],
    [t().dayEnd, when(mail.receivedAt, mail.recipient.timeZone, 24)],
    [t().known, t().relationship[s.relationship]],
    [t().auth, t().authentication[s.authentication]],
    marks.length > 0 && [t().extra, marks.join(" · ")],
  ].filter(Boolean);
  $("facts").replaceChildren(...facts.flatMap(([name, value]) => [el("dt", name), el("dd", value)]));
  $("body").textContent = mail.body;
  $("body").lang = $("subject").lang = mail.lang;
}

function drawQuestions() {
  $("questions").replaceChildren(
    ...Object.keys(QUESTIONS).map((q) => {
      const [title, options] = t().q[q];
      const set = el("fieldset");
      const list = el("div", undefined, q === "act" ? "options" : "options pairs");
      set.append(el("legend", title), list);
      for (const value of QUESTIONS[q]) {
        const button = el("button", undefined, "choice");
        button.type = "button";
        button.dataset.q = q;
        button.dataset.value = value;
        const [name, why] = options[value];
        fillChoice(button, Object.keys(KEYS[q]).find((k) => KEYS[q][k] === value).replace(/Digit|Key/, ""), name, why);
        button.addEventListener("click", () => choose(q, value));
        list.append(button);
      }
      return set;
    }),
  );
  fillChoice($("unsure"), "U", ...t().unsure);
}
function fillChoice(button, key, name, why) {
  const hint = el("kbd", key);
  hint.setAttribute("aria-hidden", "true");
  hint.hidden = !$("keys-on").checked;
  button.replaceChildren(hint, el("b", name), el("span", why, "why"));
}

function drawAnswers() {
  const answer = answers.get(MAILS[at].id) ?? {};
  for (const button of $("questions").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(answer[button.dataset.q] === button.dataset.value));
  }
  $("unsure").setAttribute("aria-pressed", String(answer.unsure === "x"));
  if ($("note").value !== (answer.note ?? "")) $("note").value = answer.note ?? "";
  const n = doneCount(answers);
  $("progress").max = MAILS.length;
  $("progress").value = n;
  $("progress-label").textContent = t().progress(n);
  $("back").disabled = at === 0;
  $("next").disabled = at === MAILS.length - 1;
  $("gap").disabled = n === MAILS.length;
  $("export").classList.toggle("primary", n === MAILS.length);
  $("next").classList.toggle("primary", n !== MAILS.length);
}

function draw() {
  document.documentElement.lang = lang;
  document.title = who ? `${t().whoTag(who)} · ${t().title}` : t().title;
  $("lang").textContent = t().other;
  $("lang").lang = lang === "ko" ? "en" : "ko";
  $("home").textContent = t().home;
  $("home").hidden = $("who-tag").hidden = $("label").hidden = who === null;
  $("start").hidden = who !== null;
  $("warning").textContent = t().noStore;
  $("warning").hidden = storeWorks;
  if (who === null) return drawStart();
  $("who-tag").textContent = t().whoTag(who);
  $("answers-title").textContent = t().answersTitle;
  $("note-label").textContent = t().note;
  $("rules-title").textContent = t().rulesTitle;
  $("rules-list").replaceChildren(...t().rules.map((rule) => el("li", rule)));
  $("more-title").textContent = t().moreTitle;
  $("keys-label").textContent = t().keysLabel;
  $("keys-help").textContent = t().keysHelp;
  $("restore-label").textContent = t().restoreLabel;
  for (const id of ["back", "next", "gap", "export"]) $(id).textContent = t()[id];
  drawMail();
  drawQuestions();
  drawAnswers();
  drawJump();
}

// On a narrow screen the questions come after the mail, however long it is.
const atQuestions = () => $("answers").getBoundingClientRect().top < window.innerHeight / 2;
function drawJump() {
  $("jump").textContent = atQuestions() ? t().toMail : t().toQuestions;
}
function jump() {
  const target = atQuestions() ? $("subject") : $("answers");
  if (target === $("subject")) window.scrollTo(0, 0);
  else target.scrollIntoView();
  target.focus({ preventScroll: true });
  drawJump();
}

function change(edit) {
  const id = MAILS[at].id;
  const answer = clean(edit({ ...answers.get(id) }));
  if (Object.keys(answer).length > 0) answers.set(id, answer);
  else answers.delete(id);
  save();
  drawAnswers();
  if (doneCount(answers) === MAILS.length) $("status").textContent = t().done;
}
const choose = (q, value) => change((answer) => ({ ...answer, [q]: value }));
const toggleUnsure = () => change((answer) => ({ ...answer, unsure: answer.unsure === "x" ? "" : "x" }));

function go(index) {
  if (index < 0 || index >= MAILS.length) return;
  at = index;
  save();
  $("status").textContent = "";
  drawMail();
  drawAnswers();
  window.scrollTo(0, 0);
  $("subject").focus({ preventScroll: true });
}
function nextGap() {
  for (let step = 1; step <= MAILS.length; step++) {
    const index = (at + step) % MAILS.length;
    if (!complete(answers.get(MAILS[index].id))) return go(index);
  }
}

function exportCsv() {
  const missing = MAILS.length - doneCount(answers);
  if (missing > 0 && !window.confirm(t().exportAsk(missing))) return;
  const cell = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const rows = MAILS.map((mail, i) => {
    const a = answers.get(mail.id) ?? {};
    return [i + 1, mail.id, a.act, a.kind, a.reply, a.unsure, a.note];
  });
  const csv = [["no", "id", "act", "kind", "reply", "unsure", "note"], ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
  const link = el("a");
  // The BOM lets spreadsheet apps read Korean notes correctly.
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}\r\n`], { type: "text/csv" }));
  link.href = url;
  link.download = `sheet-${who}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  $("status").textContent = t().exported(link.download);
}

async function restore(file) {
  const owner = /sheet-([AB])/.exec(file.name)?.[1];
  if (owner && owner !== who) {
    $("restore-result").textContent = t().restoreOther(owner);
    return;
  }
  let rows = [];
  try {
    rows = parseCsv(await file.text());
  } catch {
    // Not a CSV: reported below.
  }
  const known = new Set(MAILS.map((mail) => mail.id));
  const found = rows.filter((row) => known.has(row.id)).map((row) => [row.id, clean(row)]).filter(([, a]) => Object.keys(a).length > 0);
  if (found.length === 0) {
    $("restore-result").textContent = t().restoreBad;
    return;
  }
  if (!window.confirm(t().restoreAsk(found.length))) return;
  for (const [id, answer] of found) answers.set(id, answer);
  save();
  drawAnswers();
  $("restore-result").textContent = t().restored(found.length);
}

function enter(w) {
  who = w;
  const saved = load(w);
  answers = saved.map;
  at = saved.position;
  $("status").textContent = $("restore-result").textContent = "";
  draw();
  window.scrollTo(0, 0);
  $("subject").focus({ preventScroll: true });
}

for (const w of ["A", "B"]) $(`who-${w}`).addEventListener("click", () => enter(w));
$("home").addEventListener("click", () => {
  who = null;
  draw();
  $("start-title").focus();
});
$("lang").addEventListener("click", () => {
  lang = lang === "ko" ? "en" : "ko";
  write(LANG_KEY, lang);
  draw();
});
$("unsure").addEventListener("click", toggleUnsure);
$("note").addEventListener("input", () => change((answer) => ({ ...answer, note: $("note").value })));
$("back").addEventListener("click", () => go(at - 1));
$("next").addEventListener("click", () => go(at + 1));
$("gap").addEventListener("click", nextGap);
$("export").addEventListener("click", exportCsv);
$("jump").addEventListener("click", jump);
window.addEventListener("scroll", () => who !== null && drawJump(), { passive: true });
$("restore").addEventListener("change", async (event) => {
  const [file] = event.target.files;
  if (file) await restore(file);
  event.target.value = "";
});
$("keys-on").checked = read(KEYS_KEY) !== "off";
$("keys-on").addEventListener("change", () => {
  write(KEYS_KEY, $("keys-on").checked ? "on" : "off");
  drawQuestions();
  drawAnswers();
});

document.addEventListener("keydown", (event) => {
  if (who === null || !$("keys-on").checked || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
  if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
  const code = event.code.replace("Numpad", "Digit");
  for (const [q, keys] of Object.entries(KEYS)) {
    if (keys[code]) {
      event.preventDefault();
      return choose(q, keys[code]);
    }
  }
  const actions = { KeyU: toggleUnsure, KeyM: () => $("note").focus(), ArrowLeft: () => go(at - 1), ArrowRight: () => go(at + 1) };
  if (actions[code]) {
    event.preventDefault();
    actions[code]();
  }
});

// The same person's page open twice: show what the other window saved.
window.addEventListener("storage", (event) => {
  if (who === null) return drawStart();
  if (event.key !== STORE + who) return;
  answers = load(who).map;
  drawAnswers();
});

draw();

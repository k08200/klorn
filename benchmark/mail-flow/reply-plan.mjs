/**
 * Replies sent without the owner, built by code. The model only picks a kind and points at
 * words in the mails; code checks that the words are there and writes the sentences. What
 * cannot be checked is kept for the owner.
 *
 * mails: [{ id, at: "2027-03-04", dir: "out" | "in" | "other", from, text }], oldest first.
 *  out: the owner wrote it in this conversation; in: the desk wrote it; other: another mail
 *  in the owner's mailbox, such as a receipt.
 */
import { appointment, clockIn, dateIn, daysMeant, entriesWith, freeTimes, isZone, toMs, weekdayOf, weekdaysNamed, zoneNamed, placeNamed } from "./calendar.mjs";
import { asksForSomethingFinal, asksForSomethingSecret, caseNumbersIn, signedByAi } from "./send-alone.mjs";

export const KINDS = ["give", "handover", "ask_again", "send_by_mail", "refund_late", "same_yes", "thanks", "offer_times", "confirm_time"];
/** Answered from the calendar, by code (calendar.mjs). The model never sees the calendar. */
const FROM_CALENDAR = ["offer_times", "confirm_time"];

/** Some answers come wrapped once more: {"value": {...}}, or with a part of them as text. */
/**
 * A list that came as a text or an object is a broken answer. One that is missing is not: the model
 * often leaves out what does not belong to the kind.
 */
export const listsHold = (answer, properties) =>
  Object.entries(properties).every(([k, v]) => v.type !== "array" || answer[k] === undefined || answer[k] === null || Array.isArray(answer[k]));

export function unwrap(x) {
  const y = x && typeof x === "object" && x.kind === undefined && x.value?.kind ? x.value : x;
  if (!y || typeof y !== "object") return y;
  const read = (v) => {
    if (typeof v !== "string" || !/^\s*[{[]/.test(v)) return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  };
  return Object.fromEntries(Object.entries(y).map(([k, v]) => [k, read(v)]));
}

/**
 * What the other side does once the reply is there. A reply goes out only when both readings
 * name one harmless step, fitting its kind, in words of the new mail. Everything else, also
 * what nobody thought of, waits for the owner.
 */
export const HARMLESS = {
  give: ["looks_into_it", "puts_it_right_free", "receives_fact", "does_what_was_agreed"],
  handover: ["looks_into_it", "puts_it_right_free", "receives_fact", "does_what_was_agreed"],
  ask_again: ["answers_question"],
  send_by_mail: ["answers_question"],
  refund_late: ["looks_into_it", "answers_question", "receives_fact", "puts_it_right_free"],
  same_yes: ["does_what_was_agreed", "looks_into_it"],
  thanks: ["nothing"],
  offer_times: ["picks_a_time"],
  // A person sends it, and the calendar has said that it stands: the name of the step may slip.
  confirm_time: ["comes_as_agreed", "does_what_was_agreed", "picks_a_time"],
};
export const STEPS = [...new Set(Object.values(HARMLESS).flat()), "something_else"];
/** A closed list: asked for "anything else", a model writes down harmless remarks. */
export const RISKS = ["costs", "new_order", "final", "gives_up", "of_others", "not_sure"];
/** These only put a question that the owner had put, or ask after money that was promised. */
/**
 * Kinds that go without the owner now. The others are written in full and lie ready: on unseen mail
 * they were right in 40 of 67 (HANDOVER.md, "Kind by kind"). Free times passed on sets 37 and 38. A kind is added here when it passes.
 */
export const PASSED_KINDS = ["refund_late", "offer_times"];
export const NOT_PASSED = "this kind has not passed yet";
/** The reasons, and that the kind may not go alone yet when nothing else is in the way. */
export const keepKind = (plan, why) => (why.length || PASSED_KINDS.includes(plan?.kind) ? why : [NOT_PASSED]);
const ONLY_ASKS = ["ask_again", "send_by_mail", "refund_late"];
/**
 * The founder's rule of 2026-12-31: personal data never leave without the owner. A reply that
 * tells the desk something from the mailbox is written, shown and announced, not sent.
 */
/**
 * "Shall we go ahead?", "does Friday stand?": the last word is a person's, always. Things may have
 * changed on the phone since. The reply is written in full, and the owner sends it, changes it first
 * or leaves it. Nothing that a person allows or that the AI learns lifts this.
 */
export const OWNER_CONFIRMS = "it is a last confirmation: the owner looks at the reply and sends it";
export const CONFIRM_KINDS = ["same_yes", "confirm_time"];
/** What the owner can do with a reply that lies ready. */
export const DRAFT_ACTIONS = ["send", "edit", "dismiss"];
/**
 * Doubts that a person clears up with one look. The AI does not send then, but the reply lies ready
 * with the point to look at, which helps more than "please answer it yourself". Everything else
 * (a sender not verified, a new address, a cost, a risk, changed terms, something half solved) has
 * no reply lying ready: there it would lead the owner the wrong way.
 * Nor when one reading sees no reply at all: in six of seven such mails there was nothing to ask.
 */
const LOOK_AT = [
  [/^this kind has not passed yet$/, ["ask_again", "send_by_mail", "handover", "thanks"], { ko: "빠지거나 이미 끝난 내용이 들어 있지 않은지 봐 주세요.", en: "Please see whether something is missing or already settled.", zh: "请看看是否有遗漏，或者写进了已经解决的事。" }],
  [/^a later mail names that amount$/, ["refund_late"], { ko: "같은 금액이 들어온 기록이 있습니다. 이 환불이 맞는지 봐 주세요.", en: "The same amount has come in. Please see whether it is this refund.", zh: "有一笔同样金额的入账，请看看是不是这笔退款。" }],
  [/^nobody says that it can be undone$/, ["same_yes"], { ko: "나중에 바꿀 수 있다는 말이 메일에 없습니다. 되돌리지 못할 수도 있습니다.", en: "The mails do not say that it can be changed later, so there may be no way back.", zh: "邮件里没有说以后可以更改，可能无法撤回。" }],
  [/^another question of the owner may be open too: /, ["ask_again"], { ko: "답을 못 받은 다른 질문이 더 있는지 봐 주세요.", en: "Please see whether another question of yours is still open.", zh: "请看看是否还有别的问题没有得到答复。" }],
  [/^(?:first|second): a risk: costs$/, ["confirm_time"], { ko: "새로 드는 돈이 있는지 봐 주세요.", en: "Please see whether it costs anything new.", zh: "请看看是否会产生新的费用。" }],
  [/^the two readings differ: refund_late, (?:ask_again|none)$/, ["refund_late"], { ko: "이 답이 맞는지 AI가 확신하지 못했습니다.", en: "The AI is not sure that this is the right answer.", zh: "AI 不确定这样回复是否合适。" }],
];
/** What the owner should look at, or null when no reply may lie ready. */
export function lookAt(plan, why, lang) {
  const rest = why.filter((x) => x !== OWNER_CONFIRMS);
  if (!rest.length || rest.length > 2) return null;
  const found = rest.map((x) => LOOK_AT.find(([re, kinds]) => kinds.includes(plan?.kind) && re.test(x)));
  return found.every(Boolean) ? [...new Set(found.map(([, , say]) => say[lang] ?? say.en))] : null;
}
/** The reply is complete, and only the owner's look at it is missing. */
export const liesReady = (why) => why.length === 1 && [OWNER_SENDS, OWNER_CONFIRMS].includes(why[0]);
export const OWNER_SENDS = "it tells them personal data: the owner sends it";
/** Data of a person in a text that only repeats this conversation: also then the owner sends it. */
const PRIVATE_RE =
  /[\w.+-]+@[\w-]+\.[\w.]+|(?<![\w-])(?:\+\d{1,3}[ -]?)?\(?0\d{1,4}\)?[ -]\d{3,4}[ -]\d{3,4}(?![\w-])|(?<!\d)1[3-9]\d{9}(?!\d)|\d{6}-[1-4]\d{6}|\d+동 ?\d+호|[가-힣]+(?:로|길) ?\d+(?:-\d+)?(?:번지|,| |$)|\b\d{1,4} (?:[A-Z][a-z]+ ){1,2}(?:Street|St|Road|Rd|Lane|Avenue|Ave|Drive|Close|Terrace)\b|[\u4e00-\u9fff]{2,}(?:路|街|巷|弄)\d+号|\d+(?:栋|幢|单元)\d*|(?:주민등록|여권|계좌|카드) ?번호 ?[:：]? ?\d|(?:身份证|护照|银行卡|账号)[^。]{0,6}\d{4}/;
export const holdsPersonal = (text) => PRIVATE_RE.test(text);

/** The other kinds are shown in another way: an old yes, a promise or a story, each word for word. */
const NEEDS_WORDS = ["give"];

/** Reasons why a reading does not show that the reply is harmless. */
function notHarmless(name, reading, kind, mail) {
  const out = [];
  const next = reading?.next;
  const fits = ONLY_ASKS.includes(kind) ? STEPS.includes(next?.step) && next.step !== "something_else" : HARMLESS[kind]?.includes(next?.step);
  if (!fits) out.push(`${name}: not shown to be harmless: ${next?.step ?? "nothing named"}`);
  if (!Array.isArray(next?.risks)) out.push(`${name}: the risks are not named`);
  // Doubt alone is weighed over both readings, below.
  const risks = (next?.risks ?? []).filter((x) => x !== "not_sure");
  if (risks.length) out.push(`${name}: a risk: ${risks.join(", ")}`);
  return out;
}

/** Any sign of a request or a question to the owner, however polite. */
const REQUESTS_RE = /[?？]|\b(?:please|kindly|could|can|would|send|reply|tell|let (?:me|us) know|confirm|need|require|provide|share|missing|which|what)\b|주세요|주시|주십|부탁|바랍|바라|필요|알려|보내|여쭤|여쭙|확인해|请|麻烦|劳烦|告诉|告知|提供|发给|发一|回复|确认|需要|缺|哪|什么|吗/i;

/** They say that they will find it out and write: asking again now would only push them. */
const WILL_ANSWER_RE =
  /\b(?:i|we)(?:'ll| will| am going to|'m going to| are going to|'re going to)\b[^.?!]*\b(?:ask|check|find out|look into|get back|let you know|drop you|come back to|write (?:to )?you|be in touch|tell you)\b|(?:확인|알아|여쭤|물어)[^.?!]*(?:드릴게|드리겠|답변|연락)|다시 ?(?:연락|답변|안내)(?! ?주[시셔세신])|(?:我|我们|咱)[^。？！]*(?:问|查|核实|确认)[^。？！]*(?:告诉|回复|通知|答复|回您|回你|写信|来信|发邮件|联系您|联系你|给您(?:一?个)?(?:消息|说法|答案|准信))|(?:稍后|尽快|之后)[^。？！]*(?:告诉|回复|答复|通知)|\b(?:will|'ll|going to)\b[^.?!]*\b(?:provide|send|share|give)\b[^.?!]*\b(?:updates?|answer|reply)\b|\b(?:will|'ll) (?:follow up|update you|keep you (?:posted|updated|informed))\b|\b(?:allow|give) us (?:some|a (?:little|bit|few)|a bit of)?\s?(?:more )?(?:time|days?)\b|\b(?:the moment|as soon as|once) (?:i|we) (?:have|get|hear)\b|\blooping in\b|\b(?:still|currently|is|are|'re|i'm|i am) (?:under review|being (?:reviewed|investigated|looked into)|looking into|working (?:on|through|to))\b|\b(?:remains?|is|sits) with (?:our|the|a)\b[^.?!]{0,30}\b(?:specialist|team|department|colleagues?)\b|검토 ?중|확인 ?중|조사 ?중|담당 ?(?:자|팀|부서)[^.?!]{0,16}(?:전달|넘겨|이관)(?:했|하였|드렸|해 ?두)|(?:正在|还在)(?:核实|处理|调查|查询|审核|跟进)|已(?:转交|转给|反馈给|提交给)/i;
/** "Please confirm whether this is right": an answer that only asks something else would leave it out. */
const CONFIRM_ASKED_RE =
  /\b(?:please|kindly|could you|can you|would you)\b[^.?!]{0,20}(?:\b(?:confirm|verify|review|approve)\b[^.?!]{0,80}\b(?:whether|if|that|correct|accurate|information|details|below|following)\b|\bcheck\b[^.?!]{0,80}\b(?:whether|if|correct|accurate|information|details|below|following)\b)|^(?![^.?!]*\b(?:if|should you|in case)\b)[^.?!]*\b(?:reply|respond) with\b|(?:맞는지|이상 ?없는지|정확한지)[^.?!]{0,14}(?:확인|회신|답변|알려)[^.?!]{0,8}(?:주|부탁|바랍)|(?:请|麻烦)[^。？！]{0,10}(?:确认|核对)[^。？！]{0,24}(?:是否|信息|以下|无误|正确)/i;

/** They say that there will be no other answer. Asking once more helps nobody. */
const REFUSES_RE =
  /\b(?:(?:can(?:no|')t|cannot|unable to|not able to|not (?:permitted|allowed) to|won't|will not) (?:be )?(?:say|tell|share|give|go into|discuss|disclose|provide|comment|pass|add|help|get|(?:any )?further|more)|nothing (?:more|further|else) (?:i|we) can|(?:that|this|it|decision|answer)(?: part)? is final|(?:as much|all|everything) (?:as )?(?:i|we)(?:'m| am| are|'re)? (?:can|may|able|allowed|permitted)|final (?:answer|decision|word|on our side))\b|(?:알려|말씀|안내|공개|답변)[^.?!]{0,10}(?:수 없|수가 없|어렵|어려|불가)|더 이상[^.?!]*(?:없|어렵|불가)|최종 (?:답변|결정|입장)|(?:无法|不能|不便|没法|不方便)(?:再)?(?:透露|告知|提供|告诉|说明|答复|回答|多说)|最终(?:答复|决定|结论)/i;

/** Another mail in the mailbox may speak to somebody else of the family or the firm. */
const SPOKEN_TO_RE =
  /([가-힣]{2,4}) ?(?:회원|고객)님|^[\s“\"'(]*([가-힣]{2,4}?) ?님|\b(?:dear|hello|hi)\s+(?:(?:mr|mrs|ms|miss|dr)\.?\s+)?([a-z][a-z'’-]+(?:\s[A-Z][\w'’-]+)?)|^[\s“\"'(]*([\u4e00-\u9fff]{1,4}?)(?:女士|先生|小姐|老师|您好|你好)/gi;
/** A trade or a rank is nobody's name. */
const NOBODY_RE =
  /^(?:고객|회원|선생|담당자?|여러분|사장|대표|기사|원장|작가|간사|팀장|과장|부장|대리|실장|소장|관장|교수|강사|점주|손님|이용자|보호자|customer|member|all|there|sir|madam|team|guest|尊敬的.*|亲爱的.*|客户|顾客|会员|用户)$/i;
/** A number that stands for a person and not for a purchase. */
const PERSONAL_RE =
  /(?:회원|고객|멤버십|포인트|학번|환자|수험) ?(?:번호|카드)|\b(?:member(?:ship)?|customer|loyalty|patient|passenger|student|policy)\b|会员|客户号|学号|病历/i;
export function ofSomebodyElse(source, asked, owner) {
  if (source.dir !== "other" || !owner) return false;
  const parts = [low(owner), ...low(owner).split(/\s+/)].filter((x) => x.length > 1);
  const mine = (x) => parts.some((p) => low(x).includes(p));
  if (mine(source.text)) return false;
  const names = [...source.text.matchAll(SPOKEN_TO_RE)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]).filter((n) => !NOBODY_RE.test(n) && !(cjkIn(n) && n.length === 1 && low(owner).startsWith(n)));
  return names.length > 0 || PERSONAL_RE.test(asked);
}

/** A thing was changed for another one. What an older mail says of it may be over. */
const REPLACED_RE =
  /\b(?:replaced|swapped|new one|got a new|bought a new|switched to|upgraded|moved (?:house|out|to|into)|changed (?:my|our|the))\b|새로 (?:갈|바꾸|바꿨|샀|산 |구입|설치|들였)|(?:교체|이사|변경|개통|이전)(?:했|하였|됐|되었|완료)|바꿨|갈았|옮겼|换了|更换了|已更换|新买|新装|搬(?:了|到|家)|改成了|换成/i;
/** A new part leaves the thing what it was. */
const A_PART_RE = /필터|부품|용지|잉크|배터리|건전지|롤러|고무|벨트|케이블|\b(?:filter|part|paper|ink|battery|roller|belt|cable|bulb|seal|cover)s?\b|滤芯|零件|纸|墨盒|配件|电池|滚轮|皮带|网线|电缆/i;
const TWO_YEARS = 2 * 365 * 86_400_000;
/** The value stands in a mail that is old, or after which something of the kind was replaced. */
export function mayBeOver(source, asked, { mail, mails, now }) {
  if (source.dir === "in") return false;
  if (Date.parse(now) - Date.parse(source.at) > TWO_YEARS) return true;
  // The number of an order stays what it was; the number on a device goes with the device.
  if (!OF_A_THING_RE.test(asked)) return false;
  return mails.slice(mails.indexOf(source) + 1).some((m) => sentences(m.text).some((x) => REPLACED_RE.test(x) && !A_PART_RE.test(x)));
}
const OF_A_THING_RE = /모델|기종|제조|일련|기기|단말|버전|펌웨어|주소|전화|연락처|차대|계량기|\b(?:model|serial|device|version|firmware|address|phone|meter|frame|unit)\b|型号|序列|机身|编码|版本|固件|地址|电话|手机/i;

const flat = (s) =>
  String(s ?? "")
    .replace(/[“”„«»「」『』]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
const low = (s) => flat(s).toLowerCase();
export const holds = (text, words) => low(words).length > 0 && low(text).includes(low(words));

/** A guess in the source may not become a certainty in the reply. */
const DOUBT_RE =
  /\b(?:maybe|perhaps|might|may be|could be|probably|possibly|i think|i guess|not sure|around|roughly|approx\w*|about \d)\b|아마|것 같|일 수도|일지도|확실하지|잘 모르|쯤|대략|정도|可能|也许|大概|好像|应该是|不确定|左右|大约|约(?=\s?\d)/i;
/** "About thirty times" is a round number and no doubt about how it stands. */
const unsureOf = (x) => DOUBT_RE.test(x.replace(/(?<=[\d한두세네번분시간일개명\p{Script=Han}] ?)(?:쯤|정도|左右)|(?:대략|大约|约|\b(?:around|about|roughly|approx\w*)) ?(?=\d|서른|스무|열|마흔|[一二三四五六七八九十百几]|a (?:dozen|hundred)|(?:ten|twenty|thirty|forty|fifty)\b)/giu, ""));
const AUTOMATIC_RE = /(?:^|<)(?:no-?reply|do-?not-?reply|donotreply|mailer-daemon|notifications?)[^@]*@/i;
const CLOSES_RE =
  /\b(?:(?:cases?|tickets?|requests?|enquir(?:y|ies)|inquir(?:y|ies)|matters?|quer(?:y|ies)|claims?|files?|threads?|it|this|these|they|them)\b[^.?!]{0,70}\b(?:clos(?:e|ed|es|ing)|expire[sd]?)|clos(?:e|ed|es|ing)\b[^.?!]{0,30}\b(?:cases?|tickets?|requests?|enquir(?:y|ies)|inquir(?:y|ies)|matters?|quer(?:y|ies)|claims?|files?|it|this|these|them)|cancel(?:s|led)? the (?:ticket|case|request))\b|닫|종료|마감 ?처리|자동 ?취소|(?:自动|就会|将会?|会被?|被)(?:系统)?(?:关闭|关掉)|关单|结单|结案|归档|(?:工单|这单|本单|此单|单子|系统)[^。]{0,14}(?:关闭|关掉|结|收走|清掉|清除|移除|作废|失效)|(?:关闭|关掉)[^。]{0,4}(?:工单|单子|咨询)/i;
/** They say that they close it now, or ask whether they may. */
const WILL_CLOSE_RE = /\b(?:close|closing|mark)\b[^.?!]*\b(?:this|it|case|ticket|request|off|solved|resolved|done)\b|마무리(?:할|하|해)|종료(?:할|하|해)|닫(?:을|겠|아|도)|(?:关单|结单|结案|归档|(?:工单|这单|本单|此单|单子)[^。]{0,8}(?:关|结))/i;
const addressOf = (s) => (String(s).match(/[\w.+-]+@[\w.-]+\w/) ?? [""])[0].toLowerCase();
/** "2027-05-07", "7 May", "5월 7일" and "5月7日" are the same day: "5-7". Null when it is no day. */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
export function dayIn(s) {
  const t = low(s);
  const cjk = t.match(/(\d{1,2})\s?[월月]\s?(\d{1,2})\s?[일日号]/) ?? t.match(/\d{4}[-./](\d{1,2})[-./](\d{1,2})/);
  if (cjk) return `${Number(cjk[1])}-${Number(cjk[2])}`;
  const m = t.match(/(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3})[a-z]*/) ?? t.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2})\b/);
  if (!m) return null;
  const [d, name] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
  const month = MONTHS.indexOf(name) + 1;
  return month ? `${month}-${Number(d)}` : null;
}
/** The days of "十一月十五日". */
const hanDaysIn = (s) =>
  [...String(s).matchAll(/月([一二三四五六七八九十]{1,3})[日号號]/g)].map(([, d]) => {
    const [tens, ones] = d.includes("十") ? d.split("十") : [null, d];
    const n = (c) => "一二三四五六七八九".indexOf(c) + 1;
    return (tens === null ? 0 : tens ? n(tens) * 10 : 10) + (ones ? n(ones) : 0);
  });
const sameValue = (a, b) => {
  const [x, y] = [low(a), low(b)];
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x) || (dayIn(a) !== null && dayIn(a) === dayIn(b));
};
const TODAY_RE = /\b(?:today|this morning|this afternoon|just now)\b|오늘|방금|今天|今日|已于/i;
const amountsIn = (s) =>
  (s.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Our own sentences in the characters of Taiwan and Hong Kong, for a mail written in them. */
const TRADITIONAL = new Map("准準 标標 写寫 个個 么麼 两兩 从從 伦倫 关關 况況 几幾 删刪 办辦 单單 发發 号號 后後 吗嗎 国國 声聲 复復 处處 帮幫 时時 来來 没沒 点點 烦煩 现現 着著 确確 笔筆 约約 经經 结結 给給 编編 网網 见見 认認 证證 诉訴 说說 请請 谢謝 账帳 过過 还還 这這 进進 选選 邮郵 里裡 钱錢 银銀 销銷 错錯 闭閉 问問 间間 韩韓 顺順 题題 驾駕 亲親 员員 验驗 会會 护護 条條 决決 变變 们們".split(" ").map((x) => [...x]));
export const writesTraditional = (text) => {
  const old = new Set(TRADITIONAL.values());
  const all = [...String(text)];
  return all.filter((c) => old.has(c)).length >= 2 && !all.some((c) => TRADITIONAL.has(c) && !["后", "里", "几", "着"].includes(c));
};
/** Quotes and names stay as they were written. */
export const inTraditional = (text, names) =>
  text
    .split(new RegExp(`(“[^”]*”|${names.filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "(?!)"})`))
    .map((part, i) => (i % 2 ? part : [...part.replace(/周(?=[一二三四五六日])/g, "週")].map((c) => TRADITIONAL.get(c) ?? c).join("").replace(/關于/g, "關於").replace(/(回|答)復/g, "$1覆")))
    .join("");
const t2 = (d) => d.split("-").map(Number);
const koClock = (c) => {
  const [h, m] = c.split(":").map(Number);
  return `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}시${m ? ` ${m}분` : ""}`;
};
const ZONE_NAMES = {
  "Asia/Seoul": { ko: "한국 시간", en: "Korean time", zh: "韩国时间" },
  "Asia/Shanghai": { ko: "중국 시간", en: "China time", zh: "北京时间" },
  "Asia/Tokyo": { ko: "일본 시간", en: "Japan time", zh: "日本时间" },
  "Europe/London": { ko: "런던 시간", en: "London time", zh: "伦敦时间" },
  "Europe/Berlin": { ko: "베를린 시간", en: "Berlin time", zh: "柏林时间" },
};
/** Named as it is called on that day: daylight time in November in Melbourne. */
const zoneName = (z, lang, ms) =>
  ZONE_NAMES[z]?.[lang] ?? new Intl.DateTimeFormat(lang, { timeZone: z, timeZoneName: "longGeneric" }).formatToParts(ms).find((p) => p.type === "timeZoneName").value;
const TEXT = {
  ko: {
    hello: (n) => (n && !/센터|상담|고객|지원|팀$|팀 /.test(n) ? `${n} 님, 안녕하세요.` : "안녕하세요."),
    day: (d) => `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`,
    date: (d) => `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`,
    give: "요청하신 내용 보내드립니다.",
    giveEnd: "확인 부탁드립니다. 감사합니다.",
    item: (l, v) => `- ${l}: ${v}`,
    about: (n) => `${/^#?\d+$/.test(n) ? `번호 ${n}` : n} 건으로 연락드립니다.`,
    word: (w) => `${w}합니다.`,
    old: (n, now) => `이어서 맡아 주셔서 감사합니다. 예전 번호는 ${n}입니다.${now ? ` 새 번호 ${now} 건과 같은 일입니다.` : ""}`,
    sofar: "그동안 오간 이야기를 정리해 드릴게요.",
    mine: (d, q) => `- ${d}, 제가 보낸 메일: “${q}”`,
    yours: (d, q) => `- ${d}, 주신 답장: “${q}”`,
    goOn: "여기서부터 이어서 봐 주시고, 앞으로 어떻게 되는지와 날짜가 정해지면 알려 주세요. 잘 부탁드립니다.",
    sum: (a) => `금액은 ${a}입니다.`,
    wrote: (d, q) => `${d}에 “${q}”라고 말씀드렸던 일입니다.`,
    asked: (d, q) => `답장 감사합니다. 그런데 제가 ${d}에 여쭤본 내용은 답장에 없는 것 같아 다시 여쭙니다.\n\n“${q}”`,
    again: "답장 감사합니다. 그런데 제가 여쭤본 아래 내용은 답장에 없는 것 같아 다시 여쭙니다.",
    open: "이 내용을 잘 아시는 담당 직원분께서 직접 확인하고 알려 주시겠어요? 번거로우시겠지만 부탁드립니다. 감사합니다.",
    site: (d, q) => `알려 주셔서 감사합니다. 그런데 ${d}에 말씀드린 것처럼 저는 그 사이트에서 답변을 볼 수가 없습니다.\n“${q}”`,
    whatIAsked: (q) => `제가 여쭤본 내용은 이것입니다.\n“${q}”`,
    thatAnswer: (q) => `이번 메일에서 말씀하신 이 내용입니다.\n“${q}”`,
    allDone: (list) => `끝까지 신경 써 주시고 이렇게 알려 주셔서 정말 감사합니다.\n\n이제 모두 이렇게 정리된 것으로 알고 있겠습니다.\n${list}`,
    byMail: "답변 내용을 이 메일로 보내 주시겠어요? 빨리 받아 볼 수 있으면 큰 도움이 되겠습니다. 번거로우시겠지만 부탁드립니다.",
    promised: (d, q) => `${d}에 “${q}”라고 안내받았습니다.`,
    late: "그런데 그 날짜가 지났는데도 아직 돈이 들어온 것이 확인되지 않습니다. 보내셨다면 언제 어디로 보내셨는지, 아직이라면 언제쯤 받을 수 있는지 날짜를 알려 주시겠어요? 확인해 주시면 감사하겠습니다.",
    lateSure: "그런데 그 날짜가 지났는데도 아직 돈이 들어오지 않았습니다. 보내셨다면 언제 어디로 보내셨는지, 아직이라면 언제쯤 받을 수 있는지 날짜를 알려 주시겠어요? 확인해 주시면 감사하겠습니다.",
    agreed: (d, q) => `네, 그대로 진행해 주시면 감사하겠습니다. ${d}에 말씀드린 내용에서 달라진 것은 없습니다.\n“${q}”`,
    terms: (d, q) => `${d}에 친절히 안내해 주신 아래 내용 그대로 부탁드립니다.\n“${q}”`,
    still: "한 번 더 꼼꼼히 챙겨 주셔서 감사합니다.",
    thanks: (q) => `끝까지 신경 써 주시고 이렇게 알려 주셔서 정말 감사합니다.${q ? `\n\n반가운 소식입니다.\n“${q}”` : ""}`,
    zone: (z, ms) => zoneName(z, "ko", ms),
    slot: (d, a, b) => `${t2(d)[1]}월 ${t2(d)[2]}일(${"일월화수목금토"[weekdayOf(d)]}) ${koClock(a)}${b ? `~${a < "12" === b < "12" ? koClock(b).slice(3) : koClock(b)}` : ""}`,
    times: (z) => `메일 감사합니다. 저는 아래 시간이 괜찮습니다. (${z} 기준)`,
    pick: "이 중에 편하신 시간을 알려 주세요. 확인하고 확정 연락을 드리겠습니다. 모두 어려우시면 가능하신 시간을 두세 개 알려 주세요.",
    stands: (when, z, place) => `네, ${when}${z ? ` (${z})` : ""} 약속은 그대로입니다.${place ? " 말씀하신 장소도 맞습니다." : ""}`,
    seeYou: "미리 확인해 주셔서 감사합니다. 그때 뵙겠습니다.",
    closeToo: "덕분에 잘 해결됐습니다. 말씀하신 대로 이 건은 마무리해 주세요. 좋은 하루 보내세요!",
    mayClose: "덕분에 잘 해결됐습니다. 이 건은 마무리하셔도 됩니다. 좋은 하루 보내세요!",
    keep: "그리고 처리가 끝날 때까지 이 문의는 닫지 말아 주세요.",
    bye: (o) => `${o} 드림`,
  },
  en: {
    hello: (n) => (n ? `Hello ${n},` : "Hello,"),
    day: (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }),
    date: (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
    give: "Thank you for your mail. Here is what you asked for.",
    giveEnd: "Thank you for looking after this.",
    item: (l, v) => `- ${l}: ${v}`,
    about: (n) => `I'm writing about ${/^#?\d+$/.test(n) ? `reference ${n}` : n}.`,
    word: (w) => `${w}.`,
    old: (n, now) => `Thank you for taking this over. The earlier number was ${n}${now ? `; it is now ${now}` : ""}.`,
    sofar: "Here is what has happened so far:",
    mine: (d, q) => `- ${d}, from me: “${q}”`,
    yours: (d, q) => `- ${d}, from your side: “${q}”`,
    goOn: "I hope that helps you pick it up from here. Could you let me know what happens next, and when? Thank you!",
    sum: (a) => `The amount is ${a}.`,
    wrote: (d, q) => `It is about what I wrote on ${d}: “${q}”`,
    asked: (d, q) => `Thank you for your reply. I don't think it answers what I asked on ${d}, though, so may I ask again?\n\n“${q}”`,
    again: "Thank you for your reply. I don't think it answers these questions, though, so may I ask again?",
    open: "Could a member of your team who knows about this look at it and write back to me? Thank you so much for your help.",
    site: (d, q) => `Thank you for letting me know. As I mentioned on ${d}, though, I can't read answers on that site.\n“${q}”`,
    whatIAsked: (q) => `This is what I had asked:\n“${q}”`,
    thatAnswer: (q) => `I mean what your mail speaks of:\n“${q}”`,
    allDone: (list) => `Thank you so much for seeing this through and for letting me know.\n\nSo this is how it all stands now:\n${list}`,
    byMail: "Could you send me the answer by email instead? It would help me to have it soon. Thank you.",
    promised: (d, q) => `On ${d} I was told: “${q}”`,
    late: "That day has passed, and as far as I can see the money hasn't arrived yet. If it has been sent, could you tell me when and where to? If not, on which date should I expect it? Thank you for checking.",
    lateSure: "That day has passed, and the money has not arrived yet. If it has been sent, could you tell me when and where to? If not, on which date should I expect it? Thank you for checking.",
    agreed: (d, q) => `Yes, please do go ahead, thank you. Nothing has changed since I wrote on ${d}:\n“${q}”`,
    terms: (d, q) => `What you kindly set out on ${d} suits me well:\n“${q}”`,
    still: "Thank you for taking the trouble to check.",
    thanks: (q) => `Thank you so much for seeing this through and for letting me know.${q ? `\n\nThat is good news:\n“${q}”` : ""}`,
    zone: (z, ms) => zoneName(z, "en", ms),
    slot: (d, a, b) => `${new Date(`${d}T00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })}, ${a}${b ? ` to ${b}` : ""}`,
    times: (z) => `Thank you for your email. These times would suit me (${z}):`,
    pick: "Let me know which one works for you and I'll check and confirm it. If none of them does, two or three times that suit you would be a great help.",
    stands: (when, z, place) => `Yes, ${when}${z ? ` (${z})` : ""} still stands.${place ? " The place you named is right, too." : ""}`,
    seeYou: "Thank you for checking. I look forward to it.",
    closeToo: "That's all sorted, then, and closing the case is fine with me. Have a lovely day!",
    mayClose: "That's all sorted, then, so please feel free to close the case. Have a lovely day!",
    keep: "And please keep this request open until it is settled.",
    bye: (o) => `Kind regards,\n${o}`,
  },
  zh: {
    hello: (n) => (n ? `${n}，您好：` : "您好："),
    day: (d) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`,
    date: (d) => `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`,
    give: "感谢来信，您要的信息如下。",
    giveEnd: "麻烦您了，谢谢。",
    item: (l, v) => `- ${l}：${v}`,
    about: (n) => `关于${/^#?\d+$/.test(n) ? `编号 ${n} 的事` : ` ${n}`}，想跟您说一声。`,
    word: (w) => `${w}。`,
    old: (n, now) => `谢谢您接手这件事。原来的编号是 ${n}${now ? `，就是现在的 ${now}` : ""}。`,
    sofar: "我把之前的情况跟您说一下：",
    mine: (d, q) => `- ${d}，我写的：“${q}”`,
    yours: (d, q) => `- ${d}，收到的回复：“${q}”`,
    goOn: "麻烦您从这里接着处理，接下来怎么安排、什么时候能好，也请告诉我一声。辛苦了！",
    sum: (a) => `金额是${a}。`,
    wrote: (d, q) => `就是我${d}说的这件事：“${q}”`,
    asked: (d, q) => `谢谢您的回复。不过我${d}问的问题好像还没有得到答复，想再请教一次：\n\n“${q}”`,
    again: "谢谢您的回复。不过下面的问题好像还没有得到答复，想再请教一次：",
    open: "能不能请了解这件事的工作人员亲自看一下，再回复我？麻烦您了，谢谢！",
    site: (d, q) => `谢谢您的来信。不过就像我${d}说的，我在那个网站上看不到答复。\n“${q}”`,
    whatIAsked: (q) => `我想问的是：\n“${q}”`,
    thatAnswer: (q) => `就是您这封邮件里提到的内容：\n“${q}”`,
    allDone: (list) => `非常感谢您一直跟进，还特意告诉我结果。\n\n那么这几件事现在都办好了：\n${list}`,
    byMail: "能不能麻烦您把答复内容直接写在邮件里发给我？如果能早点收到，会帮我很大的忙。谢谢！",
    promised: (d, q) => `${d}的来信里说：“${q}”`,
    late: "现在已经过了这个日子，我还没看到这笔钱到账。如果已经退了，能告诉我是哪天、退到哪里的吗？如果还没有，大概哪一天能到账？麻烦您查一下，谢谢！",
    lateSure: "现在已经过了这个日子，钱还没有到账。如果已经退了，能告诉我是哪天、退到哪里的吗？如果还没有，大概哪一天能到账？麻烦您查一下，谢谢！",
    agreed: (d, q) => `可以的，麻烦您就这样安排，谢谢！和我${d}说的一样，没有变化：\n“${q}”`,
    terms: (d, q) => `您${d}介绍的下面这些内容，我都没有问题：\n“${q}”`,
    still: "谢谢您这么细心地再确认一次。",
    thanks: (q) => `非常感谢您一直跟进，还特意告诉我结果。${q ? `\n\n太好了：\n“${q}”` : ""}`,
    zone: (z, ms) => zoneName(z, "zh", ms),
    slot: (d, a, b) => `${t2(d)[1]}月${t2(d)[2]}日（周${"日一二三四五六"[weekdayOf(d)]}）${a}${b ? `–${b}` : ""}`,
    times: (z) => `谢谢您的来信。下面这几个时间我都方便（${z}）：`,
    pick: "您选好后告诉我，我再跟您确认。如果都不方便，麻烦您告诉我两三个您方便的时间。",
    stands: (when, z, place) => `是的，${when}${z ? `（${z}）` : ""}的约定不变。${place ? "您说的地点也没错。" : ""}`,
    seeYou: "谢谢您提前确认，到时见！",
    closeToo: "问题已经解决了，结单没有问题。辛苦您了，祝您一切顺利！",
    mayClose: "问题已经解决了，您结单就行。辛苦您了，祝您一切顺利！",
    keep: "另外，在办完之前，麻烦先不要关闭这个工单。",
    bye: (o) => o,
  },
};

/** An amount of money with its sign or word, as a bare number. */
const MONEY_RE =
  /(?:[$£€¥₩]|\b(?:usd|gbp|eur|krw|cny|rmb)\s?)\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:원|元|块|dollars?|pounds?|euros?|usd|gbp|eur|krw|cny|rmb)(?![a-z])/gi;
const moneyIn = (s) => [...flat(s).matchAll(MONEY_RE)].map((m) => Number((m[1] ?? m[2]).replace(/,/g, "")));
const PAID_RE =
  /\b(?:chargeable|billable|(?:will|would) be (?:charged|billed)|we(?:'ll| will) (?:charge|bill)|at your (?:own )?(?:cost|expense)|paid (?:service|visit|repair)|for a fee)\b|유료|비용이 (?:발생|청구)|청구(?:됩|될|드)|자부담|고객님 부담|(?<!不|免|不会|无需|不另|不再|不额外)收费|自费|费用由您|需要付费|另行计费/i;
/** An answer that would settle, waive or count as a yes. */
const SETTLES_RE =
  /\b(?:full and final|final settlement|(?<!what we |as we |had we |we had |we )settle(?:s|d|ment)?(?! (?:(?:on )?(?:the|a) )?(?:schedule|programme|program|date|day|time|in|down)\b)|waive[sd]?|no further claims?|in lieu|goodwill|taken as (?:a |your )?(?:yes|agreement|consent)|count(?:s|ed)? as (?:a |your )?(?:yes|agreement|consent)|by replying|if you reply)\b|마무리되(?!었|어)|종결|합의|추가 청구|이의(?:를|가)? ?(?:없|제기)|포기|동의(?:한|하신) 것으로|동의로 (?:간주|보)|회신 (?:주시면|하시면)[^.]*(?:확정|완료|마일리지|보상)|最终|了结|放弃|不再追究|视为(?:同意|确认)|一次性(?:补偿|赔偿)/i;
/** A reason is for the owner to word: it can decide a claim, and no old mail gives it for this use. */
const REASON_RE = /\b(?:why (?:did|didn't|was|wasn't|were|weren't|have|haven't|had|do|don't)|(?:what|whats|what's) (?:was |is )?the reason|the reason (?:for|why)|for what reason|how come)\b|(?:이유|사유|까닭)[^.。]*(?:[?？]|알려|적어|말씀|회신|보내)|왜 [^.?!]*[?？]|(?:说明|告诉|解释|写)[^。]*(?:原因|缘由|理由)|(?:为什么|为何|原因|缘由|理由)[^。]*(?:[?？]|告诉|说明|写|回复|提供)/i;
export const asksForReason = (mail) => REASON_RE.test(mail.body);
/** A value that is a remark about a missing value. */
const MISSING_RE = /\b(?:not (?:in|stated|given|known|mentioned|found)|unknown|unclear)\b|없음|없습니다|모름|알 수 없|未提|没有提|不详|未知/i;

export const answerSettles = (mail) => SETTLES_RE.test(mail.body);

/** Words that say that a yes can be taken back later. Without them nobody says yes alone. */
const REVERSIBLE_RE =
  /\b(?:any ?time|(?:move|switch|change|put|flip|hop|go|turn) (?:it |you |that )?back|undo|can (?:still )?(?:be )?(?:change|move|switch|cancel)\w*|until the (?:evening|day|morning)|reversible|revert)\b|언제든|다시 (?:바꾸|변경|옮|돌)|다시 바꿀|바꾸고 싶으(?:시)?면|재변경|되돌|(?:전|까지)(?:이면|는|만)? ?(?:변경|바꾸|취소)|随时|改回|换回|迁回|恢复原|还能(?:改|换)|可以再(?:改|换)/i;

/** A price that no earlier mail names, or work that costs: only the owner may set it going. */
export function newCost(mail, mails) {
  const known = new Set(mails.flatMap((m) => amountsIn(m.text)));
  const fresh = moneyIn(mail.body).filter((n) => n > 0 && !known.has(n));
  return fresh.length > 0 || PAID_RE.test(mail.body);
}

/** The price of something else, told in a sentence that says nothing of money that comes back. */
function besideTheRefund(mail, mails) {
  const known = new Set(mails.flatMap((m) => amountsIn(m.text)));
  const fresh = sentences(mail.body).filter((x) => moneyIn(x).some((n) => n > 0 && !known.has(n)));
  return !PAID_RE.test(mail.body) && fresh.every((x) => !BACK_RE.test(x) && !/\b(?:deduct\w*|minus|less|withh\w+|kept|charge\w*|owe)\b|공제|차감|제외|빼고|청구|扣|减去/i.test(x));
}

const WANTS_RE =
  /[?？]|\b(?:send|provide|confirm|tell (?:us|me)|give (?:us|me)|need (?:your|the)|fill in|attach)\b|보내 ?주|알려 ?주|회신|확인해 ?주|적어 ?주|필요|提供|发给|发一下|告诉|回复|回我|填写|需要您/i;

/** A label is a short name of the thing, in the script of the mail, and speaks to nobody. */
const cjkIn = (s) => /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(s);
/** The usual names, for a model that gives them in English beside a Korean or Chinese mail. */
const NAMES = [
  [/^(?:the )?order (?:number|no\.?|id)$/i, "주문번호", "订单号"],
  [/^(?:the )?(?:case|ticket|request|inquiry|reference) (?:number|no\.?|id)$/i, "문의번호", "工单号"],
  [/^(?:the )?(?:booking|reservation) (?:number|no\.?|code|id)$/i, "예약번호", "预订号"],
  [/^(?:the )?tracking (?:number|no\.?)$/i, "운송장 번호", "运单号"],
  [/^(?:the )?serial (?:number|no\.?)$/i, "일련번호", "序列号"],
  [/^(?:the )?model(?: (?:name|number))?$/i, "모델", "型号"],
  [/^(?:the )?colou?r$/i, "색상", "颜色"],
  [/^(?:the )?size$/i, "크기", "尺寸"],
  [/^(?:the )?(?:quantity|number (?:of|to) [\w ]+|how many[\w ]*)$/i, "수량", "数量"],
  [/^(?:the )?amount$/i, "금액", "金额"],
  [/^(?:the )?(?:purchase|order) date$/i, "구매 날짜", "购买日期"],
  [/^(?:the )?(?:installation|install) date$/i, "설치 날짜", "安装日期"],
  [/^(?:the )?payment date$/i, "결제 날짜", "付款日期"],
  [/^(?:the )?(?:engraved |engraving )?(?:text|wording|engraving)$/i, "문구", "文字"],
  [/^(?:the )?name$/i, "이름", "姓名"],
  [/^(?:the )?address$/i, "주소", "地址"],
];
/** "주문번호 하나 주시고" is what they say, not what the thing is called. */
const SAID_RE = /(?:세요|니다|시고|까요|나요|네요|이랑|하고|는지(?:도)?|지요?|주고|요)$|(?:吗|呢|吧|一下|告诉我|发我)$|^(?:请|麻烦|您)/;

function labelOf(a, second, body) {
  const known = cjkIn(body) && !cjkIn(a.asked) ? NAMES.find(([re]) => re.test(flat(a.asked))) : null;
  if (known) return /[가-힣]/.test(body) ? known[1] : known[2];
  const ok = (x) => {
    const t = flat(x);
    return t && t.length <= 60 && cjkIn(t) === cjkIn(body) && !/\b(?:you|your|yours)\b|您/i.test(t) && !/[?？]/.test(t) && !SAID_RE.test(t);
  };
  if (ok(a.asked)) return plain(a.asked);
  const same = (second?.asks ?? []).find((b) => sameValue(b.value, a.value));
  return same && ok(same.asked) ? plain(same.asked) : null;
}
/** "받으신 날" is said to the owner; from the owner it is "받은 날". */
const plain = (x) =>
  flat(x)
    .replace(/하신/g, "한").replace(/하시는/g, "하는").replace(/보내신/g, "보낸").replace(/쓰시는/g, "쓰는").replace(/쓰신/g, "쓴")
    .replace(/가신/g, "간").replace(/타신/g, "탄").replace(/사신/g, "산").replace(/고객님(?:의|께서)?\s*/g, "").replace(/으신/g, "은").replace(/으시는/g, "는")
    .replace(/성함/g, "이름");

const wordsIn = (text, words) => holds(text, words) || low(words).split(/[\s,、]+/).every((w) => holds(text, w));

/** The value, or each part of "BL425, 18 May", is in the words named, or for a day the same day. */
const PART_OF_RE = /\d+\s*(?:[^\s\d]+\s+)?(?:out of|of|\/)\s*\d+|\d+\s*\S{0,4}\s*중에?서?\s*\S{0,4}\s*\d+|共\s*\d+[^。]{0,8}\d+|\d+\S{0,3}(?:中|里)的?\s*\d+/i;
const bareCount = (v) => /^\d{1,3}\s*\D{0,8}$/.test(flat(v));
function valueIn(m, a) {
  if (bareCount(a.value) && PART_OF_RE.test(sentenceWith(m.text, a.words) || m.text)) return false;
  if (holds(a.words, a.value)) return true;
  const parts = flat(a.value).split(/\s*[,;，、]\s*/).filter(Boolean);
  const source = sentenceWith(m.text, a.words) || flat(m.from);
  return parts.every((p) => holds(source, p) || (dayIn(p) !== null && dayIn(p) === dayIn(source)));
}

/** Before any model is asked. Empty: the mail may go on. */
export function keepBefore({ mail, mails }) {
  const out = [];
  if (mail.senderCheck !== "pass") out.push("the sender is not verified");
  if (mail.automaticHeaders || AUTOMATIC_RE.test(mail.from)) out.push("the address takes no replies");
  if (!mails.some((m) => m.dir === "out")) out.push("the owner has not written in this conversation");
  const known = new Set(mails.filter((m) => m.dir === "in").map((m) => addressOf(m.from)));
  if (known.size && !known.has(addressOf(mail.from))) out.push("the address is new");
  if (answerSettles(mail)) out.push("an answer would settle something or give it up");
  if (asksForReason(mail)) out.push("it asks for a reason");
  if (asksForSomethingSecret(mail)) out.push("it asks for a card, an account, an identity paper or a code");
  return out;
}

/** The last question of the owner was put this often, counted in the sent mails. */
export const timesWritten = (mails) => mails.filter((m) => m.dir === "out").length;
/**
 * A long conversation is no nagging: counted are the mails that put what is still open, and those
 * since then that only push ("still waiting"). In real cases the owner writes six times,
 * each time about something else that has come up.
 */
const timesAsked = (mails, lists) => mailsThatAsk(mails, lists).length;
/** Those mails themselves, for the letter that counts them. */
export const mailsThatAsk = (mails, lists) => {
  const named = new Set(lists.map((q) => q.mail));
  const puts = (m) => named.has(m.id) || sentences(m.text).some((x) => ASKS_RE.test(x) && lists.some((q) => sameQuestion(x, q.words)));
  const from = mails.findIndex((m) => m.dir === "out" && puts(m));
  return mails.slice(Math.max(0, from)).filter((m) => m.dir === "out" && (puts(m) || (!sentences(m.text).some((x) => (PUSH_RE.test(m.text) ? /[?？]$/ : ASKS_RE).test(x)) && (flat(m.text).length <= 60 || PUSH_RE.test(m.text)))));
};
/** Praise and good wishes state nothing that could be wrong. */
const KIND_WORDS_RE = /很感[动動]|[务務]必注意[^。]{0,6}(?:保[养養]|身[体體]|休息)|这么用心|這麼用心|\b(?:touched by|admire|warms? our)\b|감동(?:했|받)|몸조심/i;
const PUSH_RE = /\b(?:still (?:waiting|no|nothing|haven't|have not)|any (?:news|update)|haven't heard|have not heard|not heard back|no (?:answer|reply)|following up|reminder)\b|아직[^.?!]{0,16}(?:답|소식|연락|회신)|답(?:변|장)?(?:이|을)? ?(?:없|못 받|기다)|(?:还|還)(?:没|沒|未)[^。？！]{0,8}(?:回复|回覆|答复|答覆|消息|收到)|等(?:您|你们|你們)?的?(?:回复|回覆|答复|答覆|消息)/i;

const sentenceWith = (text, words) => {
  const at = low(text).indexOf(low(words));
  if (at < 0) return "";
  const t = flat(text);
  const from = Math.max(...[". ", "? ", "! ", "。", "？", "！"].map((p) => t.lastIndexOf(p, at - 1) + (t.lastIndexOf(p, at - 1) < 0 ? 0 : p.length)), 0);
  const ends = [". ", "? ", "! ", "。", "？", "！"].map((p) => t.indexOf(p, at + words.length)).filter((i) => i >= 0);
  return t.slice(from, ends.length ? Math.min(...ends) + 1 : undefined);
};

/**
 * Checks a plan against the mails. `second` is an independent reading of the same mail.
 * Returns the reasons to keep it; empty means that every word can be shown.
 */
const TIME_NEED_RE = /time|when|call|meet|visit|appointment|confirm|date|day|hour|slot|시간|시각|약속|일정|통화|방문|미팅|회의|날짜|언제|확인|时间|時間|日期|约|約|见面|見面|会议|會議|通话|确认|確認|哪天|几点/i;
const THING_RE = /contract|document|file|photo|picture|payment|deposit|invoice|address|number|signature|price|quote|plan\b|drawing|계약|서류|사진|입금|주소|번호|파일|도면|견적|서명|비용|자료|合同|文件|照片|付款|地址|号码|號碼|签字|簽字|图纸|圖紙|报价|報價/i;
/** Beside the time they want something done, sent, brought or paid. */
const OTHER_WISH_RE =
  /\b(?:please|could you|can you|would you|kindly)(?: also)? (?:send|bring|sign|pay|transfer|prepare|fill|attach|forward|return|complete|upload)\b|(?:보내|가져와|가져다|챙겨 ?와|준비해|작성해|서명해|입금해|송금해|첨부해) ?주|(?:지참|입금|송금|서명)(?:해|하시|\s?부탁)|(?:请|請|麻烦|麻煩)(?:您|你)?(?:先|也|再|把)?[^。，,]{0,6}(?:发给|發給|带上|帶上|准备好|準備好|签|簽|付|转账|轉帳|填)/i;
/** "Any day but Tuesday", "내일은 안 되고". */
const EXCEPT_RE =
  /\b(?:except|apart from|other than|but not|any(?: day)? but|not (?:on )?(?:mon|tues|wednes|thurs|fri)day|(?:can't|cannot|won't) (?:do|make|manage)|(?:i'm|i am|we're) (?:out|away|off|on leave|not in|unavailable))\b|(?:요일|일|내일|모레|오전|오후)(?:은|는|만|엔|에는)?[^.!?]{0,30}(?:빼|제외|안 ?[되돼됩된될]|어렵|어려|꼼짝|불가|못)|(?:除了|不行|不方便|没空|沒空|不在|要出庭|出差|请假|請假)/i;
/** "After two", "9시부터", "最早九点": a clause that says from or until when they can. */
const LIMIT_RE = /\b(?:after|from|before|until|till|by|earliest|latest|not before|onwards?|earlier than|later than)\b|between|이후|부터|사이|넘어|지나|까지|전에|이전|돼야|되어야|以后|以後|之后|之後|以前|之前|最早|最晚|开始|開始|起|前|之间|之間|到/i;
export const limitsAnHour = (body) =>
  flat(body).split(/[,，.!?。！？;；]\s+|[，。！？；]/).some((x) => {
    const t = clockWords(x);
    const at = [...t.matchAll(/\d{1,2}:\d{2}/g)].map((m) => m.index);
    return at.some((i) => LIMIT_RE.test(t.slice(Math.max(0, i - 22), i + 16)));
  });
const spanOf = (from, to) => {
  const out = [];
  for (let ms = Date.parse(`${from}T00:00Z`), end = to ? Date.parse(`${to}T00:00Z`) : ms + 13 * 86_400_000; ms <= end && out.length < 62; ms += 86_400_000) out.push(new Date(ms).toISOString().slice(0, 10));
  return out;
};
/** The days in each clause that says no to them, as tests on a date. */
function daysRuledOut(body, today) {
  const clauses = flat(body).split(/[,，.!?。！？;；]\s*|(?<=(?:안 ?되|못 ?하|어렵|불가하|빼|제외하)(?:고|니|지만|는데))\s/);
  return clauses.filter((x) => EXCEPT_RE.test(x)).flatMap((x) => {
    const tests = weekdaysNamed(x).map((n) => (d) => weekdayOf(d) === n);
    const date = dayIn(x);
    if (date) tests.push((d) => dayIn(d) === date);
    const near = /내일|모레|글피|tomorrow|明天|后天|後天/i.test(x) ? daysMeant(x, today) : null;
    if (near) tests.push((d) => d >= near[0] && d <= near[1]);
    // "The 16th", "16일" without a month.
    if (!date) for (const [, k, o] of x.matchAll(/(\d{1,2}) ?[일号號]|\b(\d{1,2})(?:st|nd|rd|th)\b/g)) tests.push((d) => Number(d.slice(8)) === Number(k ?? o));
    return tests;
  });
}
const workday = (d, step, { hours, daysOff = [] }) => {
  let x = d;
  for (let i = 0; i < 14 && (!(hours?.days ?? [1, 2, 3, 4, 5]).includes(weekdayOf(x)) || daysOff.includes(x)); i++) x = new Date(Date.parse(`${x}T00:00Z`) + step * 86_400_000).toISOString().slice(0, 10);
  return x;
};
const ONLINE_RE = /\b(?:video|online|phone|call|zoom|teams|meet|link)\b|화상|온라인|전화|통화|줌|视频|視訊|視頻|线上|線上|电话|電話/i;
/** "If it interests you, when are you free?": to name a time says that it does. */
const INTEREST_RE = /관심(?:이)? ?있으시|생각(?:이)? ?있으시|의향(?:이)? ?있으시|\bif (?:you(?:'re| are|'d be| would be)? ?(?:at all )?(?:interested|keen|tempted|up for it)|(?:it|this|that) (?:interests|appeals|sounds))|(?:感兴趣|感興趣|有兴趣|有興趣|有意向|有意愿|有意願)的?(?:话|話)?/i;
/** "Hi Dana", and the owner is Niamh, who only gets a copy: then it is Dana's time. */
const GREETS_RE = /^(?:(?:to|cc|from|date|subject|an):[^\n]*\n+)*\s*(?:(?:dear|hello|hi|hey|good (?:morning|afternoon|evening)|morning)[,\s]+(?:(?:mr|mrs|ms|miss|dr|prof)\.?\s+)?([a-zà-ÿ][\w'’à-ÿ-]+)(?=[^\S\n]*(?:[,!.:;\n–-]|$))|([가-힣]{2,4}) 님)/i;
function greetsSomebodyElse(body, owner) {
  const m = GREETS_RE.exec(body);
  const name = m?.[1] ?? m?.[2];
  return Boolean(name && owner && !NOBODY_RE.test(name) && !/^(?:both|again|folks|guys|friend|friends|neighbou?r|everyone|everybody|from|and)$/i.test(name) && !low(owner).includes(low(name)) && !low(owner).split(/\s+/).some((w) => w.slice(0, 2) === low(name).slice(0, 2)));
}
const TITLES = "대표|관장|원장|사장|이사장|이사|팀장|소장|교수|감독|과장|부장|차장|대리|실장|선생|작가|변호사|세무사|회계사|국장|회장|점장|단장|교장|총무";
const ASKS_OF_KO = new RegExp(`((?:[가-힣]{1,3} )?(?:${TITLES})님?)(?:은|이|께서는|께서|께선)? ?(?:(?:다음|이번|다다음) ?주[가-힣]* ?)?(?:중에? ?)?(?:언제|시간이? ?(?:언제|되)|일정)`);
const ASKS_OF_ZH = /([\u4e00-\u9fff](?:总|總|馆长|館長|院长|院長|校长|校長|所长|所長|主任|经理|經理|老师|老師|教授|律师|律師|导演|導演|老板|老闆|董事长|董事長))(?:[他她])?(?:这周|這週|下周|下週|本周|本週)?(?:哪天|什么时候|什麼時候|何时|何時|几点|幾點|哪个时间|哪個時間)/;
const ASKS_OF_EN = /\bwhen (?:is|does|can|could|will|would|might) (?!you\b|i\b|we\b|it\b|that\b|this\b|there\b|be\b|your\b)((?:(?:mr|mrs|ms|dr|prof)\.? )?[A-Z][\w'’-]+|the \w+)\b/;
/** "최 대표님 언제 시간 되실까요?" in a mail that greets a 대리: it is the time of the 대표. */
function asksOfSomebodyElse(body, owner) {
  const greeting = flat(body).split(/[.!?,，。：:！？]/)[0].slice(0, 40);
  const [ko, zh, en] = [ASKS_OF_KO, ASKS_OF_ZH, ASKS_OF_EN].map((re) => re.exec(flat(body)));
  const title = (x) => x.match(new RegExp(`(${TITLES})님?$`))?.[1];
  if (ko && title(ko[1]) && greeting.indexOf(ko[1]) !== 0 && !greeting.includes(`${title(ko[1])}님`)) return new RegExp(`(?:${TITLES})님`).test(greeting) || / /.test(ko[1]);
  if (zh && !greeting.slice(0, 12).includes(zh[1])) return true;
  return Boolean(en && !low(owner ?? "").includes(low(en[1]).replace(/^(?:mr|mrs|ms|dr|prof)\.? /, "")));
}
/** What they ask about time, checked against their own words and the calendar. */
function timeChecks(plan, second, { mail, mails, now, calendar, owner }) {
  const out = [];
  if (!calendar || !isZone(calendar.zone)) return ["there is no calendar to look at"];
  const [a, b] = [plan.time, second?.time];
  // Naming the owner's own zone says nothing new.
  for (const x of [a, b]) if (x?.zone) x.zone = zoneNamed(x.zone) ?? x.zone;
  for (const x of [a, b]) if (x?.zone === calendar.zone) x.zone = null;
  if (!a || !b) return ["the time they ask for is not read twice"];
  const said = `${mail.subject} ${mail.body}`;
  // One letter copied wrongly: the other reading has the words as they stand.
  if (!holds(said, a.words) && holds(said, b.words)) a.words = b.words;
  // Two halves copied with dots between them: each must stand there.
  const parts = String(a.words ?? "").split(/\s*(?:\.{3}|…)\s*/).filter(Boolean);
  if (!holds(said, a.words) && !(parts.length > 1 && parts.every((x) => holds(said, x)))) out.push("the time is not in the words of the mail");
  if ([a, b].some((x) => flat(x.only_if ?? ""))) out.push("it stands only on a condition");
  // One reading alone, and neither sees a cost or an order: it named the talk itself.
  const yes = [a, b].filter((x) => flat(x.says_yes_to ?? "")).length;
  const grave = [plan, second].some((x) => x?.next?.risks?.some((y) => y !== "not_sure"));
  if (yes === 2 || (yes === 1 && (grave || plan.kind !== "offer_times")) || (plan.kind === "offer_times" && INTEREST_RE.test(mail.body))) out.push("a time would say yes to more than a time");
  if (a.changes !== false || b.changes !== false) out.push("they want to move it, or add something to it");
  // The calendar knows the owner's time, not that of a director or a wife.
  if ([a, b].some((x) => x.who && x.who !== "owner") || greetsSomebodyElse(mail.body, owner) || (plan.kind === "offer_times" && asksOfSomebodyElse(mail.body, owner))) out.push("they ask for the time of somebody else");
  // The time itself is often listed once more as what they need.
  const needs = [...(plan.asks ?? []), ...(second?.asks ?? [])].map((x) => flat(x?.asked)).concat(second?.needs ?? []).filter(Boolean);
  if (needs.some((x) => !TIME_NEED_RE.test(x) || THING_RE.test(x)) || OTHER_WISH_RE.test(mail.body)) out.push("they ask for something else too");
  // Nine in Berlin and three in Shanghai are one moment: hours are compared on the owner's clocks.
  const onTheirs = (x) => Boolean(x.zone && isZone(x.zone) && x.clock === "theirs");
  const owners = (x, clock, day) => {
    if (!clock || !/^\d{2}:\d{2}$/.test(clock) || !onTheirs(x)) return { day, clock: clock ?? null };
    const ms = toMs(`${day}T${clock}`, x.zone);
    return Number.isNaN(ms) ? { day, clock: "?" } : { day: dateIn(ms, calendar.zone), clock: clockIn(ms, calendar.zone) };
  };
  // One reading names their zone, and the other one only leaves it out.
  if (plan.kind === "offer_times") for (const [x, y] of [[a, b], [b, a]]) if (!x.zone && y.zone && isZone(y.zone)) x.zone = y.zone;
  if (a.zone && !isZone(a.zone)) out.push("the time zone is not known");
  const same = (k) => (a[k] ?? null) === (b[k] ?? null);
  // Lisbon and London have one clock in July.
  const noon = Date.parse(`${a.from ?? a.day ?? now.slice(0, 10)}T12:00Z`);
  if (a.zone && b.zone && isZone(a.zone) && isZone(b.zone) && clockIn(noon, a.zone) === clockIn(noon, b.zone)) b.zone = a.zone;
  const today = dateIn(Date.parse(now), calendar.zone);
  // "I have you at 3:15" may stand two sentences after "tomorrow".
  const dayWords = dayIn(a.words) || daysMeant(a.words, today) || weekdaysNamed(a.words).length ? a.words : said;
  // "This week, or else Monday the 24th": beside a date, one near word does not name the whole span.
  // Two readings that agree on both ends are the better witness then.
  const dated = plan.kind === "offer_times" && /\b\d{1,2}(?:st|nd|rd|th)\b|\d{1,2} ?[일日号號]|\b\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(said);
  // One reading leaves the end open: the other one's is nearer, and suits both.
  if (plan.kind === "offer_times" && a.from && a.from === b.from) {
    a.to ??= b.to;
    b.to ??= a.to;
  }
  // "From tomorrow until Friday" begins with a near day and does not end there.
  const near = plan.kind === "offer_times" && /부터|까지|이후|以[后後]|之[后後]|起|到|\b(?:from|until|till|through|onwards?|after|or)\b/i.test(dayWords) && a.from === b.from && a.to === b.to;
  // Another week named elsewhere in the mail ("next week is the fair") is not the one two readings agree on.
  const agreedWeek = /(?:마지막|첫|둘째|셋째|넷째|그|그다음) ?주|\b(?:first|second|third|last) week of\b|\bthat week\b|(?:最后|最後|第[一二三四]|那)(?:一)?(?:个|個)?(?:周|週|星期)/i.test(said);
  const agreed = plan.kind === "offer_times" && a.from && a.from === b.from && a.to === b.to && /(?:마지막|첫|둘째|셋째|넷째) ?주|\b(?:first|second|third|last) week of\b|(?:最后|最後|第[一二三四])(?:一)?(?:个|個)?(?:周|週|星期)/i.test(said);
  const meant = dated || near ? null : daysMeant(agreed ? a.words : dayWords, today);
  // "Eleven for me, five in the afternoon for you": when one hour stands there on both clocks, the
  // readings mean the same moment and only call it by another name.
  const zone = [a.zone, b.zone].find((z) => z && isZone(z));
  if (plan.kind === "confirm_time" && zone && a.at && a.at === b.at && a.day === b.day && a.clock !== b.clock && /^\d{2}:\d{2}$/.test(a.at)) {
    const ms = toMs(`${a.day}T${a.at}`, calendar.zone);
    if (!Number.isNaN(ms) && clockIn(ms, zone) !== a.at && hourSaid(said, a.at) && hourSaid(said, clockIn(ms, zone))) a.clock = b.clock = "owner";
  }
  if (plan.kind === "offer_times") {
    // "30 to 40 minutes": the longer one, so that it is enough in both readings.
    const long = [a, b].flatMap((x) => (String(x.minutes ?? "").match(/\d+/g) ?? []).map(Number));
    const range = [a, b].some((x) => /\d\D+\d/.test(String(x.minutes ?? "")));
    if (range) a.minutes = b.minutes = String(Math.max(...long));
    // "Tuesday at ten, Wednesday at two": one of these is wanted, no other. Two hours of one span are a limit.
    const hours = (x) => new Set(x.split(/[\n,，、/;；]|\bor\b|또는|或者?|还是|아니면/).filter((y) => weekdaysNamed(y).length && /\d{1,2}:\d{2}/.test(clockWords(y)) && !limitsAnHour(y)));
    if (hours(mail.body).size >= 2) out.push("they name the times to choose from");
    // Named by one reading only: it stands somewhere in the mails.
    if ((a.minutes ?? null) === null || (b.minutes ?? null) === null) a.minutes = b.minutes = a.minutes ?? b.minutes ?? null;
    // "다음 주 목금": the readings often take the days before or after. Counted here, in that week or in the seven days to come.
    const short = /(?<![가-힣])([월화수목금토일]{2,5})(?= |에|중|,|$)/.exec(said)?.[1] ?? "";
    if (short && !dated) {
      const [first, last] = daysMeant(said, today) ?? [spanOf(today)[1], spanOf(today)[7]];
      const hit = spanOf(first, last).filter((d) => short.includes("일월화수목금토"[weekdayOf(d)]));
      if (hit.length) [a.from, a.to, b.from, b.to] = [hit[0], hit.at(-1), hit[0], hit.at(-1)];
    }
    // "Next week", and one reading is in another week: the calendar says which. Not when two weeks are named.
    const week = agreedWeek || dated ? null : daysMeant(said, today);
    const fits = (x) => week && x.from && x.from >= week[0] && (x.to ?? x.from) <= week[1];
    for (const [x, y] of [[a, b], [b, a]]) if (fits(x) && !fits(y) && y.from && (y.to ?? y.from) < week[0]) [y.from, y.to] = [x.from, x.to];
    // Days that lie in both readings suit in either of them.
    if (a.from && b.from && a.to && b.to && a.from <= b.to && b.from <= a.to) {
      a.from = b.from = [a.from, b.from].sort()[1];
      a.to = b.to = [a.to, b.to].sort()[0];
    }
    // A week that ends on Friday or on Sunday: the shorter one is within both.
    if (a.from === b.from && a.to && b.to && a.to !== b.to && [a.to, b.to].every((d) => [0, 5, 6].includes(weekdayOf(d))) && Math.abs(Date.parse(a.to) - Date.parse(b.to)) <= 2 * 864e5)
      a.to = b.to = [a.to, b.to].sort()[0];
    for (const k of ["minutes", "zone"]) if (!same(k)) out.push(`the two readings differ: ${k}`);
    // Friday or Sunday as the end of a week is the same to somebody who works from Monday to Friday.
    const work = (d, step) => (d ? workday(d, step, calendar) : null);
    if (work(a.from, 1) !== work(b.from, 1)) out.push("the two readings differ: from");
    if (work(a.to, -1) !== work(b.to, -1)) out.push("the two readings differ: to");
    const not = [...new Set([...(a.except ?? []), ...(b.except ?? [])])];
    // Read by code as well: a day they rule out that lies in the span and is on neither list.
    if (daysRuledOut(mail.body, today).some((fits) => spanOf(a.from ?? today, a.to).some((d) => fits(d) && !not.includes(d)))) out.push("a day that does not suit them is left out");
    // "After the 10th" has no last day: two weeks from there.
    if (!a.from && a.to) out.push("the days are not clear");
    // "Next week" is worked out here too; the weekend at its end makes no difference.
    if (meant && a.from && (a.from < meant[0] || (a.to ?? a.from) > meant[1])) out.push("the days are not the ones they mean");
    if (meant && !a.from) out.push("the days they name are left out");
    // The hours that suit both sides are read apart, sentence by sentence, and worked out in limits.mjs.
    const minutes = a.minutes === null || a.minutes === undefined ? 60 : Number(a.minutes);
    plan.hours = [a, b].map((x) => ({ earliest: x.earliest ?? null, latest: x.latest ?? null }));
    plan.wanted = { now, from: a.from ?? undefined, to: a.to ?? undefined, not, minutes, address: addressOf(mail.from) };
    plan.slots = out.length ? [] : freeTimes(calendar, plan.wanted);
    if (!out.length && !plan.slots.length) out.push("not enough free times in the days they ask for");
    return out;
  }
  // A video call is no place; the link was sent before.
  for (const x of [a, b]) if (x.place && ONLINE_RE.test(x.place)) x.place = null;
  if (!same("zone")) out.push("the two readings differ: zone");
  // A place that only one reading names, and that no word of the new mail names, is from an earlier
  // mail. They did not ask about it, so the reply says nothing of it.
  const unsaid = (x) => x.place && flat(x.place).split(/[\s,]+/).every((w) => !holds(said, w));
  if (a.place && b.place && !holds(said, a.place) && holds(said, b.place)) a.place = b.place;
  if (unsaid(a) && !b.place) a.place = null;
  if (unsaid(b) && !a.place) b.place = null;
  // One reading has turned the hour into the owner's and still calls it theirs: the hour that stands in the mail counts.
  for (const [x, y] of [[a, b], [b, a]]) if (x.at && y.at && x.at !== y.at && x.day === y.day && x.zone === y.zone && x.clock === y.clock && hourSaid(said, x.at) && !hourSaid(said, y.at)) y.at = x.at;
  // "10am my time", read as 16:00 on their clock by both: it is 16:00 for the owner.
  if (zone && a.at && a.at === b.at && a.day === b.day && a.clock === "theirs" && b.clock === "theirs" && !hourSaid(said, a.at)) {
    const ms = toMs(`${a.day}T${a.at}`, calendar.zone);
    if (!Number.isNaN(ms) && hourSaid(said, clockIn(ms, zone))) a.clock = b.clock = "owner";
  }
  const [mine, other] = [owners(a, a.at, a.day), owners(b, b.at, b.day)];
  if (mine.day !== other.day) out.push("the two readings differ: day");
  if (mine.clock !== other.clock) out.push("the two readings differ: at");
  // A person sends the reply and sees the entry beside it. "At our house" names no place that could be
  // held against it, so the reply does not say that the place is right.
  if (a.place && !holds(said, a.place)) out.push("the place is not in the mail");
  for (const x of [a, b]) if (x.place) x.place = placeNamed(x.place) || null;
  if (Boolean(a.place) !== Boolean(b.place)) out.push("the two readings differ: place");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.day ?? "") || !/^\d{2}:\d{2}$/.test(a.at ?? "")) return [...out, "the day or the hour is not named"];
  // Their words must name this very day: by its date, by "tomorrow", or by its weekday.
  const named = dayIn(dayWords);
  const weekdays = weekdaysNamed(dayWords);
  if (weekdays.length && !weekdays.includes(weekdayOf(a.day))) out.push("the weekday and the date do not fit");
  if (named ? named !== dayIn(a.day) : meant ? a.day < meant[0] || a.day > meant[1] : !weekdays.length) out.push("the day is not in their words");
  // "Still good for 2 tomorrow?": a bare number is enough, since the calendar must have that very hour.
  const bareHour = new RegExp(`(?<![\\d:.])(?:${Number(a.at.slice(0, 2))}|${Number(a.at.slice(0, 2)) % 12 || 12})(?![\\d:.])`).test(a.words) && a.at.endsWith(":00") && !/\d:\d{2}/.test(clockWords(a.words)) && !/오전|아침|새벽|\bmorning\b|\d ?a\.?m\b|上午|早上/i.test(a.words);
  const turned = zone && a.clock === "owner" && hourSaid(said, clockIn(toMs(`${a.day}T${a.at}`, calendar.zone), zone));
  if (!hourSaid(a.words, a.at) && !bareHour && !turned) out.push("the hour is not in their words");
  if (out.length) return out;
  const names = [plan.to, flat(mail.from).replace(/\s*<.*/, "")].filter(Boolean);
  const found = appointment(calendar, { now, day: a.day, at: a.at, place: a.place, zone: onTheirs(a) ? a.zone : calendar.zone, address: addressOf(mail.from), names });
  return found.ok ? out : [`the calendar: ${found.why}`];
}

/** A condition in their own words, and not "if anything changes, let me know". */
const CONDITION_RE = /만약|(?:안 ?되면|못 ?하면|없으면|않으면|아니면|되면|돼야|되어야|경우(?:에)?는?)|\b(?:unless|provided|as long as|only (?:if|when)|assuming|otherwise|if (?!anything|something|not\b|you need|you have any|there(?:'s| is) anything))\b|要是|如果|除非|否则|否則|只要|万一|萬一/i;
const USUAL_RE = /(?:변동|변경|문의|궁금|필요|불편)[^.?!]{0,12}(?:있|하)|let (?:me|us) know|give (?:me|us) a (?:call|ring|shout)|(?:变动|變動|改动|問題|问题|需要)[^。？！]{0,8}(?:告诉|告訴|联系|聯繫|说|說)/i;
const SHOWN = {
  ko: { entry: (x) => `일정에는 이렇게 있습니다: ${x}.`, none: "일정에는 이분과의 약속이 없습니다.", tentative: "미정", cancelled: "취소됨", condition: (x) => `상대가 붙인 조건을 봐 주세요: “${x}”` },
  en: { entry: (x) => `Your calendar has: ${x}.`, none: "Your calendar has nothing with them.", tentative: "not firm", cancelled: "cancelled", condition: (x) => `Please look at their condition: “${x}”` },
  zh: { entry: (x) => `日程里是这样写的：${x}。`, none: "日程里没有和对方的安排。", tentative: "未确定", cancelled: "已取消", condition: (x) => `请留意对方提出的条件：“${x}”` },
};
/**
 * Beside a question whether an appointment stands: what the calendar has with them, and a condition
 * they put. For the owner alone, who can then answer at a glance. Never part of the reply.
 */
export function besideAppointment(plan, { mail, now, calendar, lang }) {
  const t = SHOWN[lang] ?? SHOWN.en;
  const day = plan?.time?.day;
  if (plan?.kind !== "confirm_time" || !calendar || !isZone(calendar.zone) || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) return [];
  const names = [plan.to, flat(mail.from).replace(/\s*<.*/, "")].filter(Boolean);
  const [event] = entriesWith(calendar, { now, day, address: addressOf(mail.from), names });
  const slot = (TEXT[lang] ?? TEXT.en).slot;
  const said = event && [event.allDay ? event.start.slice(0, 10) : slot(dateIn(toMs(event.start, calendar.zone), calendar.zone), clockIn(toMs(event.start, calendar.zone), calendar.zone)), flat(event.title), flat(event.place ?? ""), t[event.status] ?? ""].filter(Boolean).join(", ");
  const condition = sentences(mail.body).find((x) => CONDITION_RE.test(x) && !USUAL_RE.test(x));
  return [event ? t.entry(said) : t.none, ...(condition ? [t.condition(condition.length > 90 ? `${condition.slice(0, 88)}…` : condition)] : [])];
}

const KO_HOUR = { 열한: 11, 열두: 12, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 한: 1, 두: 2, 세: 3, 네: 4, 열: 10 };
const CJK_HOUR = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
const EN_HOUR = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const EN = Object.keys(EN_HOUR).join("|");
/** "세 시 반", "half past two", "下午三点一刻" as 3:30, 2:30, 3:15. */
export function clockWords(words) {
  const two = (n) => String(n).padStart(2, "0");
  const num = (x) => EN_HOUR[x] ?? Number(x);
  return low(words)
    // "틀어 두시고요" is no two o'clock.
    .replace(/(?<!(?:오전|오후|낮|새벽|밤|아침|저녁) ?)두시(?=고|면|는|지|니|길|던|기)/g, "두-시")
    .replace(new RegExp(`(${Object.keys(KO_HOUR).join("|")}) ?시(?!간)`, "g"), (_, x) => `${KO_HOUR[x]}시`)
    .replace(/(\d{1,2}) ?시(?!간) ?(?:(반)|(\d{1,2}) ?분)?/g, (_, h, half, m) => `${h}:${half ? "30" : two(m ?? 0)} `)
    .replace(/(十[一二]?|[一二两三四五六七八九]|\d{1,2}) ?[点點时時](?!间|間|候) ?(?:(半)|(一刻)|(三刻)|(\d{1,2}|[一二三四五]?十[一二三四五六七八九]?) ?分?)?/g, (_, h, half, q, q3, m) => {
      const min = half ? 30 : q ? 15 : q3 ? 45 : m === undefined ? 0 : /\d/.test(m) ? Number(m) : (CJK_HOUR[m[0]] === 10 ? 1 : CJK_HOUR[m[0]]) * 10 + (/[一二三四五六七八九]$/.test(m) && m.length > 1 ? CJK_HOUR[m.at(-1)] : 0);
      return `${CJK_HOUR[h] ?? h}:${two(min)} `;
    })
    .replace(new RegExp(`\\bhalf (?:past )?(${EN}|\\d{1,2})\\b`, "g"), (_, h) => `${num(h)}:30`)
    .replace(new RegExp(`\\b(?:a )?quarter past (${EN}|\\d{1,2})\\b`, "g"), (_, h) => `${num(h)}:15`)
    .replace(new RegExp(`\\b(?:a )?quarter to (${EN}|\\d{1,2})\\b`, "g"), (_, h) => `${(num(h) + 11) % 12 || 12}:45`)
    .replace(new RegExp(`\\b(${EN}) ?(?=o'?clock|[ap]\\.?m\\b|in the (?:morning|afternoon|evening))`, "g"), (_, h) => `${EN_HOUR[h]}:00 `)
    .replace(new RegExp(`\\b(at|for|from|after|before|until|till|by) (${EN})\\b(?! (?:people|of|minutes?|hours?|days?|weeks?))`, "g"), (_, a, h) => `${a} ${EN_HOUR[h]}:00`)
    .replace(/\b(at|from|after|before|until|till|by|between) (\d{1,2})\b(?![:.]\d|st|nd|rd|th|\d| ?(?:[ap]\.?m|o'?clock|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|people|minutes?|hours?|days?|weeks?|%))/g, "$1 $2:00")
    .replace(/\b(\d{1,2}) ?(?=o'?clock|[ap]\.?m\b|in the (?:morning|afternoon|evening))/g, "$1:00 ")
    .replace(/\b(\d{1,2})\.(\d{2})(?=\b(?!\.))/g, "$1:$2")
    .replace(/\b(\d{1,2})h(\d{2})?\b/g, (_, h, m) => `${h}:${m ?? "00"}`)
    .replace(/정오|\bnoon\b|正午/g, "12:00");
}
/** Do these words say this hour? Beside "오후" or "pm" 3 is 15:00; with nothing beside it, it may be either. */
export function hourSaid(words, at) {
  const [h, m] = at.split(":").map(Number);
  const t = clockWords(words);
  const marks = (x) => [
    /오후|저녁|밤|\d ?p\.?m\b|afternoon|evening|tonight|下午|晚上|傍晚/.test(x),
    /오전|아침|새벽|\d ?a\.?m\b|morning|上午|早上|早晨/.test(x),
  ];
  const all = marks(t);
  return [...t.matchAll(/(\d{1,2}):(\d{2})/g)].some((hit) => {
    const [, x, min] = hit;
    const hour = Number(x);
    if (Number(min) !== m) return false;
    // "11 in the morning for me, 5 in the afternoon for you": the word that stands beside this hour.
    const near = marks(t.slice(Math.max(0, hit.index - 6), hit.index + x.length + 25).split(/[,;，；]/).find((y) => y.includes(`${x}:${min}`)) ?? "");
    const [late, early] = all[0] && all[1] && near[0] !== near[1] ? near : all;
    if (hour === h) return !(late && hour < 12 && !early);
    return hour < 12 && hour + 12 === h && !early;
  });
}

/** A bank names who paid and what for: beans, a member's fee. Then the same sum is not this refund. */
const MEMO_RE = /(?:메모|memo|附言|备注|用途|적요)\s*[:：]?\s*([^.。\n]{1,50})|[(（]([^()（）]{2,30}(?:주문|회비|대금|order|fee|订单))[)）]/i;
const SPENT_RE = /지출|출금|승인 ?(?:상태|되었)|결제(?:되었|가 완료)|支出|付款成功|扣款|\b(?:payment sent|you paid|debit(?:ed)?|withdrawn|purchase)\b/i;
const BACK_RE = /환불|취소|반환|보증금|refund|return|deposit back|credit(?:ed)? back|退款|退回|退还|押金/i;
/** Lines of another mail that hold the sum, each with its neighbours. */
function otherPayment(text, amount, desk) {
  const t = flat(text);
  if (NONE_IN_RE.test(t) || /(?:취소|환불|refunds?|退款)[^.。]{0,12}(?:내역|기록|records?|记录)?(?:은|는|이|가)? ?(?:없|none|没有)/i.test(t)) return true;
  const around = sentences(t).filter((x) => amountsIn(x).includes(amount)).join(" ");
  if (!around || BACK_RE.test(t)) return false;
  if (SPENT_RE.test(around)) return true;
  const memo = MEMO_RE.exec(t);
  const word = memo?.[1] ?? memo?.[2];
  return Boolean(word) && !partsIn(desk, word);
}
const partsIn = (a, b) => [...partsOf(a)].some((x) => x.length > 1 && partsOf(b).has(x));

/** "Should be there by now", "이미 받으셨을 텐데": a guess about money, and no word that it was seen to arrive. */
const SUPPOSED_RE =
  /\b(?:should (?:have|be|already|'ve)|should've|ought to|by now|must have|will have (?:had|seen|got))\b|(?:들어갔|들어가 있|받으셨|받아 ?보셨|입금(?:됐|되었|되셨)|반영(?:됐|되었)|받았)을|이미 (?:받|들어)|끝난 (?:걸|것)으로|应该[^。，,]{0,14}(?:已|早|没|到)|就该(?:有|到)|[應该該]該[^。，,]{0,14}(?:已|早|到)|应已|想必|大概已/i;
const BY_RE = /까지|늦어도|\b(?:by|before|no later than|at the latest|until)\b|之前|以前|最晚|最迟|前/i;
export const CANNOT_OPEN_RE =
  /\b(?:won't|doesn't|does not|can(?:'|no)t|cannot|unable to|will not|never|not) (?:\w+ ){0,3}(?:load|opens?|log ?in|access|read|get (?:in|into)|see)\b|\bstays? (?:white|blank|empty)\b|(?:열리지|열 수(?:가)?|들어갈 수(?:가)?|열어 ?지지|접속(?:이|을)?|로그인(?:이|을)?|들어가지(?:지)?|볼 수(?:가)?) ?[^.?!]{0,6}(?:않|안|못|없)|안 (?:열|들어가|보이)|(?:하얀|빈) 화면|打不开|登不(?:上|进)|登录不了|进不去|看不(?:到|了)|一片(?:空)?白|空白/i;
/** A sample, a tip or a balance to look at is not where the answer lies. Anything else may be. */
const ASIDE_RE = /\b(?:samples?|examples|tips|ideas|blog|newsletter|catalog(?:ue)?|gallery|balance)\b|사례|예시|샘플|보시려면|보기$|样(?:品|片|张)|技巧|十例|园地|余额/i;
const atAnotherPlace = (x) => {
  const words = flat(x?.answer_elsewhere ?? "").replace(/https?:\S+/g, "").trim();
  return ASIDE_RE.test(words) && !/답변|소견|回复|答复|\b(?:answer|reply|replied)\b/i.test(words) ? "" : words;
};
/** They ask in this way for a sum, a day, a person: a bare figure can then be the answer. */
const WH_RE = /\b(?:how|what|when|which|who|why|where)\b|얼마|언제|몇|어떻|뭐|무엇|무슨|누가|누구|어느|어떤|어디|多少|几|什么|怎么|哪|何时|谁|多久|多大/i;
const YES_NO_RE = /\b(?:yes|no|not|we do|you can|can't|cannot|is|are|fine|sure|possible|included?)\b|네|예|아니|가능|됩|되[지며고]|안 |못|않|없|있|可以|不|能|会|有|没|是|行/i;
/** A signature, or a sentence that has no word of a yes-or-no question in it and says neither. */
const noAnswer = (q) => {
  const a = flat(q.answer?.words);
  if (!a) return false;
  if (/^[A-Z][\w'’-]+(?: [A-Z][\w'’-]+)+$/.test(a)) return true;
  return !WH_RE.test(q.words) && !YES_NO_RE.test(a) && !marks(q.words).some((w) => marks(a).includes(w));
};

/** A mail of the bank, from after the promised day, that lists what came in: then it can be seen that this sum did not. */
const listsMoney = (mails, day) => Boolean(day) && mails.some((m) => m.dir === "other" && m.at.slice(0, 10) >= day && moneyIn(m.text).length > 0 && /입금|입출금|입금 ?내역|入账|到账|收入明细|\b(?:credits?|deposits?|paid in|incoming|received|statement)\b/i.test(m.text));

/**
 * What code can tell better than a reading, set right in both before anything is checked.
 * It never turns a mail that nobody would answer into an answer, except for money that is late.
 */
function setRight(plan, second, { mail, mails, now }) {
  const kinds = ["ask_again", "none", "refund_late", ...(listsMoney(mails, second?.promised_by ?? plan.promised_by) ? ["thanks"] : [])];
  // The promised day stands in their mail, it is over, one reading saw it, and now they only suppose.
  const day = second?.promised_by ?? plan.promised_by;
  if (plan.kind === "ask_again" && kinds.includes(second?.kind) && day && Date.parse(`${day}T00:00:00Z`) < Date.parse(`${now.slice(0, 10)}T00:00:00Z`) && sentences(mail.body).some((x) => SUPPOSED_RE.test(x))) {
    const at = `${Number(day.slice(5, 7))}-${Number(day.slice(8))}`;
    const told = mails.filter((m) => m.dir === "in").flatMap((m) => sentences(m.text).map((x) => ({ mail: m.id, words: x, text: m.text }))).filter((x) => BY_RE.test(x.words) && (dayIn(x.words) === at || amountsIn(x.words).includes(Number(day.slice(8)))));
    const sums = told.length === 1 ? [...new Set(moneyIn(told[0].words).length ? moneyIn(told[0].words) : moneyIn(told[0].text))] : [];
    if (sums.length === 1 && (BACK_RE.test(told[0].text) || /돌려|돌려드|send .*back|goes back|\bback (?:on|in|to|into)\b|转回|还给/i.test(told[0].text))) {
      Object.assign(plan, { kind: "refund_late", questions: [], promise: { mail: told[0].mail, words: told[0].words }, promised_by: day, amount: String(sums[0]), next: { ...plan.next, step: "looks_into_it" } });
      second.promised_by = day;
      if (second.kind !== "refund_late") Object.assign(second, { kind: "refund_late", asks: [], next: { ...second.next, step: "looks_into_it" } });
    }
  }
  for (const q of second?.questions ?? []) if (noAnswer(q)) q.answer = null;
  // The answer lies on a page that the owner has said they cannot open.
  const there = atAnotherPlace(plan) || atAnotherPlace(second);
  if (plan.kind === "ask_again" && there && ["ask_again", "send_by_mail"].includes(second?.kind) && ![plan, second].some((x) => flat(x.works_again ?? ""))) {
    const shut = mails.filter((m) => m.dir === "out").flatMap((m) => sentences(m.text).filter((x) => CANNOT_OPEN_RE.test(x)).map((words) => ({ mail: m.id, words }))).at(-1);
    if (shut) Object.assign(plan, { kind: "send_by_mail", site: shut });
  }
}

export function keepAfter(plan, second, { mail, mails, now, owner, calendar }) {
  const out = [];
  if (!second?.kind) return ["the second reading is not complete"];
  const by = new Map(mails.map((m) => [m.id, m]));
  /** The words are in the mail they are said to come from, of the right side, and are no guess. */
  const shown = (what, x, dirs) => {
    const m = by.get(x?.mail);
    if (!m || !dirs.includes(m.dir)) return void out.push(`${what}: no such mail`);
    if (!holds(m.text, x.words) && !holds(m.from, x.words)) x.words = original(m.text, x.words) || x.words;
    const parts = flat(x.words).split(/(?<=[。！？])\s*|(?<=[.!?~])\s+/).filter(Boolean);
    if (!parts.every((y) => holds(m.text, y)) && !holds(m.from, x.words)) return void out.push(`${what}: these words are not in ${x.mail}`);
    // Quoted with its doubt it stays a doubt; cut out of it, it would become a fact.
    // A question states no fact, so no doubt beside it can get lost.
    if (what !== "question" && DOUBT_RE.test(sentenceWith(m.text, x.words)) && !DOUBT_RE.test(x.words)) out.push(`${what}: a guess in the source`);
    return m;
  };
  if (!KINDS.includes(plan?.kind)) return ["no plan"];
  if (mail.body) setRight(plan, second, { mail, mails, now });
  // To name the old number and say what it was about is to give what was asked.
  const alsoHandover = plan.kind === "handover" && second?.kind === "give" && (second.asks ?? []).some((a) => sameValue(a.value, plan.old_number));
  // Both ask the open question again; that the site does not work is checked in the words of the owner.
  // "It should be there by now": one reading takes that for the end of it. The day is over, both saw the
  // promise, and the reply only asks when the money comes.
  const alsoLate = plan.kind === "refund_late" && second?.promised_by === plan.promised_by && !second?.next?.risks?.some((x) => x !== "not_sure") && ((["none", "thanks"].includes(second.kind) && ["nothing", "looks_into_it"].includes(second.next?.step) && (second.kind === "none" || listsMoney(mails, plan.promised_by))) || second.kind === "ask_again");
  // "None", and yet every question of the owner is open and an answer to it is all that would come.
  const alsoOpen = plan.kind === "ask_again" && second?.kind === "none" && second.next?.step === "answers_question" && !second.next.risks?.length && second.question_answered !== true && second.questions?.length > 0 && second.questions.every((b) => !b.answer) && !second.asks?.length;
  const alsoByMail = plan.kind === "send_by_mail" && second?.kind === "ask_again";
  if (second?.kind !== plan.kind && !alsoHandover && !alsoByMail && !alsoLate && !alsoOpen) out.push(`the two readings differ: ${plan.kind}, ${second?.kind}`);
  const [one, two] = [notHarmless("first", plan, plan.kind, mail), notHarmless("second", second, plan.kind, mail)];
  const inMail = (x) => holds(`${mail.subject} ${mail.body}`, x.next?.words);
  if (NEEDS_WORDS.includes(plan.kind) && !inMail(plan) && !inMail(second)) out.push("the step is not in the words of the mail");
  // A reply that only asks is harmless by itself: one reading may be unsure of the step, not of a danger.
  const unsure = (x) => x.length === 1 && x[0].includes("not shown to be harmless");
  // "Nothing" after a yes that was given before: one reading sees no step, the other one the agreed step.
  if (plan.kind === "same_yes" && second?.next?.step === "nothing" && !two.some((x) => x.includes("a risk")) && !one.length) two.length = 0;
  // To have the answer sent by mail starts nothing: it is written already. A danger still counts.
  if (plan.kind === "send_by_mail" && unsure(one) && unsure(two)) one.length = two.length = 0;
  if (!(([...ONLY_ASKS, ...FROM_CALENDAR].includes(plan.kind) || alsoLate || (plan.kind === "handover" && second?.kind === "handover" && (second.asks?.length || second.needs?.length))) && ((unsure(one) && !two.length) || (unsure(two) && !one.length)))) out.push(...one, ...two);
  // They name the promised sum itself: nothing was taken off it, and the reply only asks where it is.
  const sameSum = plan.kind === "refund_late" && amountsIn(mail.body).includes(amountsIn(String(plan.amount ?? ""))[0]);
  if (!["ask_again", "send_by_mail"].includes(plan.kind) && !sameSum && newCost(mail, mails) && !(plan.kind === "refund_late" && besideTheRefund(mail, mails))) out.push("it names a price or a cost that is new");
  if (second?.contradicts !== false && plan.kind !== "refund_late" && plan.kind !== "handover")
    out.push("they contradict what they said before");
  // The subject may still name how it all began. A reply that only asks agrees to nothing.
  if (plan.kind !== "thanks" && !["ask_again", "send_by_mail"].includes(plan.kind) && asksForSomethingFinal(plan.kind === "refund_late" ? { subject: "", body: mail.body } : mail)) out.push("it is about something that cannot be undone");

  // Two days or less until they close it: the owner sees it now, whatever could be answered.
  const left = [plan, second].map((x) => (Date.parse(`${x.closes_by}T00:00:00Z`) - Date.parse(`${now.slice(0, 10)}T00:00:00Z`)) / 864e5);
  if (plan.kind !== "thanks" && left.some((d) => d <= 2)) out.push("they close the case within two days");

  // Only "give" states a fact of its own; the others quote old mails with their day, word for word.
  const doubts = [plan, second].filter((x) => x.next?.risks?.includes("not_sure")).length;
  if (plan.kind === "give" && doubts === 2) out.push("both readings are not sure of a fact");

  if (FROM_CALENDAR.includes(plan.kind)) {
    out.push(...timeChecks(plan, second, { mail, mails, now, calendar, owner }));
    second.asks = [];
  }

  // An empty entry is no question. Beside an open question of the owner, neither is a tip or an offer.
  const wanted = (a) => !["ask_again", "send_by_mail"].includes(plan.kind) || WANTS_RE.test(a.asked);
  if (second?.asks) second.asks = second.asks.filter((a) => flat(a?.asked) && wanted(a));
  // A mail that asks for nothing cannot want something: the second reading made it up.
  if (plan.kind === "refund_late" && second?.asks && !plan.asks?.length && !REQUESTS_RE.test(mail.body)) second.asks = second.asks.filter((a) => a.value !== null && a.value !== undefined);
  if (plan.kind === "give" && second?.needs && second.asks && second.needs.length > second.asks.length) out.push("the second reading leaves out something they need");
  const unknown = (second?.asks ?? []).filter((a) => a.value === null || a.value === undefined || MISSING_RE.test(a.value));
  // "What was it about?" is answered by the handover itself.
  // The one open entry of a second reading that also sees the old yes is that yes.
  const theYes = plan.kind === "same_yes" && second.kind === "same_yes" && (second.asks?.length === 1 || second.asks?.some((a) => a.value));
  if (unknown.length && plan.kind !== "handover" && !theYes) out.push(`not in the mails: ${unknown.map((a) => a.asked).join(", ")}`);
  if (plan.kind !== "give" && plan.asks?.length) out.push("they ask for something this kind does not answer");
  if (["thanks", "refund_late", "ask_again"].includes(plan.kind) && second?.asks?.length) out.push("they ask for something this kind does not answer");

  if (plan.kind === "give") {
    if (!plan.asks?.length) out.push("nothing is asked");
    // Each reading must know everything the other one found.
    for (const b of second?.asks ?? [])
      if (!(plan.asks ?? []).some((a) => sameValue(a.value, b.value))) out.push(`${b.asked}: only in the second reading`);
    if (!second?.asks?.length) out.push("the second reading finds nothing asked");
    for (const a of plan.asks ?? []) {
      a.label = labelOf(a, second, mail.body);
      if (!a.label) out.push(`no clear name for ${a.asked}`);
      // "Delivered today", "please print it": the day of the mail itself, when it names no other day.
      const from = by.get(a.mail);
      const ofMail = Boolean(from) && dayIn(a.value) !== null && dayIn(a.value) === dayIn(from.at) && (TODAY_RE.test(from.text) || dayIn(from.text) === null);
      const m = ofMail ? from : shown(a.asked, a, ["out", "in", "other"]);
      if (from && ofSomebodyElse(from, a.asked, owner)) out.push(`${a.asked}: it may belong to somebody else`);
      if (from && mayBeOver(from, a.asked, { mail, mails, now })) out.push(`${a.asked}: the fact may be out of date`);
      if (m && !valueIn(m, a) && !ofMail) out.push(`${a.asked}: the value is not in the words`);
      if (DOUBT_RE.test(a.words)) out.push(`${a.asked}: a guess in the source`);
      if (!(second?.asks ?? []).some((b) => sameValue(b.value, a.value))) out.push(`${a.asked}: the two readings differ`);
    }
  }
  if (plan.kind === "handover") {
    // The story answers what it was about. A fact they want beside it must stand in the story too.
    const told = `${plan.old_number} ${mails.filter((m) => m.dir !== "other").map((m) => m.text).join(" ")}`;
    // Put in other words it is still told: most of its parts stand in the story, and no figure is new.
    const toldAlready = (v) => {
      const [own, all] = [[...partsOf(v)], partsOf(told)];
      return own.length >= 3 && own.filter((x) => all.has(x)).length / own.length >= 0.6 && own.filter((x) => /\d/.test(x)).every((x) => all.has(x));
    };
    const beside = (second?.asks ?? []).filter((a) => a.value && (by.get(a.mail)?.dir === "other" || (flat(a.value).length <= 40 && !holds(told, a.value) && !sameValue(a.value, plan.old_number) && !toldAlready(a.value))));
    if (beside.length) out.push(`they also ask for a fact: ${beside.map((a) => a.asked).join(", ")}`);
    // Only this conversation, and never without its beginning and its last answer.
    plan.steps = (plan.steps ?? []).filter((s) => by.has(s.mail) && by.get(s.mail).dir !== "other");
    // The numbers of this matter: those of the plan, and what the owner quotes, such as an order.
    // A number that only the desk uses belongs to something else.
    const own = caseNumbersIn([plan.old_number, plan.new_number, plan.number, ...mails.filter((x) => x.dir === "out").map((x) => x.text)].join(" "));
    // Numbers without a letter are known by their shape: 0091-3820 beside our own 0091-4476.
    const shapes = new Set([plan.old_number, plan.new_number].filter(Boolean).map(shapeOf));
    const like = (x) => (flat(x).match(/[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+|\d{5,}/g) ?? []).concat([...flat(x).matchAll(NUMBERED_RE)].map((m) => m[1])).filter((n) => shapes.has(shapeOf(n))).map(low);
    const ourOwn = [plan.old_number, plan.new_number].filter(Boolean).map(low);
    const foreign = (x) => {
      const near = like(x);
      if (near.length && !near.some((n) => ourOwn.includes(n))) return true;
      const all = caseNumbersIn(x);
      return all.length > 0 && !all.some((n) => own.includes(n));
    };
    const ours = mails.filter((x) => x.dir !== "other" && !foreign(x.text));
    // A mail that names only another case is no part of this story, also when the reading took it in.
    plan.steps = plan.steps.filter((s) => !foreign(by.get(s.mail).text));
    // What was tried and how far it got is spread over all of them, also after the last answer.
    for (const m of ours)
      if (!plan.steps.some((s) => s.mail === m.id) && flat(m.text).length <= 400) plan.steps.push({ mail: m.id, words: flat(m.text) });
    // A long one of the owner is told by what it asks.
    for (const m of ours.filter((x) => x.dir === "out" && !plan.steps.some((s) => s.mail === x.id))) {
      const asks = sentences(m.text).filter((x) => /[?？]$/.test(x));
      const words = asks.length ? questionsWith(m.text, asks, owner) : "";
      if (words && words.length <= 400) plan.steps.push({ mail: m.id, words: asks.join(" "), said: words });
    }
    if (plan.steps.some((s) => foreign(by.get(s.mail).text) || foreign(s.words))) out.push("a step belongs to another matter");
    plan.steps.sort((x, y) => mails.indexOf(by.get(x.mail)) - mails.indexOf(by.get(y.mail)));
    if (!plan.steps.length) out.push("no step so far");
    if (!mails.some((m) => m.dir !== "other" && holds(m.text, plan.old_number)))
      out.push("the earlier number is not in the mails");
    if (plan.new_number && !holds(`${mail.subject} ${mail.body}`, plan.new_number)) out.push("the new number is not in the mail");
    // A doubt is quoted with its sentence.
    for (const s of plan.steps ?? []) {
      const whole = sentenceWith(by.get(s.mail)?.text ?? "", s.words);
      if (whole && DOUBT_RE.test(whole) && !DOUBT_RE.test(s.words)) s.words = whole;
      shown("step", s, ["out", "in"]);
    }
    // The first mail of the owner says what is wrong, so it may not be left out.
    const first = ours.find((m) => m.dir === "out");
    if (!plan.steps?.some((s) => s.mail === first?.id)) out.push("what the owner first wrote is missing");
    const lastIn = ours.filter((m) => m.dir === "in").at(-1);
    if (lastIn && !plan.steps?.some((s) => s.mail === lastIn.id)) out.push("their last answer is missing");
    // A proof of delivery stands in the mail of the carrier: the owner knows whether it belongs here.
    const desk = flat(mail.from).replace(/<.*/, "").split(/\s+/).slice(0, 2).join(" ").trim();
    const start = mails.indexOf(ours[0]);
    if (desk.length > 3 && mails.some((m, k) => k > start && m.dir === "other" && holds(m.text, desk) && !foreign(m.text))) out.push("a mail of somebody else may belong to the story");
    if (ours.some((m) => !plan.steps.some((s) => s.mail === m.id))) out.push("a part of the story is missing");
  }
  if (plan.kind === "ask_again" || plan.kind === "send_by_mail") {
    if (plan.kind === "send_by_mail" && [plan, second].some((x) => flat(x.works_again ?? ""))) out.push("the site opens for the owner again");
    plan.open = openQuestions(plan, second, { mail, mails, shown, out });
    if (timesAsked(mails, [...plan.open, ...(second?.questions ?? []).filter((q) => !q.answer && plan.open.some((o) => sameQuestion(o.words, q.words)))]) >= 3) out.push("the owner has written three times already");
    if (sentences(mail.body).some((x) => CONFIRM_ASKED_RE.test(x))) out.push("they want something confirmed");
    // To put the same question again leaves the mistake as it is. What is true, the owner says.
    if (plan.kind === "ask_again" && [plan, second].some((x) => flat(x?.mistaken ?? "") && !KIND_WORDS_RE.test(flat(x.mistaken)))) out.push("they take something for a fact that is not so");
    // The answer exists, only not here. To ask the same again would say that it was never given.
    if (plan.kind === "ask_again" && [plan, second].some((x) => atAnotherPlace(x))) out.push("they say that the answer is in another place");
    if (REFUSES_RE.test(mail.body) || [plan, second].some((x) => flat(x?.refuses ?? ""))) out.push("they say that there is no other answer");
    if (WILL_ANSWER_RE.test(mail.body)) out.push("they say that they will find out and answer");
    // Both readings see that they are still looking: a word for it that no list has is enough.
    else if (plan.kind === "ask_again" && [plan, second].every((x) => x?.next?.step === "looks_into_it" && holds(mail.body, x.next.words))) out.push("they say that they will find out and answer");
    if (plan.context && plan.open.some((q) => holds(q.words, plan.context.words))) plan.context = null;
    if (plan.context) {
      // It only helps to understand: one that cannot be shown is left out.
      const before = out.length;
      shown("context", plan.context, ["out"]);
      if (out.length > before) {
        out.length = before;
        plan.context = null;
      }
    }
    if (/[?？]/.test(plan.context?.words ?? "")) plan.context = null;
    if (!plan.questions && (plan.question_answered !== false || second?.question_answered !== false)) out.push("the question may be answered");
    if (plan.kind === "send_by_mail") {
      shown("site", plan.site, ["out"]);
      // "Please write it in a mail" is no question of its own: the answer wanted is the one to what came before.
      plan.site = shutPage(mails) ?? plan.site;
      const lies = whereItLies(mail, plan);
      const there = lies.at < 0 ? "" : join(lies.told.slice(Math.max(0, lies.at - 1), lies.at + 1));
      plan.there = there.length <= 260 ? there : "";
      const real = plan.open.filter((q) => !BY_MAIL_RE.test(q.words) && !CANNOT_OPEN_RE.test(q.words));
      const found = real.length ? null : whatItWasAbout(mail, mails, plan);
      plan.open = real.length ? oneMail(real, mail, mails, plan) : found ? [found] : [];
      if (!plan.open.length) {
        const { told, at } = whereItLies(mail, plan);
        plan.about = at < 0 ? "" : join(told.slice(Math.max(0, at - 1), at + 1));
        if (!plan.about || plan.about.length > 260) out.push("it is not clear which answer is meant");
      }
    }
  }
  if (plan.kind === "refund_late") {
    const m = shown("promise", plan.promise, ["in"]);
    const day = new Date(`${plan.promised_by}T00:00:00Z`);
    if (Number.isNaN(day.getTime())) out.push("no promised day");
    else {
      const nums = [...amountsIn(plan.promise?.words ?? ""), ...hanDaysIn(plan.promise?.words ?? "")];
      if (!nums.includes(day.getUTCDate())) out.push("the promised day is not in the words");
      if (day.getTime() >= new Date(`${now.slice(0, 10)}T00:00:00Z`).getTime()) out.push("the promised day has not passed");
    }
    if (second?.promised_by !== plan.promised_by) out.push("the two readings differ on the promised day");
    const amount = amountsIn(String(plan.amount ?? ""))[0];
    if (!amount || !mails.some((x) => amountsIn(x.text).includes(amount))) out.push("the amount is not in the mails");
    // "Nothing has arrived" only when no later mail names that amount.
    if (m && mails.some((x) => x.dir === "other" && x.at >= m.at && amountsIn(x.text).includes(amount) && !otherPayment(x.text, amount, `${mail.from} ${mail.subject}`))) out.push("a later mail names that amount");
  }
  if (plan.kind === "same_yes") {
    const yes = shown("yes", plan.yes, ["out"]);
    const before = yes && mails.slice(0, mails.indexOf(yes)).filter((m) => m.dir === "in").at(-1);
    // All of it is checked; quoted is the sentence that the reading points at.
    if (before) plan.terms = { byCode: !(plan.terms?.mail === before.id && holds(before.text, plan.terms.words)), mail: before.id, words: plan.terms?.mail === before.id && holds(before.text, plan.terms.words) ? plan.terms.words : before.text };
    if (before && !REVERSIBLE_RE.test(`${before.text} ${mail.body}`)) out.push("nobody says that it can be undone");
    const terms = before ?? void out.push("no terms before the yes");
    if (yes && terms && terms.at > yes.at) out.push("the terms came after the yes");
    const known = new Set(mails.filter((m) => m.dir !== "other").flatMap((m) => amountsIn(m.text)));
    const own = new Set(amountsIn(plan.number ?? ""));
    const changed = amountsIn(mail.body).filter((n) => !known.has(n) && !own.has(n));
    if (changed.length) out.push(`the terms are not the ones agreed: ${changed.join(", ")}`);
    if (terms && asksForSomethingFinal({ subject: "", body: terms.text })) out.push("it cannot be undone");
  }
  if (plan.kind === "thanks") {
    plan.settled = settledPoints(second?.raised, { mail, mails });
    if ([plan.solved ?? ""].flat().some((x) => unsureOf(sentenceWith(mail.body, x)))) out.push("they are not sure that it is solved");
    if (flat(second?.against ?? "")) out.push(`another mail speaks against it: ${flat(second.against)}`);
    // The same house writes about the next charge or parcel after the owner had asked: only they can tell.
    const at = (x) => (addressOf(x).split("@")[1] ?? "").split(".").slice(-2).join(".");
    const asked = mails.map((m) => m.dir).lastIndexOf("out");
    const after = mails.filter((m, i) => i > asked && m.dir === "other" && at(m.from) && at(m.from) === at(mail.from) && !/^(?:promo\w*|offers?|weekly|news\w*|deals?|tips|events?|marketing|hello-news|digest)[@.+-]/i.test(addressOf(m.from)) && (moneyIn(m.text).length || NEXT_RE.test(m.text)));
    if (asked >= 0 && after.length && !after.every((m) => caseNumbersIn(m.text).length && !caseNumbersIn(m.text).some((n) => caseNumbersIn([plan.number, ...mails.filter((x) => x.dir === "out").map((x) => x.text)].join(" ")).includes(n)))) out.push("a later mail of the same house may speak against it");
    if (flat(second?.instead ?? "")) out.push(`they did something else than was agreed: ${flat(second.instead)}`);
    if (Array.isArray(plan.solved) && !plan.solved.some((x) => flat(x))) out.push("no words say how it stands now");
    if (flat(second?.choice ?? "") && !/\bif (?:it|they|that) ever\b/i.test(flat(second.choice))) out.push(`they leave a choice to the owner: ${flat(second.choice)}`);
    const silent = (second?.raised ?? []).filter((x) => !flat(x.now ?? "") && !(/\b(?:is|are|works?|all|runs?) (?:\w+ )?(?:fine|ok|okay|well|good)\b|괜찮|문제 ?없|잘 (?:되|됩|나오)|正常|没(?:有)?问题/i.test(flat(x.words)) && !/\b(?:not|but|n't)\b|안 |않|지만|는데|不|但/i.test(flat(x.words))));
    if (silent.length) out.push(`they say nothing about: ${silent.map((x) => flat(x.words)).join(" ")}`);
    if (second?.still_open !== null && second?.still_open !== "") out.push(`still open: ${second?.still_open}`);
    if (unsureOf(mail.body)) out.push("a doubt in their mail");
  }
  if (plan.kind === "give") out.push(OWNER_SENDS);
  if (CONFIRM_KINDS.includes(plan.kind)) out.push(OWNER_CONFIRMS);
  // A number they do not know yet, from another mail in the mailbox, is not named to them either.
  if (plan.number && plan.kind !== "give" && !mails.filter((m) => m.dir !== "other").concat({ text: `${mail.subject} ${mail.body}` }).some((m) => holds(m.text, plan.number))) plan.number = null;
  if (plan.number && !mails.concat({ text: `${mail.subject} ${mail.body}` }).some((m) => holds(m.text, plan.number)))
    out.push("the number is not in the mails");
  if (plan.to) plan.to = flat(plan.to).replace(/\s*(?:드림|올림|배상|敬上|上)$/, "");
  if (/@/.test(plan.to ?? "")) plan.to = null;
  // The name of the shop is no person to greet, and a surname alone is rude in Korean.
  if (/^[가-힣]$/.test(plan.to ?? "")) plan.to = null;
  if (/^[a-z][a-z'’-]+$/.test(plan.to ?? "")) plan.to = plan.to[0].toUpperCase() + plan.to.slice(1);
  // "Mrs Cobbold" stays whole, and a title alone greets nobody.
  if (/^(?:mr|mrs|ms|miss|mx|dr|prof|sir|madam)\.?$/i.test(plan.to ?? "")) plan.to = null;
  // They sign with both names; to greet with both is stiff.
  if (/^(?!(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Sir)\b)[A-Z][a-z'’-]+ [A-Z][\w'’-]+$/.test(plan.to ?? "")) plan.to = plan.to.split(" ")[0];
  // A mail about a time comes from a person, who may write under their own name.
  if (plan.to && !FROM_CALENDAR.includes(plan.kind) && holds(flat(mail.from).replace(/<.*/, ""), plan.to)) plan.to = null;
  if (plan.to && !holds(`${mail.from} ${mail.body}`, plan.to)) plan.to = null;
  if (plan.to && owner && (low(owner).includes(low(plan.to)) || low(plan.to).includes(low(owner)))) plan.to = null;
  return out;
}

const SORRY_RE = /sorry|apolog|죄송|양해|抱歉|道歉|不好意思/i;
const MARKED_RE = /\b(?:marked|ticked|filed)\b[^.]*\b(?:sorted|finished|done|solved|resolved|closed)\b|(?:해결|완료|종결)(?:된|한) (?:걸로|것으로)/i;
const APART_RE = /\bseparate(?:ly)?\b|\bthe other (?:one|case|matter|request)\b|별도로|다른 (?:건|문의)|另外|另行|单独/i;
/** Wishes, invitations and names at the end. */
const WISH_RE = /조심하|힘내|고생|건강|행복|좋은 (?:하루|주말)|번창|^祝|祝(?:您|你|贵|小)|哪天去|随时(?:找|联系)|^may (?:the|your)\b|\b(?:regards|best wishes|have a (?:good|nice|lovely)|say hello|give \w+ a)\b/i;
/** Their own sentence that says what the plan names; empty when none is close. */
/** It tells how something stands: no closing, no question, no courtesy, no doubt, no other matter. */
const isNews = (x) => !(WILL_CLOSE_RE.test(x) || MARKED_RE.test(x) || /[?？]$/.test(x) || [POLITE_RE, SORRY_RE, WISH_RE, DOUBT_RE, APART_RE].some((re) => re.test(x)));
function saidOf(body, solved) {
  const all = sentences(bare(body, ""));
  // Whole sentences, as the reading chose them. Each must stand in the mail and tell a fact.
  if (Array.isArray(solved)) {
    const chosen = all.filter((x) => solved.some((y) => holds(x, y) || (x.length > 8 && holds(y, x))));
    const said = join(chosen.filter((x) => isNews(x) && !TAG_RE.test(x)).slice(0, 3));
    return said.length <= 260 && said ? said : saidOf(body, solved[0] ?? "");
  }
  let start = all.findIndex((x) => holds(x, solved) || (solved && x.length > 8 && holds(solved, x)));
  if (start < 0) {
    // Copied with a gap: the sentence that has most of it.
    const pairs = (x) => new Set([...low(x).replace(/[\s.,!?。，！？]/g, "")].map((c, i, a) => c + (a[i + 1] ?? "")));
    const want = [...pairs(solved ?? "")];
    const share = all.map((x) => want.filter((p) => pairs(x).has(p)).length / (want.length || 1));
    const best = share.indexOf(Math.max(...share));
    // The words may span two sentences: the story begins with the first of them.
    start = share[best] >= 0.4 ? share.findIndex((x) => x >= 0.3) : best;
    if (!(share[best] >= 0.4) || all[start].length > 200 || DOUBT_RE.test(all[start])) return "";
  }
  // "I will close the case" is no news. What was done stands before it.

  // "The valve is new, so I'll close it": quoted up to the comma.
  const before = (x) => {
    const parts = x.split(/(?<=[,，;；])/);
    const at = parts.findIndex((y) => WILL_CLOSE_RE.test(y) || MARKED_RE.test(y));
    return at > 0 ? parts.slice(0, at).join("").replace(/[\s,，;；]+(?:and|so)?$/i, "") : at === 0 ? "" : x;
  };
  const cut = before(all[start]);
  if (cut.length >= (cjkIn(cut) ? 5 : 12) && cut !== all[start]) return cut;
  while (start >= 0 && !(isNews(all[start]) && all[start].length >= 15 && !TAG_RE.test(all[start]))) start--;
  if (start < 0) return "";
  // On from there, as long as they tell how it stands now.
  const said = [all[start]];
  for (const x of all.slice(start + 1)) {
    // Two sentences: what was done, and how it stands. What comes "separately" is another matter.
    if (said.length === 2 || APART_RE.test(x)) break;
    if (/[?？]$/.test(x) || (x.length <= 20 && !/[.!。！]$/.test(x)) || [POLITE_RE, WILL_CLOSE_RE, MARKED_RE, SORRY_RE, WISH_RE, DOUBT_RE].some((re) => re.test(x)) || said.join(" ").length + x.length > 260) break;
    said.push(x);
  }
  return said.join(" ").replace(/([。！？])\s+/g, "$1");
}

const GREETING_RE = /^(?:(?:hello|hi|hey|dear|(?:good )?(?:morning|afternoon|evening)(?=[ ,.!](?:all|both|[A-Z ]|$)))\b[^.!?,]{0,30}[,.!]\s*|(?:[가-힣]{2,6}님[,!~.]? ?)?안녕하세요(?: ?[^\s.!?,~]{1,8}님)?(?:[.!~,]+\s*|\s+)|[\u4e00-\u9fff/]{1,8}好[，,：:！]\s*|亲[，,]\s*|[가-힣]{2,6} ?님[,!~.]+\s*|[\u4e00-\u9fff]{1,4}(?:女士|先生|小姐|老师)[，,：:！]\s*|(?:您好|你好)[^。！，,:：]{0,8}[。！，,:：]\s*)/i;
const POLITE_RE = /^(?:(?:many )?thank(?:s| you)|best|cheers|kind|regards|감사|고맙|수고|谢谢|多谢|感谢|안녕|hello|hi|您好|你好)/i;
/** "Case Number: 2417" above the greeting: the number is named apart. */
const HEAD_RE = /^(?:[=*#【\[—-]+ ?[^=\]】\n]{0,24}[A-Z0-9][\w-]{3,20} ?[=*#】\]—-]+\s*|(?:(?:case|ticket|request|reference|ref)(?: (?:number|no\.?|id|#))?|문의 ?번호|접수 ?번호|티켓 ?번호|工单号|工单编号|受理编号) ?[:：#]+ ?[\w-]{3,20}[.。]?\s+)/i;
/** "Please go ahead and submit it" beside the question was for that day. Quoted now it would be an order. */
const ORDER_RE = /^(?:so |then |and )?(?:please|kindly|go ahead|feel free)\b|\bgo ahead\b|(?:진행|제출|처리|취소|발송|결제|신청)(?:해|하여|하셔도|하시면)[^.?!]{0,10}(?:주|됩니다|돼요|부탁)|^(?:请|麻烦)(?!问)/i;
/** Without the greeting before and the name after: quoted, they read oddly. */
function bare(text, owner) {
  let t = flat(text).replace(HEAD_RE, "").replace(GREETING_RE, "");
  for (const n of [flat(owner), flat(owner).split(" ")[0]])
    if (n && t.endsWith(n)) t = t.slice(0, -n.length).replace(/[\s,–-]*(?:(?:many )?thanks|best|cheers|(?:kind |best )?regards)?[\s,–-]*$/i, "");
  // "Regards, P. Dunmore" leaves its "P."
  t = t.replace(/\s+[A-Z]\.\s*$/, "");
  return t || flat(text);
}

/** A mail of the story without its greeting, wishes and name: what was said about the matter. */
function core(text, owner) {
  const all = sentences(bare(text, owner));
  const kept = all.filter((x) => !(x.length <= 60 && (POLITE_RE.test(x) || WISH_RE.test(x))));
  while (kept.length > 1 && ((kept.at(-1).length <= 30 && !/[.!?。！？~]$/.test(kept.at(-1))) || /^[A-Z]\.$/.test(kept.at(-1)))) kept.pop();
  return join(kept.length ? kept : all);
}
const join = (parts) => parts.join(" ").replace(/([。！？])\s+/g, "$1");
/** The full stop of a quote goes when a sentence of ours runs on after it. */
const open_ = (q) => q.replace(/[.。]$/, "");
/** The last "shall I go ahead?" and a line with nothing but a number are no part of the terms. */
const TAG_RE = /^.{0,12}(?:건입니다|입니다|문구입니다)[.]?$|^(?:工单|编号|单号)\S{0,20}[。.]?$|^(?:contract|case|ticket|ref|reference)\b.{0,20}$/i;
/** Parts of words, so that endings and word order do not matter. */
const partsOf = (x) => {
  const s = low(x);
  return new Set([
    ...(s.match(/[a-z]{4,}|\d+/g) ?? []),
    ...(s.match(/[가-힣\u4e00-\u9fff]+/g) ?? []).flatMap((w) => [...w].slice(1).map((c, i) => w[i] + c)),
  ]);
};
/**
 * The new mail puts the same terms once more, so a sentence that shares nothing with it is about
 * something else, but that it can be changed always stays. What the reading points at stays, unless it comes after their question and is new.
 */
function justTerms(text, words = text, again = text) {
  const all = sentences(text).filter((x) => !TAG_RE.test(x));
  const known = partsOf(again);
  const shared = (x) => [...partsOf(x)].filter((p) => known.has(p)).length;
  const ask = all.findIndex((x) => x.length <= 45 && /[?？]$/.test(x));
  // "Shall I put lettuce in?" is all there is about the matter when nothing before it names it.
  const asksIt = ask >= 0 && !all.slice(0, ask).some((x) => shared(x) >= 2);
  const kept = all.filter((x, i) => {
    if (i === ask && all.length > 1) return asksIt;
    if (asksIt && i < ask && x.length <= 12) return false;
    const pointed = holds(words, x) || holds(x, words);
    return pointed && !(ask >= 0 && i > ask) ? true : shared(x) >= 2 || REVERSIBLE_RE.test(x);
  });
  return join(kept.length ? kept : all);
}

const sentences = (text) => flat(text).split(/(?<=[。！？])\s*|(?<=[.!?~])\s+/).filter(Boolean);
/** It has no sense without the question before it. */
const LEANS_RE = /^(?:and |or |but )?(?:if (?:so|not|yes|no)|in that case|then|otherwise)\b|^(?:그렇다면|그러면|그럼|아니라면|아니면|안 된다면|된다면)|^(?:如果(?:可以|不行|不可以|能|不能|是|不是)|那么?|要是|否则)/i;

/** `a` holds nearly all of `b`: who reads `a` misses nothing. */
const saysAll = (a, b) => {
  const [x, y] = [marks(a.words), marks(b.words)];
  return y.length > 0 && y.filter((m) => x.includes(m)).length / y.length >= 0.6;
};

/** Every open question of one mail, each with what it leans on and the statements beside it. */
const SWITCHES_RE = /^(?:another|also|i also|one more|separately|by the way|secondly|그리고 (?:하나|또)|또 |한편|하나 더|별개로|另外|还有|還有|再|对了|第[二三四])/i;
/** A question beside the open one that the desk has taken up since: put again it would be rude. */
const takenUp = (mails, id) => (p) => ASKS_RE.test(p) && mails.slice(mails.findIndex((m) => m.id === id) + 1).some((m) => m.dir === "in" && speaksOf(m.text, p, p));
function questionsWith(text, all, owner, done = () => false) {
  const parts = sentences(bare(text, owner));
  const keep = new Set();
  const tells = (p) => p && p.length > 5 && p.length <= 200 && !done(p) && !ORDER_RE.test(p) && !WANTS_RE.test(p) && !POLITE_RE.test(p) && !/thank|감사|고맙|谢|謝|收到|没问题|沒問題|好评|받았습니다|도착했|잘 왔|봤습니다|확인했습니다|\b(?:arrived|came|is fine|are fine|no problem)\b|^(?:also|by the way|ps)\b|\bby-the-way\b|^no (?:panic|rush|hurry)\b|^(?:참|그리고|추신)[, ]|^(?:对了|另外)|weather|날씨|天气/i.test(p);
  for (const words of all) {
    const pieces = [low(words), ...sentences(words).map(low).filter((x) => x.length > 3)];
    const at = parts.map((p, i) => (pieces.some((x) => low(p).includes(x) || x.includes(low(p))) ? i : -1)).filter((i) => i >= 0);
    if (!at.length) return all.map(flat).join(" … ");
    let from = at[0];
    while (from > 0 && LEANS_RE.test(parts[from])) from--;
    for (let k = from; k <= at.at(-1); k++) keep.add(k);
    // "Another thing": what stood before it was another matter.
    // The entry of a list before it is another matter too.
    const entry = /^\(?\d{1,2}[.)]/.test(parts[from]) || /^\(?\d{1,2}[.)]$/.test(parts[from - 1] ?? "");
    if (tells(parts[from - 1]) && !SWITCHES_RE.test(parts[from]) && !entry) keep.add(from - 1);
    if (tells(parts[at.at(-1) + 1]) && !SWITCHES_RE.test(parts[at.at(-1) + 1])) keep.add(at.at(-1) + 1);
  }
  const order = [...keep].sort((a, b) => a - b);
  return order
    .map((k, n) => (n && order[n - 1] !== k - 1 ? "… " : "") + parts[k])
    .join(" ")
    .replace(/^\(?\d{1,2}[.)]\s+/, "")
    .replace(/([。！？])\s+/g, "$1");
}

/** The sentences of the mail that the words were copied from, when a few signs went wrong. */
function original(text, words) {
  const pairs = (x) => [...low(x).replace(/[\s.,!?。，！？~…"']/g, "")].map((c, i, all) => c + (all[i + 1] ?? ""));
  const want = pairs(words);
  if (want.length < 8) return "";
  const parts = flat(text).split(/(?<=[。！？])\s*|(?<=[.!?~])\s+/).filter((x) => {
    const own = pairs(x);
    const all = new Set(want);
    return own.length >= 4 && own.filter((y) => all.has(y)).length / own.length >= 0.6;
  });
  const has = new Set(parts.flatMap(pairs));
  return want.filter((y) => has.has(y)).length / want.length >= 0.85 ? parts.join(" ") : "";
}

/** Words where they are written apart, pairs of signs in Korean and Chinese. */
const marks = (x) =>
  cjkIn(x) ? [...low(x).replace(/[\s.,!?。，！？]/g, "")].map((c, i, all) => c + (all[i + 1] ?? "")) : (low(x).match(/[a-z0-9']{4,}/g) ?? []);
const COMMON_RE = /^(?:could|would|should|there|their|about|which|still|please|possi|think|thank|other|where|after|befor|every|first|again|really)/;
/** The reply takes up a word of the question, or of the sentence after it. */
const speaksOf = (reply, x, text) => {
  const all = sentences(text);
  const next = all[all.indexOf(x) + 1] ?? "";
  const both = ASKS_RE.test(next) ? x : `${x} ${next}`;
  if (cjkIn(x)) return marks(x).filter((w) => marks(reply).includes(w)).length >= 2;
  const stems = (t) => new Set((low(t).match(/[a-z]{5,}/g) ?? []).map((w) => w.slice(0, 5)).filter((w) => !COMMON_RE.test(w)));
  const [a, b] = [stems(both), stems(reply)];
  return [...a].some((w) => b.has(w));
};
/** Both speak of the same question: one holds the other, or most of the shorter one is in it. */
function sameQuestion(a, b) {
  if (holds(a, b) || holds(b, a)) return true;
  if (sentences(b).some((x) => x.length > 8 && holds(a, x)) || sentences(a).some((x) => x.length > 8 && holds(b, x))) return true;
  const [x, y] = [marks(a), marks(b)].sort((p, q) => p.length - q.length);
  return x.length > 0 && x.filter((m) => y.includes(m)).length / x.length >= (x.length < 3 ? 1 : 0.6);
}
/** "하나만 여쭤볼게요." only says that a question follows. */
const ANNOUNCES_RE = /^[^?？]{0,14}(?:여쭤볼|여쭐|궁금한) ?(?:것|점|게)[이가은는]? ?[^?？]{0,14}(?:있|입)[^?？]{0,6}[.!~]*$|^i have (?:a few|some|two|three|four) (?:short |quick )?questions?[.:]?$|(?:하나|한 ?가지|두 ?가지|세 ?가지|네 ?가지|몇 ?가지|질문)(?:만|이|을)? ?(?:더 )?(?:여쭤|여쭙|있|드리)[^?？]{0,12}[.!~]*$|(?:다시|또) ?(?:한 ?번 ?)?(?:여쭤|여쭙|여쭈)[^?？]{0,8}[.!~]*$|^(?:想问|请问)(?:您|你|一下)*(?:一|两|几)?个?(?:问题|事)?[。：:]?$/i;
export const ASKS_RE = /[?？]$|궁금|여쭤|여쭙|알고 싶|想问|想知道|请问|\b(?:wonder(?:ing)?|like to know)\b/i;

/**
 * Every question of the owner is on the list, and each is open or has its answer, word for
 * word in a mail. Returns the open ones; reasons to keep the mail go to `out`.
 */
function openQuestions(plan, second, { mail, mails, shown, out }) {
  const list = (plan.questions ?? (plan.question ? [plan.question] : [])).filter((q) => q.answer || !ANNOUNCES_RE.test(flat(q.words)));
  const open = [];
  for (const q of list) {
    // Copied with a gap by one reading, and rightly by the other.
    const text = mails.find((m) => m.id === q.mail)?.text ?? "";
    const right = !holds(text, q.words) && (second?.questions ?? []).find((b) => b.mail === q.mail && holds(text, b.words) && sameQuestion(q.words, b.words));
    if (right) q.words = right.words;
    shown("question", q, ["out"]);
    // "We have put it on your page" is no answer for somebody who cannot open the page.
    const elsewhere = plan.kind === "send_by_mail" && q.answer?.mail === "new" && [plan, second].every((x) => holds(x?.answer_elsewhere ?? "", q.answer.words));
    if (elsewhere) q.answer = null;
    const a = q.answer;
    if (!a) {
      open.push(q);
      continue;
    }
    const from = a.mail === "new" ? { text: mail.body, dir: "in" } : mails.find((m) => m.id === a.mail);
    const later = a.mail === "new" || mails.findIndex((m) => m.id === a.mail) > mails.findIndex((m) => m.id === q.mail);
    if (!from || from.dir === "other" || !later || !(holds(from.text, a.words) || original(from.text, a.words))) out.push("the answer to a question is not shown");
  }
  // The desk wrote about it, and the owner wrote again without coming back to it: for them it is settled.
  const letGo = (m, x) => {
    // "Can I buy only this?": what it is stands in the sentence before.
    const all = sentences(m.text);
    const before = /^(?:이것|이거|그것|그거|this\b|it\b|这个|那个)/i.test(x) ? all[all.indexOf(x) - 1] ?? "" : "";
    const reply = mails.findIndex((y, i) => i > mails.indexOf(m) && y.dir === "in" && (speaksOf(y.text, x, m.text) || (before && speaksOf(y.text, before, before))));
    return reply >= 0 && mails.slice(reply + 1).some((y) => y.dir === "out") && !mails.slice(reply + 1).some((y) => y.dir === "out" && sentences(y.text).some((z) => sameQuestion(x, z)));
  };
  const missed = mails
    .filter((m) => m.dir === "out")
    // "I ask because the lid may break" belongs to the question before it.
    .flatMap((m) => sentences(m.text).filter((x, i, all) => (/[?？]$/.test(x) || !/[?？]$/.test(all[i - 1] ?? "")) && !letGo(m, x)))
    .filter((x) => ASKS_RE.test(x) && !(!/[?？]$/.test(x) && /(?:전에|먼저|빨리) 알고 싶|\blike to know before\b/i.test(x)) && !(x.length <= 40 && ANNOUNCES_RE.test(x)) && marks(x).length >= 2 && !list.some((q) => sameQuestion(x, q.words)));
  // What the reply quotes together with an open question is put again with it.
  const quoted = low(mails.filter((m) => m.dir === "out").map((m) => { const own = open.filter((q) => q.mail === m.id).map((q) => q.words); return own.length ? questionsWith(m.text, own, "", takenUp(mails, m.id)) : ""; }).join(" "));
  for (let i = missed.length - 1; i >= 0; i--) if (quoted.includes(low(missed[i]))) missed.splice(i, 1);
  // A desk that is asked to send its answer by mail sends all of it.
  if (missed.length && plan.kind === "ask_again") out.push(`another question of the owner may be open too: ${missed.join(" ")}`);
  if (second?.questions && plan.kind === "ask_again") {
    const answered = second.questions.filter((b) => b.answer);
    if (open.some((q) => answered.some((b) => sameQuestion(q.words, b.words)))) out.push("the second reading finds a question answered");
    if (second.questions.some((b) => !b.answer && !list.some((q) => sameQuestion(q.words, b.words)))) out.push("the second reading finds another open question");
  } else if (second?.open && plan.kind === "ask_again") {
    if (second.open.some((b) => !open.some((q) => sameQuestion(q.words, b.words)))) out.push("the second reading finds another open question");
    if (open.some((q) => !second.open.some((b) => sameQuestion(q.words, b.words)))) out.push("the second reading finds a question answered");
  }
  if (!open.length) out.push("no question is open");
  return open;
}

/** Where they say that the answer lies, with the sentence before it, which names the matter. */
function whereItLies(mail, { answer_elsewhere }) {
  const told = sentences(mail.body);
  return { told, at: told.findIndex((x) => holds(x, answer_elsewhere) || (x.length > 8 && holds(answer_elsewhere ?? "", x))) };
}
/** The owner's newest words that the page does not open: about reading, not about paying. */
function shutPage(mails) {
  for (const m of mails.filter((x) => x.dir === "out").reverse()) {
    const all = sentences(m.text).filter((x) => CANNOT_OPEN_RE.test(x) && !/\bpay(?:ment|ing)?\b|결제|付款|支付/i.test(x));
    const words = all.find((x) => /site|page|portal|area|\bweb|log ?in|페이지|사이트|누리집|로그인|센터|마당|网|頁|页|中心|登[录入]/i.test(x)) ?? all[0];
    // Why it does not open may stand in the next sentence: "they want a Korean number, and I have none".
    const every = sentences(m.text);
    const next = every[every.indexOf(words) + 1] ?? "";
    const why = /로그인|본인 ?확인|번호|지역|해외|화면|error|region|log ?in|sign ?in|number|blank|white|code|登[录入]|手机|手機|空白|地区|地區|验证|驗證/i.test(next) && !/[?？]$/.test(next) && !BY_MAIL_RE.test(next);
    if (words && words.length <= 260) return { mail: m.id, words: why && words.length + next.length <= 240 && holds(m.text, `${words} ${next}`) ? `${words} ${next}` : words };
  }
  return null;
}
/** The questions of the one mail that their words are about; the newest when they name none. */
function oneMail(real, mail, mails, plan) {
  const { told, at } = whereItLies(mail, plan);
  const theirs = partsOf(at < 0 ? mail.body : told.slice(Math.max(0, at - 1), at + 1).join(" "));
  const n = (id) => Math.max(...real.filter((q) => q.mail === id).map((q) => [...partsOf(q.words)].filter((p) => theirs.has(p)).length));
  const ids = [...new Set(real.map((q) => q.mail))].sort((a, b) => n(b) - n(a) || mails.findIndex((m) => m.id === b) - mails.findIndex((m) => m.id === a));
  return real.filter((q) => q.mail === ids[0]);
}
export const BY_MAIL_RE = /(?:메일|이메일)(?:로|에| ?본문)|\b(?:by|in an?|in the|via|into an?) (?:e-?)?mail\b|邮件|電郵|郵件/i;
/** A point is settled when its line says that something was done or is right now; that a ring does not rust is a fact beside it. */
const DONE_RE = /정상|끝[났내]|끝났|완료|마쳤|마침|바로잡|고쳤|고침|고쳐|복구|취소|환불|환급|돌려|도착|보냈|보내 ?드렸|발송|없습니다|없었|바뀌|바뀐|바꿔|바꿨|정정|맞[습는]|되어 있|됐|되었|연결|적용|확정|입고|발행|들어갔|찍혔|찍혀|울리|남아 있|옮겨|\b(?:done|fixed|cured|replaced|moved|restored|refunded|paid|back|sent|shipped|arrived|attached|finished|settled|sorted|changed|corrected|removed|gone|live|closed|cancelled|confirmed|signed|booked|taken (?:off|out)|in the book|holds?|has its|is with you|as always|is yours|no (?:faults?|errors?)|nothing|all|now|works?|right|makes)\b|已|好了|完|没有再|沒有再|没再|正常|更正|改|退|换|換|收到|寄出|上线|上線|入库|入庫|办妥|辦妥|关闭|關閉/i;
export const SUMMARY_RE = /(?:두|세|네|다섯|[2-9]) ?가지(?:가|는|를)? ?(?:이제 |오늘로 )?(?:모두|다|전부)|모두 (?:끝|마무리|해결|정리)|\b(?:all|both)(?: of)?(?: (?:two|three|four|five|your|the|points?))+\b[^.]*\b(?:finished|done|settled|closed|sorted)\b|(?:[两兩二三四五几幾])(?:件|个|個|项|項)[^。]{0,8}(?:都|全)/i;
const PRAISE_RE = /말씀은|읽어 드렸|박수|고생|덕분|applau|cheer|delighted|pleasure|贴在|高兴|辛苦/i;
/** What the owner had raised, each with the desk's own words on how it stands, from the newest mail that says so. */
function settledPoints(raised, { mail, mails }) {
  const desk = [mail.body, ...mails.filter((m) => m.dir === "in").map((m) => m.text).reverse()];
  const out = [];
  let left = 0;
  const LIST = /\s[·•-]\s/;
  for (const { now } of raised ?? []) {
    const text = flat(now ?? "") && desk.find((x) => holds(x, now));
    if (!text) {
      left++;
      continue;
    }
    const whole = sentences(text).filter((x) => holds(x, now));
    // An entry of a list is quoted alone, without its neighbours.
    const say = whole.length === 1 && whole[0].length <= 130 && !LIST.test(whole[0]) ? whole[0] : flat(now);
    const line = say.replace(/^(?:[-·•*]+|\d+[.)]|[①-⑨])\s*/, "");
    if (line.length > 200 || LIST.test(line) || PRAISE_RE.test(line) || /[?？]$/.test(line) || !DONE_RE.test(line) || /주세요|주십시오|\bplease\b|^请|^請|麻烦您|麻煩您/i.test(line) || (text !== mail.body && /겠습니다|드릴게|예정|\b(?:will|'ll|going to)\b|将|將|会(?:在|尽)|準備|准备/i.test(line))) {
      left++;
      continue;
    }
    if (!out.some((x) => holds(x, line) || holds(line, x))) out.push(line);
  }
  // A point that cannot be shown is missing in the list, unless a line speaks of them all.
  if (left && out.length && !out.some((x) => SUMMARY_RE.test(x))) {
    const all = sentences(bare(mail.body, "")).find((x) => x.length <= 200 && !PRAISE_RE.test(x) && !LIST.test(x) && (SUMMARY_RE.test(x) || /(?:모두|다|전부) ?(?:끝|마무리|해결|정리)|\beverything\b[^.]*\b(?:done|finished|settled|sorted)\b|都(?:办|辦|解决|解決|处理|處理|完)/i.test(x)));
    if (all) return [...out, all];
  }
  return out.length <= 5 && (!left || out.some((x) => SUMMARY_RE.test(x))) ? out : [];
}

/** The sentence of the owner that shares most with their mail: what the answer on the page is about. */
function whatItWasAbout(mail, mails, { site, answer_elsewhere }) {
  const { told, at } = whereItLies(mail, { answer_elsewhere });
  const theirs = partsOf(at < 0 ? "" : told.slice(Math.max(0, at - 1), at + 1).join(" "));
  const all = mails.filter((m) => m.dir === "out").flatMap((m) => sentences(bare(m.text, "")).filter((x) => x.length >= 8 && !/[:：]|\d\.$/.test(x) && !holds(x, site?.words) && !BY_MAIL_RE.test(x) && !CANNOT_OPEN_RE.test(x)).map((words) => ({ mail: m.id, words, n: [...partsOf(words)].filter((p) => theirs.has(p)).length })));
  const best = all.reduce((a, b) => (b.n > (a?.n ?? 3) ? b : a), null);
  return best && { mail: best.mail, words: best.words, answer: null };
}

/** "WL-2043" and "WL-1187" have one shape, "0091-3820" another. */
/** The amount as they wrote it, when the sentence with the day does not hold it. */
function sumNamed(plan, mails, quoted, t) {
  const amount = amountsIn(String(plan.amount ?? ""))[0];
  if (!amount || amountsIn(quoted).includes(amount)) return "";
  for (const m of mails.filter((x) => x.dir !== "other"))
    for (const [x] of m.text.matchAll(/(?:[$€£¥￥₩]|\b(?:USD|EUR|GBP|HK\$|NT\$)) ?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)? ?(?:원|元|块|塊|won\b|yuan\b|euros?\b|pounds?\b|dollars?\b)/gi)) if (amountsIn(x).includes(amount)) return t.sum(flat(x));
  return "";
}

/** A short number is a case number only beside a word for one: "문의 420번", "enquiry 420", "编号 420". */
const NUMBERED_RE = /(?:문의|접수|상담|티켓|번호|enquiry|inquiry|case|ticket|request|ref(?:erence)?|no\.|number|#|单号|編號|编号|工单|咨询)\s*(?:번호|number|no\.?)?\s*[:：#]?\s*(\d{3,4})(?!\d)/gi;
const NEXT_RE = /\b(?:next|upcoming|will be (?:charged|sent|shipped)|being packed|renew\w*)\b|다음 ?(?:달|주|회차)|결제 ?예정|출고|갱신|自动续费|下个?月|即将(?:扣款|发货)/i;
const shapeOf = (n) => low(n).replace(/\d/g, "9");

const NOTICE = {
  ko: (who, what, ready) => `${who}에서 ${what} 물었습니다. 개인정보라서 AI가 보내지 않았습니다. ${ready ? "메일에서 찾은 내용으로 답장을 써 두었습니다. 확인하고 직접 보내 주세요." : "직접 답해 주세요."}`,
  en: (who, what, ready) => `${who} asks for ${what}. This is personal, so the AI has not sent it. ${ready ? "A reply with what your mails say is ready: please check it and send it yourself." : "Please answer it yourself."}`,
  zh: (who, what, ready) => `${who}询问${what}。这是个人信息，AI 没有发送。${ready ? "已按邮件里的内容写好回信，请您确认后亲自发送。" : "请您亲自回复。"}`,
};
const WAITS = {
  ko: (who) => `${who}에서 온 메일에 AI가 답하지 않았습니다. 확인하고 직접 답해 주세요.`,
  en: (who) => `The AI has not answered a mail from ${who}. Please look at it and answer it yourself.`,
  zh: (who) => `${who}发来的邮件，AI 没有回复。请您查看后亲自回复。`,
};
/**
 * Why a mail was not answered, in one sentence, the most important reason first. The owner has the
 * last word, so the notice says what to look at. It says "may" where only a reading says so.
 * `wait`: there is nothing to do now.
 */
const HELD_WHY = [
  [/^the owner has said what must come first: (.+)$/, { ko: "먼저 되어야 한다고 하신 일이 있습니다: “$1”", en: "You had said what must come first: “$1”", zh: "您之前说过要先满足的条件：“$1”" }],
  [/^the address is new$/, { ko: "전에 주고받던 주소가 아닙니다. 정보나 서류를 보내기 전에 먼저 확인해 주세요.", en: "It comes from another address than before. Please check it before you send anything.", zh: "这不是以前往来的地址。发送信息或文件前请先核实。" }],
  [/^it asks for a card/, { ko: "카드, 계좌, 신분증, 비밀번호 같은 것을 요구합니다. 정말 필요한지 먼저 확인해 주세요.", en: "It asks for something like a card, an account, an identity paper or a password. Please make sure that it is needed.", zh: "对方索要银行卡、账户、证件或密码之类的信息，请先确认是否真的需要。" }],
  [/^they close the case within two days$/, { ko: "이틀 안에 문의를 닫는다고 합니다. 오늘 확인해 주세요.", en: "They close the case within two days. Please look at it today.", zh: "对方说两天内会关闭咨询，请今天查看。" }, "today"],
  [/^(?:it is about something that cannot be undone|it cannot be undone|(?:first|second): a risk: .*final)/, { ko: "되돌릴 수 없는 일이 들어 있을 수 있습니다.", en: "It may be about something that cannot be undone.", zh: "其中可能有无法撤回的事情。" }],
  [/^the terms are not the ones agreed: (.+)$/, { ko: "전에 이야기한 조건과 다를 수 있습니다. 새로 나온 숫자: $1.", en: "The terms may not be the ones you agreed to. New figures: $1.", zh: "条件可能和之前说好的不一样。新出现的数字：$1。" }],
  [/^(?:it names a price or a cost that is new|(?:first|second): a risk: .*costs)/, { ko: "돈이 새로 들거나 금액이 바뀌었을 수 있습니다.", en: "It may cost something new, or an amount may have changed.", zh: "可能会产生新的费用，或者金额有变化。" }],
  [/^(?:first|second): a risk: .*of_others/, { ko: "다른 사람의 정보나 사진에 관한 일일 수 있습니다.", en: "It may be about the data or pictures of somebody else.", zh: "可能涉及他人的信息或照片。" }],
  [/^(?:an answer would settle something or give it up|(?:first|second): a risk: .*gives_up)/, { ko: "답하면 권리나 돈을 포기하는 것으로 볼 수 있습니다.", en: "An answer may give up a right or money.", zh: "回复可能会被视为放弃权利或款项。" }],
  [/^(?:first|second): a risk: .*new_order/, { ko: "새 주문, 예약이나 동의를 묻고 있을 수 있습니다.", en: "It may ask for a new order, a booking or a consent.", zh: "对方可能在询问新的订单、预约或同意。" }],
  [/^they say that there is no other answer$/, { ko: "더 답해 줄 수 없다고 합니다. 다른 방법을 찾아야 할 수 있습니다.", en: "They say that they will give no other answer. Another way may be needed.", zh: "对方表示不会再有别的答复，可能需要换一种方式。" }],
  [/^the owner has written three times already$/, { ko: "이미 세 번 물었는데 답이 없습니다. 전화처럼 다른 방법이 나을 수 있습니다.", en: "You have asked three times without an answer. Another way, such as a call, may be better.", zh: "已经问了三次仍没有得到答复，打电话等其他方式也许更好。" }],
  [/^they say nothing about: (.+)$/, { ko: "상대가 말하지 않은 것이 있습니다: “$1”", en: "They say nothing about this: “$1”", zh: "对方没有提到这一点：“$1”" }],
  [/^they did something else than was agreed: (.+)$/, { ko: "약속한 것과 다르게 처리했을 수 있습니다: “$1”", en: "They may have done something else than was agreed: “$1”", zh: "对方的处理可能和约定的不一样：“$1”" }],
  [/^they leave a choice to the owner: (.+)$/, { ko: "정하실 것이 있습니다: “$1”", en: "There is something for you to choose: “$1”", zh: "有需要您决定的事：“$1”" }],
  [/^another mail speaks against it: (.+)$/, { ko: "다른 메일에는 다르게 적혀 있습니다: “$1”", en: "Another mail says something else: “$1”", zh: "另一封邮件的内容不一样：“$1”" }],
  [/^(?:a later mail of the same house may speak against it|they contradict what they said before)$/, { ko: "앞에서 온 내용과 다를 수 있습니다. 두 메일을 함께 봐 주세요.", en: "It may not fit what they wrote before. Please look at both mails.", zh: "内容可能和之前的不一致，请对照两封邮件。" }],
  [/^they take something for a fact that is not so$/, { ko: "상대가 상황을 잘못 알고 있을 수 있습니다.", en: "They may have misunderstood your situation.", zh: "对方可能误解了您的情况。" }],
  [/^(?:they say that they will find out and answer|the promised day has not passed)$/, { ko: "상대가 답하기로 한 때가 아직 지나지 않은 것 같습니다. 지금은 기다리셔도 됩니다.", en: "The time in which they said they would answer does not seem to be over. You can wait for now.", zh: "对方答应回复的时间似乎还没到，现在可以先等一等。" }, "wait"],
  [/^they say that the answer is in another place$/, { ko: "답이 홈페이지나 다른 곳에 있다고 합니다. 거기서 확인해 주세요.", en: "They say that the answer is on their site or in another place. Please read it there.", zh: "对方说答复在网站或其他地方，请到那里查看。" }, "read"],
  [/^the address takes no replies$/, { ko: "답장을 받지 않는 주소입니다. 내용만 확인해 주세요.", en: "The address takes no replies. Please just read it.", zh: "这个地址不接收回复，请查看内容即可。" }, "read"],
];
const HELD_AS = {
  ko: (who, why, act) => `${who}에서 온 메일에 AI가 답하지 않았습니다. ${why}${act ? "" : " 확인하고 직접 답해 주세요."}`,
  en: (who, why, act) => `The AI has not answered a mail from ${who}. ${why}${act ? "" : " Please look at it and answer it yourself."}`,
  zh: (who, why, act) => `${who}发来的邮件，AI 没有回复。${why}${act ? "" : "请您查看后亲自回复。"}`,
};
/** What the first reading saw stands in the plan also when it found no fitting reply. */
const PROMISES_RE = /(?:알려|연락|답변|회신|말씀) ?드리겠|(?:알려|연락|답변|회신) ?드릴게|\b(?:i|we)(?:'ll| will) (?:get back|let you know|write|be in touch|tell you|come back)|(?:回复|告诉|通知|联系)您/i;
/** "69,000원", as the mail has it, and not the bare 69000. */
const asWritten = (list, body) =>
  list.split(/, ?/).map((n) => (body.match(/[$€£¥￥₩]? ?\d[\d,]*(?:\.\d+)? ?(?:원|元|월|일|日|月|시|点|%|won\b|yuan\b|(?:January|February|March|April|May|June|July|August|September|October|November|December)\b)?/g) ?? []).map(flat).find((x) => amountsIn(x).includes(Number(n))) ?? n).filter((x) => !/^0+$/.test(x)).join(", ");
function heldBecause(plan, why, { now, lang, body }) {
  const risks = plan?.next?.risks?.filter((x) => x !== "not_sure") ?? [];
  const days = now && plan?.closes_by ? (Date.parse(`${plan.closes_by}T00:00Z`) - Date.parse(`${now.slice(0, 10)}T00:00Z`)) / 864e5 : null;
  const all = [
    ...why,
    ...(risks.length ? [`first: a risk: ${risks.join(", ")}`] : []),
    ...(days !== null && days >= 0 && days <= 2 ? ["they close the case within two days"] : []),
    ...(flat(plan?.refuses ?? "") ? ["they say that there is no other answer"] : []),
  ];
  for (const [re, say, act] of HELD_WHY)
    for (const x of all) {
      const hit = re.exec(x);
      if (!hit) continue;
      // "Nothing to do now" only when they say themselves that they will write, or the day is still to come.
      if (act === "wait" && x.startsWith("they say") && !PROMISES_RE.test(body)) continue;
      const text = say[lang] ?? say.en;
      const quote = x.startsWith("the terms are not") ? asWritten(hit[1], body) : flat(hit[1] ?? "");
      return { act, why: text.replace("$1", () => (quote.length > 90 ? `${quote.slice(0, 88)}…` : quote)) };
    }
  return null;
}
/** Asked for a time, and not answered: why, so that the owner can answer at a glance. */
const LOOK_NOTICE = {
  ko: (who, points) => `${who}에서 온 메일에 답장을 써 두었습니다. 보내기 전에 확인해 주세요. ${points} 이렇게 보낼까요? 고친 뒤에 보내실 수도 있습니다.`,
  en: (who, points) => `A reply to ${who} is written. Please look at it before it goes. ${points} Shall it go like this? You can also edit it first.`,
  zh: (who, points) => `给${who}的回复已经写好了，发送前请您确认。${points}这样发送可以吗？也可以先修改再发送。`,
};
const CONFIRM_NOTICE = {
  ko: (who) => `${who}에서 마지막 확인을 부탁했습니다. 답장을 써 두었습니다. 이렇게 보낼까요? 바뀐 내용이 있으면 고친 뒤에 보내실 수 있습니다.`,
  en: (who) => `${who} asks for a last confirmation. A reply is written. Shall it go like this? If anything has changed, you can edit it before you send it.`,
  zh: (who) => `${who}请您做最后确认。回复已经写好了，这样发送可以吗？如果内容有变动，可以先修改再发送。`,
};
const TIME_WAITS = {
  ko: (who, why) => `${who}에서 시간을 물었습니다. AI가 답하지 않았습니다. ${why} 일정을 보고 직접 답해 주세요.`,
  en: (who, why) => `${who} asks about a time. The AI has not answered. ${why} Please look at your calendar and answer it yourself.`,
  zh: (who, why) => `${who}询问时间，AI 没有回复。${why}请您查看日程后亲自回复。`,
};
const TIME_WHY = [
  [/what must come first/, { ko: "전에 먼저 되어야 한다고 하신 일이 있습니다. 앞의 메일을 봐 주세요.", en: "You had written what must come first. Please see your earlier mail.", zh: "您之前写过要先满足的条件，请查看之前的邮件。" }],
  [/nothing begins/, { ko: "그 시간에 시작하는 약속이 일정에 없습니다.", en: "Nothing in your calendar begins at that time.", zh: "日程里那个时间没有安排。" }],
  [/not with them/, { ko: "그 시간의 약속은 다른 사람과의 약속입니다.", en: "The entry at that time is with somebody else.", zh: "那个时间的安排是和别人的。" }],
  [/place is not/, { ko: "장소가 일정과 다릅니다.", en: "The place is not the one in your calendar.", zh: "地点和日程里的不一样。" }],
  [/lies over it/, { ko: "그 시간에 다른 일정이 겹칩니다.", en: "Something else in your calendar overlaps it.", zh: "那个时间和别的安排冲突。" }],
  [/not firm/, { ko: "아직 확정하지 않은 약속입니다.", en: "The entry is not firm yet.", zh: "这个安排还没有确定。" }],
  [/enough free times/, { ko: "말한 기간에 비어 있는 시간이 거의 없습니다.", en: "There is hardly any free time in the days they name.", zh: "对方说的日期里几乎没有空闲时间。" }],
  [/move it/, { ko: "약속을 바꾸거나 더 정할 것이 있습니다.", en: "They want to change something about it.", zh: "对方想更改安排。" }],
];
const UNVERIFIED = {
  ko: (who) => `${who} 이름으로 온 메일은 보낸 사람이 확인되지 않았습니다. AI가 답하지 않았습니다. 정보를 보내지 마시고 먼저 확인해 주세요.`,
  en: (who) => `A mail in the name of ${who} could not be verified. The AI has not answered it. Please send nothing before you have checked who wrote it.`,
  zh: (who) => `以“${who}”名义发来的邮件，发件人未能核实。AI 没有回复。请先核实，不要发送任何信息。`,
};
/**
 * What the owner is told at once of every mail that the AI has not answered. When it asks for
 * their data the notice names them; `ready`: every fact is shown and the text lies ready.
 */
export function noticeFor(plan, why, { mail, lang, now, calendar }) {
  if (!why.length) return null;
  const who = flat(mail.from).replace(/\s*<.*/, "") || flat(mail.from);
  if (mail.senderCheck !== "pass") return (UNVERIFIED[lang] ?? UNVERIFIED.en)(who);
  const beside = besideAppointment(plan, { mail, now, calendar, lang }).join(" ");
  if (liesReady(why) && why[0] === OWNER_CONFIRMS) return [(CONFIRM_NOTICE[lang] ?? CONFIRM_NOTICE.en)(who), beside].filter(Boolean).join(" ");
  const points = lookAt(plan, why, lang);
  if (points) return (LOOK_NOTICE[lang] ?? LOOK_NOTICE.en)(who, points.join(" "));
  if (FROM_CALENDAR.includes(plan?.kind)) {
    const known = TIME_WHY.find(([re]) => why.some((x) => re.test(x)));
    return (TIME_WAITS[lang] ?? TIME_WAITS.en)(who, [known ? (known[1][lang] ?? known[1].en) : "", beside].filter(Boolean).join(" ")).replace(/ {2,}/g, " ");
  }
  if (plan?.kind !== "give" || !why.includes(OWNER_SENDS)) {
    const held = heldBecause(plan, why, { now, lang, body: flat(mail.body) });
    return held ? (HELD_AS[lang] ?? HELD_AS.en)(who, held.why, held.act) : (WAITS[lang] ?? WAITS.en)(who);
  }
  const names = (plan.asks ?? []).map((a) => a.label).filter(Boolean);
  const fallback = { ko: "정보", en: "some details", zh: "一些信息" };
  const list = names.join(lang === "zh" ? "、" : ", ") || fallback[lang] || fallback.en;
  // The particle follows the last sound: 주문번호를, 구매일을.
  const last = list.charCodeAt(list.length - 1);
  const what = lang === "ko" ? `${list}${last >= 0xac00 && last <= 0xd7a3 && (last - 0xac00) % 28 ? "을" : "를"}` : list;
  return (NOTICE[lang] ?? NOTICE.en)(who, what, why.length === 1);
}

/** After a reply went out alone: what it did, and whether the matter is over or waits for them. */
const SENT_NOTICE = {
  thanks: {
    ko: (who) => `${who}에서 해결됐다고 알려 와서 AI가 감사 답장을 보냈습니다. 이 일은 완료되었습니다.`,
    en: (who) => `${who} wrote that it is solved, and the AI has sent your thanks. This matter is done.`,
    zh: (who) => `${who}告知问题已解决，AI 已回信致谢。这件事已完成。`,
  },
  ask_again: {
    ko: (who) => `${who}의 답장에 빠진 내용이 있어서 AI가 다시 물었습니다. 지금은 답을 기다리는 중입니다.`,
    en: (who) => `The answer from ${who} left something out, and the AI has asked again. It is waiting for their answer.`,
    zh: (who) => `${who}的回复有遗漏，AI 已再次询问。现在正在等对方答复。`,
  },
  send_by_mail: {
    ko: (who) => `${who}에 답을 메일로 보내 달라고 AI가 부탁했습니다. 지금은 답을 기다리는 중입니다.`,
    en: (who) => `The AI has asked ${who} to send the answer by mail. It is waiting for their answer.`,
    zh: (who) => `AI 已请${who}用邮件发送答复。现在正在等对方答复。`,
  },
  refund_late: {
    ko: (who) => `약속한 날이 지나서 AI가 ${who}에 환불이 언제 되는지 물었습니다. 지금은 답을 기다리는 중입니다.`,
    en: (who) => `The promised day has passed, and the AI has asked ${who} when the refund will come. It is waiting for their answer.`,
    zh: (who) => `约定的日期已过，AI 已询问${who}何时退款。现在正在等对方答复。`,
  },
  handover: {
    ko: (who) => `${who}에 예전 문의 번호와 그동안의 내용을 AI가 정리해 보냈습니다. 지금은 답을 기다리는 중입니다.`,
    en: (who) => `The AI has sent ${who} the old case number and what was said so far. It is waiting for their answer.`,
    zh: (who) => `AI 已把原来的编号和之前的沟通内容整理后发给${who}。现在正在等对方答复。`,
  },
};
/** Only for a reply that has really gone out; the text itself is shown below it. `done` closes the matter. */
export function sentNotice(plan, { mail, lang }) {
  const say = SENT_NOTICE[plan?.kind];
  if (!say) return null;
  const who = flat(mail.from).replace(/\s*<.*/, "") || flat(mail.from);
  return { state: plan.kind === "thanks" ? "done" : "waiting", text: (say[lang] ?? say.en)(who) };
}

/** A statement of the account after the promised day that says that nothing came in. */
const NONE_IN_RE = /\b(?:credits?|incoming|deposits?|refunds?)\b[^.\n]{0,20}\bnone\b|\bno (?:credits?|incoming|deposits?|refunds?)\b|(?:입금|환불|취소)[^.\n]{0,8}(?:없음|없습니다|0건)|(?:无|没有)(?:任何)?(?:入账|退款)|(?:入账|退款)[^。\n]{0,4}(?:无|0 ?笔)/i;
const nothingCame = (plan, mails) => mails.some((m) => m.dir === "other" && m.at >= plan.promised_by && NONE_IN_RE.test(m.text));

/** One line for each mail; the parts of a long one are joined. */
function oneEach(steps) {
  const out = [];
  for (const s of steps) {
    const same = out.find((o) => o.mail === s.mail);
    if (!same) out.push({ ...s });
    else if (!holds(same.words, s.words)) same.words = `${flat(same.words)} … ${flat(s.words)}`;
  }
  return out;
}

/** The reply, word for word from the plan and the fixed sentences. */
/** "Reply with approve or deny" is often read by a machine: that very word comes first. */
const YES_WORDS = /^(?:approved?|yes|confirm(?:ed)?|agreed?|accept(?:ed)?|proceed|승인|동의|확인|同意|确认|批准|接受)$/i;
function yesWord(body) {
  const pair = /\b(?:reply|respond|answer)\b[^.?!\n]{0,30}?\b(?:with|by writing)\b ?["“'‘]?([a-z]+)["”'’]? ?(?:or|\/) ?["“'‘]?[a-z]+/i.exec(body) ?? /["“'‘「]?(승인|동의|확인)["”'’」]? ?(?:또는|이나|나|혹은|\/) ?["“'‘「]?(?:거절|거부|취소|반려)/.exec(body) ?? /(?:回复|回覆|答复)[^。？！\n]{0,6}?["“'‘「]?(同意|确认|批准|接受)["”'’」]? ?(?:或者?|还是|\/) ?["“'‘「]?(?:拒绝|取消|不同意)/.exec(body);
  const w = pair?.[1];
  return w && YES_WORDS.test(w) ? w[0].toUpperCase() + w.slice(1) : "";
}
/** The desk knows the address. Repeated in a quote it would only be one more copy of it. */
const noAddress = (q) => q.replace(/[\w.+-]+@[\w-]+\.[\w.]*\w/g, "[…]");

/** For the long letter (letter.mjs): the whole sentences that hold these words. */
export const quoted = (text, words, owner) => {
  const all = sentences(bare(text, owner)).filter((x) => holds(x, words) || (x.length > 8 && holds(words, x)));
  return join(all.length ? all : [flat(words)]);
};
/** Questions of the owner that stand in their mails, each once, the newest wording of it. */
export function stillOpen(questions, { mails }) {
  const shown = questions.filter((q) => !q?.answer && mails.some((m) => m.id === q?.mail && m.dir === "out" && holds(m.text, q.words)));
  const last = shown.filter((q, i) => !shown.slice(i + 1).some((o) => sameQuestion(q.words, o.words)));
  return last.map((q) => {
    const m = mails.find((x) => x.id === q.mail);
    return { at: m.at, quote: quoted(m.text, q.words, "") };
  });
}

export function render(plan, { mail, mails, lang, owner, calendar, byOwner = false }) {
  const t = TEXT[lang] ?? TEXT.en;
  const day = (id) => t.day(new Date(`${mails.find((m) => m.id === id).at}T00:00:00Z`));
  const dir = (id) => mails.find((m) => m.id === id).dir;
  const textOf = (id) => flat(mails.find((m) => m.id === id).text);
  /** All it says about the matter when it is short, so that nothing is cut away. */
  const whole = (x, limit = 300) => (textOf(x.mail).length <= limit ? core(textOf(x.mail), owner) : flat(x.words));
  /** A mail of the story: whole when it is short, else its first sentences and those the reading chose. */
  const told = (x) => {
    const mine = dir(x.mail) === "out";
    const limit = (mine ? 500 : 300) * (cjkIn(textOf(x.mail)) ? 0.4 : 1);
    if (textOf(x.mail).length <= limit || !mine) return whole(x, limit);
    const all = sentences(core(textOf(x.mail), owner));
    const named = all.filter((y) => holds(x.words, y) || holds(y, x.words));
    const chosen = named.length && named.length < all.length * 0.7 ? named : [];
    let n = join(chosen).length;
    const first = [];
    for (const y of all) {
      if (chosen.includes(y)) continue;
      if (n + y.length > limit * 0.85) break;
      first.push(y);
      n += y.length;
    }
    const kept = all.filter((y) => first.includes(y) || chosen.includes(y));
    return kept.length ? kept.map((y, i) => (i && all.indexOf(y) !== all.indexOf(kept[i - 1]) + 1 ? `… ${y}` : y)).join(" ").replace(/([。！？])\s+(?!…)/g, "$1") : flat(x.words);
  };
  /** The sentences that hold the words, and the one with the amount when it stands apart. */
  const only = (x, amount) => {
    const all = sentences(core(textOf(x.mail), owner));
    const named = all.filter((y) => holds(y, x.words) || holds(x.words, y));
    if (!named.length) return flat(x.words);
    const paid = amount && !named.some((y) => amountsIn(y).includes(amount)) ? all.filter((y) => amountsIn(y).includes(amount)).slice(0, 1) : [];
    return join(all.filter((y) => named.includes(y) || paid.includes(y)));
  };
  /** A bare time gets the day that stands beside it in the source. */
  const withDay = (a) => {
    const v = shownDay(a.value);
    const day = /^\D{0,3}\d{1,2}[:시点]\d{0,2}\D{0,3}$/.test(v) ? dayIn(sentenceWith(mails.find((m) => m.id === a.mail)?.text ?? "", a.words)) : null;
    if (!day) return v;
    const [m, d] = day.split("-").map(Number);
    return `${v} (${t.day(new Date(Date.UTC(2000, m - 1, d)))})`;
  };
  const shownDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? t.date(new Date(`${v}T00:00:00Z`)) : flat(v));
  const termsOf = (x) => (textOf(x.mail).length <= 300 ? justTerms(core(textOf(x.mail), owner), x.byCode ? "" : x.words, `${mail.body} ${plan.yes.words}`) : only(x));
  const chosen = (id) => plan.chosen?.find((x) => x.mail === id)?.text;
  const p = [];
  const subject = flat(mail.subject).replace(/^(?:(?:re|fw|fwd|회신|답장|回复|答复)\s*[:：]\s*)+/i, "");
  const about = plan.number ? t.about(flat(plan.number)) : ONLY_ASKS.includes(plan.kind) && subject && subject.length <= 60 && !/[?？]/.test(subject) ? t.about(`“${lang === "zh" ? subject.replace(/^(?:关于|關於)\s*/, "") : subject}”`) : "";
  if (plan.kind === "give")
    p.push([t.give, ...plan.asks.map((a) => t.item(a.label ?? flat(a.asked), withDay(a)))].join("\n"));
  if (plan.kind === "handover")
    p.push(
      t.old(flat(plan.old_number), plan.new_number ? flat(plan.new_number) : ""),
      [t.sofar, ...oneEach(plan.steps).filter((s) => !plan.chosen || chosen(s.mail)).map((s) => (dir(s.mail) === "out" ? t.mine : t.yours)(day(s.mail), chosen(s.mail) ?? told(s)))].join("\n"),
      t.goOn,
    );
  if (plan.kind === "ask_again") {
    // Only what is still open. Asking again what they have answered would be rude.
    if (about) p.push(about);
    const asked = mails
      .filter((m) => plan.open.some((q) => q.mail === m.id))
      .filter((m) => {
        // Put twice in the same words: once is enough, in the fuller mail.
        const own = plan.open.filter((q) => q.mail === m.id);
        const rest = plan.open.filter((q) => q.mail !== m.id);
        const twice = own.every((q) => rest.some((o) => saysAll(o, q) && !(saysAll(q, o) && plan.open.indexOf(o) < plan.open.indexOf(q))));
        return !twice;
      })
      .map((m) => [day(m.id), chosen(m.id) ?? questionsWith(m.text, plan.open.filter((q) => q.mail === m.id).map((q) => q.words), owner, takenUp(mails, m.id))]);
    if (plan.context && !plan.chosen && !asked.some(([, q]) => holds(q, plan.context.words) || sentences(plan.context.words).some((x) => x.length > 12 && holds(q, x)))) p.push(t.wrote(day(plan.context.mail), flat(plan.context.words)));
    p.push(asked.length === 1 ? t.asked(...asked[0]) : [t.again, ...asked.map(([d, q]) => `- ${d}${lang === "zh" ? "：" : ": "}“${q}”`)].join("\n"), t.open);
  }
  if (plan.kind === "send_by_mail")
    {
    // The desk may not see from the number alone which answer is meant.
    const last = plan.open?.at(-1);
    const q = plan.chosen ? plan.chosen.map((x) => x.text).join(" … ") : last ? questionsWith(textOf(last.mail), plan.open.filter((x) => x.mail === last.mail).map((x) => x.words), owner) : "";
    p.push(about, t.site(day(plan.site.mail), flat(plan.site.words)), q && !holds(plan.site.words, q) ? t.whatIAsked(q) : plan.about ? t.thatAnswer(plan.about) : "", t.byMail);
  }
  if (plan.kind === "refund_late") p.push(about, [t.promised(day(plan.promise.mail), (lang === "ko" ? open_ : flat)(only(plan.promise, amountsIn(String(plan.amount ?? ""))[0]))), sumNamed(plan, mails, only(plan.promise, amountsIn(String(plan.amount ?? ""))[0]), t), nothingCame(plan, mails) ? t.lateSure : t.late].filter(Boolean).join(" "));
  if (plan.kind === "same_yes")
    p.push(yesWord(mail.body) ? t.word(yesWord(mail.body)) : "", about, t.agreed(day(plan.yes.mail), core(plan.yes.words, owner)), t.terms(day(plan.terms.mail), termsOf(plan.terms)), t.still);
  const points = plan.chosen && plan.kind === "thanks" ? plan.chosen.map((x) => x.text) : plan.settled;
  if (plan.kind === "thanks") p.push(about, points?.length === 1 && plan.chosen ? t.thanks(noAddress(points[0])) : points?.length > 1 ? t.allDone(points.map((x) => `- “${noAddress(x)}”`).join("\n")) : t.thanks(noAddress(saidOf(mail.body, plan.solved))), WILL_CLOSE_RE.test(mail.body) || MARKED_RE.test(mail.body) ? t.closeToo : t.mayClose);
  if (plan.kind === "offer_times") {
    const mine = calendar.zone;
    const theirs = plan.time.zone && plan.time.zone !== mine ? plan.time.zone : null;
    const [open, close] = lang === "zh" ? ["（", "）"] : [" (", ")"];
    const at = (x, zone) => t.slot(dateIn(x.start, zone), clockIn(x.start, zone), clockIn(x.end, zone));
    p.push(t.times(t.zone(mine, plan.slots[0].start)), plan.slots.map((x) => `- ${at(x, mine)}${theirs ? `${open}${t.zone(theirs, x.start)}${lang === "zh" ? "：" : ": "}${at(x, theirs)}${close}` : ""}`).join("\n"), t.pick);
  }
  if (plan.kind === "confirm_time") p.push(t.stands(t.slot(plan.time.day, plan.time.at), plan.time.zone && plan.time.clock === "theirs" ? t.zone(plan.time.zone, Date.parse(`${plan.time.day}T00:00Z`)) : "", Boolean(plan.time.place)), t.seeYou);
  // "Keep the piano lid closed" is no case that they close.
  if (plan.kind !== "thanks" && !FROM_CALENDAR.includes(plan.kind) && CLOSES_RE.test(mail.body)) p.push(t.keep);
  if (plan.kind === "give") p.push(t.giveEnd);
  const name = owner || "";
  const own = [t.hello(plan.to ? flat(plan.to) : ""), ...p.filter(Boolean), name ? t.bye(name) : ""].filter(Boolean).join("\n\n").replace(/([。！？]) +(?=[\u4e00-\u9fff“"])/g, "$1");
  // What a person has read and sends is their own mail: no line about the AI (decided 2026-12-31).
  const text = byOwner ? own : signedByAi(own, lang, owner);
  return lang === "zh" && writesTraditional(mail.body) ? inTraditional(text, [owner, plan.to]) : text;
}

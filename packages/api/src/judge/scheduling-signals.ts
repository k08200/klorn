/**
 * Scheduling detector, second version (flag JUDGE_SCHEDULING_V2, default OFF,
 * cohort-capable; docs/judge/lane-standard.md rules M1–M3 and I6, baseline
 * cluster "M1/M2/M3: MEETING → QUEUE").
 *
 * The first detector (keyword-policy.ts detectSchedulingIntent) is a short
 * English and Korean word list: on the lane benchmark it finds 27% of the
 * scheduling mail. It has no Chinese, misses calendar-system subjects in
 * Korean and Chinese ("초대:", "会议邀请"), misses cancellations, and misses any
 * proposal that does not say "meeting" next to "schedule".
 *
 * MEETING notifies, so this one is built precision-first. It keeps every
 * positive of the first detector except a calendar response ("Accepted: …"),
 * and adds four paths, each behind its own guards:
 *  1. calendar-subject: a calendar system's subject for an invitation, a change
 *     or a cancellation. Never bulk mail, never about an order or a sale, and
 *     only with a calendar shape: a date or clock time in the subject, or a
 *     labelled time line at the top of the body. "Invitation to our VIP sale"
 *     and "Cancelled: your order #48213" have neither.
 *  2. booking-change: a clinic, venue or salon cancelled or moved the user's
 *     booking. Never bulk, never an order, and the mail names a date.
 *  3. proposal: a PERSON proposes or changes a time for meeting. The time and
 *     the meeting are what the sentence proposes: a deadline ("by Friday",
 *     "내일까지", "周五之前") is not a proposed time, and a meeting that is only
 *     the object of another request ("the deck for Thursday's meeting",
 *     "회의 자료") is not a proposal.
 *  4. availability: a person asks when the user is free to meet.
 * Paths 3 and 4 never fire for an automated sender, a system or bulletin
 * address (notify@, newsletter@, community@…) or bulk mail.
 *
 * Pure. English, Korean and Chinese. Reads the subject and the first
 * SCAN_CHARS of the body only, so quoted history further down does not count.
 */

import { boundedFromValue, extractEmailAddress } from "../mail/email-address.js";
import { judgeFlagOpenTo } from "./judge-flags.js";
import { detectSchedulingIntent, isAutomatedSender } from "./keyword-policy.js";

export const JUDGE_SCHEDULING_V2_FLAG = "JUDGE_SCHEDULING_V2";

/** Default OFF. `cohort` opens it to ROLLOUT_COHORT_USER_IDS only. Read per call. */
export function isJudgeSchedulingV2Enabled(userId?: string | null): boolean {
  return judgeFlagOpenTo(JUDGE_SCHEDULING_V2_FLAG, userId);
}

export interface SchedulingMail {
  from?: string | null;
  subject?: string | null;
  snippet?: string | null;
  body?: string | null;
  labels?: string[] | null;
  hasListUnsubscribe?: boolean | null;
}

const SCAN_CHARS = 1200;
const BULK_LABELS = new Set(["CATEGORY_SOCIAL", "CATEGORY_PROMOTIONS", "SPAM"]);

function isBulk(email: SchedulingMail): boolean {
  return email.hasListUnsubscribe === true || (email.labels ?? []).some((l) => BULK_LABELS.has(l));
}

/**
 * System and bulletin addresses that write to many people: a "community call
 * on Thursday, can you make it?" from one of these is an announcement.
 */
const BULLETIN_ROLE_RE =
  /(?:^|[._+-])(?:notify|notifications?|invitations?|newsletters?|news|community|events?|marketing|digest|updates?|announce(?:ments?)?|campaigns?|promo(?:tions?)?|hello|team|info|mailer|alerts?|security|billing|orders?|support|help|service|notice)(?:[._+-][^@]*)?@/i;

/** A person wrote this: not an automated address, not a system or bulletin role. */
function fromAPerson(email: SchedulingMail): boolean {
  const from = email.from ?? "";
  if (!from.trim()) return true;
  if (isAutomatedSender(from)) return false;
  return !BULLETIN_ROLE_RE.test(boundedFromValue(extractEmailAddress(from)));
}

/** Orders, payments, tickets and sales use the same verbs (cancelled, new, invitation) and are not meetings. */
const COMMERCE_RE =
  /\b(?:orders?|shipments?|deliver(?:y|ies)|parcels?|packages?|subscriptions?|payments?|refunds?|invoices?|tickets?|sales?|deals?|offers?|coupons?|discounts?|workspace|membership|plan)\b|#\s?\d{3,}|주문|배송|결제|환불|구독|세일|특가|할인|쿠폰|이벤트 ?응모|订单|订阅|发货|快递|退款|支付|促销|优惠|特卖|折扣/i;

/** A calendar or booking system telling the user about an invitation, a change or a cancellation. */
const CALENDAR_CHANGE_SUBJECT_RE =
  /^\s*(?:(?:re|fwd?|회신|답장|转发|回复)\s*[:：]\s*)?(?:\[|【)?\s*(?:(?:updated |new )?invitation\s*:|invitation update\s*:|cancell?ed(?: event)?\s*:|event cancell?ed\s*:|new time proposed\s*:|proposed new time\s*:|new event\s*:|rescheduled\s*:|초대\s*[:：]|일정 ?초대|회의 ?초대|미팅 ?초대|일정 ?변경|일정 ?취소|취소된 일정|변경된 일정|새 시간 제안|会议邀请|會議邀請|[^\n]{0,20}邀请您参加[^\n]{0,12}会议|邀请更新|会议取消|會議取消|会议变更|日程邀请|日程变更|日程取消|预约变动)/i;

/** A date or a clock time written with digits: what a calendar system puts in a subject. */
const DATE_OR_CLOCK =
  "\\b\\d{1,2}:\\d{2}\\b|\\b\\d{1,2}\\s?(?:am|pm)\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}\\/\\d{1,2}\\b|\\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.? \\d{1,2}\\b|\\b\\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\b|\\d{1,2}\\s?월\\s?\\d{1,2}\\s?일|(?:오전|오후)\\s?\\d{1,2}\\s?시|\\d{1,2}\\s?月\\s?\\d{1,2}\\s?[日号]|(?:上午|下午|晚上|中午)\\s?\\d{1,2}\\s?[点點:：]";
const DATE_OR_CLOCK_RE = new RegExp(DATE_OR_CLOCK, "i");
/** "When: Tue 8 Dec, 11:30" at the top of a calendar system's body. */
const TIME_LINE_RE = new RegExp(
  `^\\s*(?:(?:original|event|meeting|new|proposed) )?(?:when|time|date(?:\\/time)?|일시|시간|날짜|[\\u4e00-\\u9fff]{0,4}(?:时间|時間|日期))\\s*[:：][^\\n]{0,60}(?:${DATE_OR_CLOCK})`,
  "im",
);

function hasCalendarShape(subject: string, bodyHead: string): boolean {
  return DATE_OR_CLOCK_RE.test(subject) || TIME_LINE_RE.test(bodyHead.slice(0, 600));
}

/** A calendar response: the meeting is settled and there is nothing to decide (standard I6). */
const CALENDAR_RESPONSE_SUBJECT_RE =
  /^\s*(?:\[|【)?\s*(?:accepted\s*:|tentative(?:ly accepted)?\s*:|수락\s*[:：]|수락됨|잠정적 수락|已接受|暂定接受)/i;
/** A reminder of something already settled. Switches off the new paths only, never the first detector. */
const CALENDAR_REMINDER_SUBJECT_RE =
  /^\s*(?:\[|【)?\s*(?:reminder\s*:|notification\s*:|일정 ?알림|리마인더|提醒\s*[:：]|日程提醒|会议提醒)/i;

const WEEKDAY =
  "mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
/** A clock time or a named day: "3pm", "14:30", "Thursday", "the 5th", "12월 3일", "오후 2시", "周四", "下午三点". */
const TIME_SOURCE = [
  "\\b\\d{1,2}(?::\\d{2})?\\s?(?:am|pm)\\b",
  "\\b\\d{1,2}:\\d{2}\\b",
  `\\b(?:${WEEKDAY})\\b`,
  "\\b(?:today|tomorrow|tonight|next week)\\b",
  "\\b\\d{1,2}(?:st|nd|rd|th)\\b",
  "\\d{1,2}\\s?월\\s?\\d{1,2}\\s?일",
  "\\d{1,2}\\s?일\\s?\\(",
  "(?:오전|오후|저녁|아침)\\s?\\d{1,2}\\s?시",
  "\\d{1,2}\\s?시(?:\\s?\\d{1,2}\\s?분|\\s?반)?",
  "[월화수목금토일]요일",
  "(?:오늘|내일|모레|다음 ?주|이번 ?주)",
  "\\d{1,2}\\s?月\\s?\\d{1,2}\\s?[日号]",
  "(?:周|星期|礼拜)[一二三四五六日天]",
  "(?:上午|下午|晚上|中午)\\s?[\\d一二三四五六七八九十两]{1,3}\\s?[点點]",
  "[\\d一二三四五六七八九十两]{1,3}\\s?[点點](?:半|钟|\\d{1,2}分)?",
  "(?:今天|明天|后天|下周|这周|本周)",
].join("|");

/** "by Friday", "before Thursday's meeting": the time is a deadline or belongs to an existing meeting. */
const DEADLINE_BEFORE_RE =
  /\b(?:by|before|until|till|due|prior to|ahead of|no later than|in time for|for)\s+(?:(?:the|this|next|our|end of(?: the)?|close of(?: business)?)\s+){0,2}$/i;
const DEADLINE_AFTER_RE =
  /^(?:\s?(?:까지|전까지|이전|내로|안에|之前|以前|以内|之内|截止|前(?![后後]))|['’]s\b)/;

/** Time expressions in the sentence that are offered as a time, not as a deadline. */
function freeTimes(sentence: string): number {
  let count = 0;
  for (const m of sentence.matchAll(new RegExp(TIME_SOURCE, "gi"))) {
    const at = m.index ?? 0;
    if (DEADLINE_BEFORE_RE.test(sentence.slice(Math.max(0, at - 40), at))) continue;
    if (DEADLINE_AFTER_RE.test(sentence.slice(at + m[0].length, at + m[0].length + 6))) continue;
    count++;
  }
  return count;
}

/** Things about a meeting that are not the meeting: its notes, deck, room, link. */
const MEETING_OBJECT_RE =
  /\b(?:meeting|call|session|workshop|interview|demo)(?:'s)? (?:notes?|minutes|deck|slides|materials?|agenda|recording|summary|room|link|invite|prep|follow-?up)\b|(?:회의|미팅) ?(?:자료|록|실|노트|안건|요약|링크)|(?:会议|會議)(?:纪要|紀要|资料|資料|室|记录|議程|议程|链接)/gi;

/** Meeting someone. A bare "call", "电话" or "통화" is left out: "customer service will call you" is not a meeting. */
const MEET_RE =
  /\b(?:meet(?:ing)?|(?:a|an|our|the|my|this|that|quick|short|brief|intro|video|zoom|phone|review|kick-?off|update|renewal|weekly|catch-?up|discovery|sync|\w+['’]s|\d+[- ]?min(?:ute)?) call|^call\b|sync|catch[- ]?up|visit|demo|interview|lunch|dinner|coffee|kick-?off|session|appointment|walk-?through|stand-?up|workshop|drop by|come by|stop by)\b|미팅|회의|상담|방문|면접|인터뷰|식사|점심|저녁 ?식사|뵙|뵐|만나|촬영|워크숍|킥오프|통화|会议|會議|开会|開會|(?:周|例|晨|早|复盘|筹备|碰头|讨论|评审|沟通|启动|分享)会|视频(?:会|看样|通话)|通个话|拜访|见面|见个面|面谈|面试|聚一|吃(?:个)?饭|火锅|当面|到店|看样|彩排|采访/im;

/** Asking the user to agree to a time. */
const PROPOSAL_QUESTION_RE = new RegExp(
  [
    "\\b(?:does|would|will) (?:that|this|it|\\w+day|\\d)[^.?!]{0,40}\\b(?:work|suit)\\b",
    "\\bare you (?:free|around|available)\\b",
    `\\b(?:can|could|would|shall|should) (?:you|we) (?:do|make|join|meet|grab|have|hop on|jump on)(?: (?:it|that|this|us|me|${WEEKDAY}|\\d|at|on|for a|a|the (?:call|meeting|session|demo|lunch|dinner)))`,
    "\\b(?:do you have|have you got|can i (?:grab|borrow|steal)|could i (?:grab|borrow|steal)) (?:\\d+|a few|some|half an?|an?) ?(?:min(?:ute)?s?|hours?|time)\\b",
    "\\b(?:how|what) about\\b",
    "\\bshall we (?:meet|do|say|catch up)\\b",
    "\\blet'?s (?:meet|do|say|catch up|grab)\\b",
    "\\bfree (?:on|at|for)\\b",
    "\\bworks? for you\\b",
    "어떠(?:세요|신가요|실까요|십니까|신지|니|냐)|어때|괜찮(?:지|아|으세요|으실까요|으신가요|으신지)|가능하(?:세요|실까요|신가요|신지|십니까)|되(?:세요|실까요|시나요)|뵐 수 있|뵙(?:고|겠|기)|방문(?:하고|드리|해도|드려도)",
    "方便[^。？?\\n]{0,24}[吗么]|可以吗|行吗|有空|有时间|能否|能不能|来不来|想约|约(?:个|一下|您|你)|定在",
  ].join("|"),
  "i",
);

/** Telling the user a meeting moved or is off. */
const CHANGE_RE =
  /\b(?:(?:i'?ve|we'?ve|i|we) (?:booked|moved|set up|scheduled|pushed|shifted)|(?:moved|moving|pushed|pushing|shifted) (?:to|from|back|up)|need(?:s)? to (?:cancel|move|push|reschedule|postpone)|have to (?:cancel|move|push|reschedule|postpone)|is (?:off|cancell?ed|postponed)|(?:has been|been|was) (?:cancell?ed|postponed|moved|rescheduled)|reschedul\w*|postpon\w*|instead of)\b|옮기|옮길|옮겨|변경(?:되었|됐|하게|합니다|드립니다)|미뤄|미루|연기|취소(?:되었|됐|하게|합니다|드립니다|해야)|으로 하(?:죠|시죠|면)|改到|改期|改时间|改成|推迟|延期|提前到|取消/i;

/** Asking when the user is free, without proposing a time. */
const AVAILABILITY_RE =
  /\b(?:which (?:day|time|slot|date)s?\b[^.?!]{0,40}\b(?:works?|suits?|is best|are best)|what (?:day|time|date)s?\b[^.?!]{0,40}\b(?:works?|suits?|is best)|when (?:are you|would you be|is a good time|works)|your availability|a (?:couple|few) (?:of )?(?:times|slots|options) that work|send (?:me |over )?(?:some |a few )?(?:times|slots)|pick a (?:day|time|slot|date))\b|편하신 (?:시간|날|일정)|가능하신 (?:시간|날|일정|날짜)|괜찮으신 (?:시간|날|일정)|시간 (?:두어 개|몇 개|알려)|언제(?:가|쯤)? (?:괜찮|편하|가능|좋으)|날짜 정|일정 (?:조율|잡)|什么时候(?:方便|有空|有时间)|哪天(?:方便|有空|合适)|哪个时间|您看(?:哪天|什么时候|哪个时间)|时间您定|约个时间|定个时间/i;

/**
 * A public event the user is asked to speak at or attend has a date, but the
 * date is not a proposed meeting time (standard M1: "will you speak at DevWorld
 * on 14 March?" is a request, Q4).
 */
const PUBLIC_EVENT_RE =
  /\b(?:speak(?:er|ing)?|keynote|conference|summit|panel|guest lecture|give a talk|webinar|livestream|community call|town hall|office hours|meetup)\b|연사|특강|강연|세미나|컨퍼런스|출강|웨비나|설명회|演讲|讲座|论坛|峰会|分享嘉宾|直播|发布会|线上分享/i;

const meets = (sentence: string) => MEET_RE.test(sentence.replace(MEETING_OBJECT_RE, " "));

/** A deadline, a delivery or a payment has a time too, and is not a meeting. */
const NOT_A_MEETING_RE =
  /\b(?:deadline|due|deliver(?:y|ed|ies)?|ship(?:ment|ping|ped)?|launch|release|deploy(?:ment)?|payment|invoice|order|submission|submit|draft|proofs?|files?)\b|마감|납품|납기|배송|출고|결제|입금|발송|제출|截止|交货|发货|付款|上线|交付|提交|交稿/i;

const CLOCK_RE =
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2}:\d{2}\b|\d{1,2}\s?시|[\d一二三四五六七八九十两]{1,3}\s?[点點]/i;
/** "can you make it?", "does that work?": a question about a time given just before. */
const BARE_QUESTION_RE =
  /\b(?:can you (?:make it|come|join)|does that work|would that work|works? for you|are you (?:free|in|around))\b|어때|괜찮(?:지|아)|되는지|方便[吗么]|来不来|可以吗|行吗/i;
/** "do you have 30 minutes": asking for someone's time is asking to meet. */
const DURATION_ASK_RE =
  /\b(?:do you have|have you got|can i (?:grab|borrow|steal)|could i (?:grab|borrow|steal)) (?:\d+|a few|some|half an?|an?) ?(?:min(?:ute)?s?|hours?)\b|\d+ ?분 ?(?:정도 )?(?:시간|통화)|(?:半|[\d一二两]) ?(?:个)?小时(?:的)?时间/i;
const CANCEL_RE = /\bcancell?(?:ed|ing)?\b|\bis off\b|취소|取消/i;
const MOVED_TO_CLOCK_RE =
  /\b(?:moved|moving|pushed|pushing|shifted|rescheduled)\b[^.!?\n]{0,60}\bto\b[^.!?\n]{0,20}\d|(?:로|으로) (?:옮기|옮겼|변경)|改到|改成|提前到|推迟到/i;
/** The join block a meeting tool pastes under a person's note. */
const JOIN_BLOCK_RE = /\b(?:microsoft teams meeting|join zoom meeting|meeting id\s*[:：])/i;

/**
 * A person proposes a time for meeting, or says a meeting moved or is off.
 * What is proposed has to be the meeting: the sentence (or the one before it)
 * names one, or the sentence offers a clock time and is about nothing else
 * that has a time (a delivery, a payment, a deadline).
 */
function proposesMeeting(text: string): boolean {
  if (JOIN_BLOCK_RE.test(text)) return true;
  const sentences = text
    .split(/(?<=[。！？])|(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
  for (const [i, sentence] of sentences.entries()) {
    const named = meets(sentence) || DURATION_ASK_RE.test(sentence);
    const context = named || (i > 0 && meets(sentences[i - 1]));
    const other = NOT_A_MEETING_RE.test(sentence);
    const times = freeTimes(sentence);
    const clock = times > 0 && CLOCK_RE.test(sentence) && !other;
    const question = /[?？]\s*$/.test(sentence);
    if (question && times > 0 && PROPOSAL_QUESTION_RE.test(sentence) && (context || clock))
      return true;
    // "Thursday 10:00 or Friday 14:00?"
    if (
      question &&
      times > 1 &&
      /\bor\b|아니면|또는|或者?|还是/i.test(sentence) &&
      (context || clock)
    )
      return true;
    // "…Saturday the 5th, 6pm, my place. Can you make it?"
    if (question && times === 0 && !other && BARE_QUESTION_RE.test(sentence)) {
      const before = sentences.slice(Math.max(0, i - 3), i);
      if (before.some((x) => freeTimes(x) > 0 && !NOT_A_MEETING_RE.test(x)) && before.some(meets))
        return true;
    }
    // A change: "our call is off", "I've moved today's 4pm review to 5:30pm".
    if (CHANGE_RE.test(sentence)) {
      if (named && (times > 0 || CANCEL_RE.test(sentence))) return true;
      if (!other && MOVED_TO_CLOCK_RE.test(sentence) && CLOCK_RE.test(sentence)) return true;
    }
  }
  return false;
}

/** The other side cancelled or moved a booking: a clinic, a venue, a salon. */
const BOOKING_RE = /\b(?:reservation|appointment|booking)\b|예약|대관|预约|预订/i;
const BOOKING_CHANGE_RE =
  /\b(?:has been cancell?ed|was cancell?ed|been cancell?ed by|we (?:have|had) to cancel|will be away|unable to (?:honou?r|keep)|has (?:been )?(?:moved|changed|rescheduled))\b|취소(?:되어|되었|하게 되)|변경되었|예약 상태가 변경|已取消您|取消您的|预约变动|时间已变更/i;
const OWN_REQUEST_RE =
  /\b(?:as (?:you )?requested|at your request|you (?:have )?(?:cancell?ed|changed|rescheduled)|your (?:cancellation|change|reschedul\w+)(?: request)? (?:is|has been|was) (?:confirmed|processed|completed))\b|요청하신|고객님이 (?:취소|변경)|직접 (?:취소|변경)|您已(?:取消|修改|变更)|根据您的(?:申请|要求)|您[^。\n]{0,30}提交的(?:改约|改期|取消|变更)申请/i;

function bookingChangedByOtherSide(text: string): boolean {
  return BOOKING_RE.test(text) && BOOKING_CHANGE_RE.test(text) && !OWN_REQUEST_RE.test(text);
}

function asksAvailability(text: string, window = 260): boolean {
  const m = AVAILABILITY_RE.exec(text);
  if (!m) return false;
  return meets(text.slice(Math.max(0, m.index - window), m.index + window));
}

export type SchedulingVerdict =
  | {
      scheduling: true;
      why: "calendar-subject" | "first-detector" | "proposal" | "availability" | "booking-change";
    }
  | { scheduling: false; why: "bookkeeping" | "bulk" | "none" };

export function schedulingVerdict(email: SchedulingMail): SchedulingVerdict {
  const subject = email.subject ?? "";
  // "Accepted: Roadmap sync": a response, nothing to decide. A subject that
  // asks something is not a calendar system's response.
  if (CALENDAR_RESPONSE_SUBJECT_RE.test(subject) && !/[?？]/.test(subject))
    return { scheduling: false, why: "bookkeeping" };
  // Every other positive of the first detector stands, "Reminder: can we
  // reschedule…?" included.
  if (detectSchedulingIntent(email)) return { scheduling: true, why: "first-detector" };
  // From here on the paths are new. Guards first.
  if (isBulk(email)) return { scheduling: false, why: "bulk" };
  if (CALENDAR_REMINDER_SUBJECT_RE.test(subject)) return { scheduling: false, why: "bookkeeping" };
  const body = (email.body || email.snippet || "").slice(0, SCAN_CHARS);
  const commerce = COMMERCE_RE.test(subject);
  if (
    !commerce &&
    !COMMERCE_RE.test(body.slice(0, 300)) &&
    CALENDAR_CHANGE_SUBJECT_RE.test(subject) &&
    hasCalendarShape(subject, body)
  )
    return { scheduling: true, why: "calendar-subject" };
  const text = `${subject}\n${body}`;
  // A change the user made themselves, confirmed back to them, is bookkeeping.
  if (BOOKING_RE.test(text) && OWN_REQUEST_RE.test(text))
    return { scheduling: false, why: "bookkeeping" };
  if (!commerce && bookingChangedByOtherSide(text) && DATE_OR_CLOCK_RE.test(text))
    return { scheduling: true, why: "booking-change" };
  if (!fromAPerson(email) || PUBLIC_EVENT_RE.test(text)) return { scheduling: false, why: "none" };
  if (proposesMeeting(text)) return { scheduling: true, why: "proposal" };
  if (asksAvailability(text)) return { scheduling: true, why: "availability" };
  return { scheduling: false, why: "none" };
}

/**
 * The two scheduling signals of the v2 tier rule under JUDGE_SCHEDULING_V2:
 * `scheduling` (certain: a calendar system's subject or the first detector)
 * decides first, as before; `schedulingWide` (a proposal, an availability
 * request, a booking the other side changed) decides after an urgent or
 * promotional score. Bookkeeping switches both off.
 */
export function schedulingSignalsV2(email: SchedulingMail): {
  scheduling: boolean;
  schedulingWide: boolean;
} {
  const v = schedulingVerdict(email);
  if (!v.scheduling) return { scheduling: false, schedulingWide: false };
  const certain = v.why === "calendar-subject" || v.why === "first-detector";
  return { scheduling: certain, schedulingWide: !certain };
}

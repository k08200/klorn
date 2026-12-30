/**
 * Scheduling detector, second version (flag JUDGE_SCHEDULING_V2, default OFF;
 * docs/judge/lane-standard.md rules M1–M3 and I6, baseline cluster
 * "M1/M2/M3: MEETING → QUEUE").
 *
 * The first detector (keyword-policy.ts detectSchedulingIntent) is a short
 * English and Korean word list: on the lane benchmark it finds 27% of the
 * scheduling mail. It has no Chinese, misses calendar-system subjects in
 * Korean and Chinese ("초대:", "会议邀请"), misses cancellations, and misses any
 * proposal that does not say "meeting" next to "schedule".
 *
 * This one keeps every positive of the first and adds three, all deterministic:
 *  1. calendar-system subjects for invitations, changes and cancellations;
 *  2. a proposal: a time expression, a word for meeting someone, and a
 *     question or change cue, close together in a mail that is not bulk;
 *  3. an availability request for a meeting.
 * It also removes one class the first let through: calendar bookkeeping
 * (acceptances, reminders), which needs no decision (rule I6).
 *
 * Pure. English, Korean and Chinese. Reads the subject and the first
 * SCAN_CHARS of the body only, so quoted history further down does not count.
 */

import { dynamicFlag } from "../ops/feature-flags.js";
import { detectSchedulingIntent } from "./keyword-policy.js";

export const JUDGE_SCHEDULING_V2_FLAG = "JUDGE_SCHEDULING_V2";

/** Default OFF. Read per call. */
export function isJudgeSchedulingV2Enabled(): boolean {
  return dynamicFlag(process.env, JUDGE_SCHEDULING_V2_FLAG);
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

/** A calendar or booking system telling the user about an invitation, a change or a cancellation. */
const CALENDAR_CHANGE_SUBJECT_RE =
  /^\s*(?:(?:re|fwd?|회신|답장|转发|回复)\s*[:：]\s*)?(?:\[|【)?\s*(?:(?:updated |new )?invitation\b|invitation update|cancell?ed(?: event)?\s*:|event cancell?ed|new time proposed|proposed new time|new event\s*:|rescheduled\s*:|초대\s*[:：]|일정 ?초대|회의 ?초대|미팅 ?초대|일정 ?변경|일정 ?취소|취소된 일정|변경된 일정|새 시간 제안|会议邀请|會議邀請|[^\n]{0,20}邀请您参加[^\n]{0,12}会议|邀请更新|会议取消|會議取消|会议变更|日程邀请|日程变更|日程取消|预约变动)/i;

/** Bookkeeping about something already settled: nothing to decide (standard I6). */
const CALENDAR_BOOKKEEPING_SUBJECT_RE =
  /^\s*(?:\[|【)?\s*(?:accepted\s*:|tentative(?:ly accepted)?\s*:|reminder\s*:|notification\s*:|수락\s*[:：]|수락됨|잠정적 수락|일정 ?알림|리마인더|已接受|暂定接受|提醒\s*[:：]|日程提醒|会议提醒)/i;

const WEEKDAY =
  "mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
/** A clock time or a named day: "3pm", "14:30", "Thursday", "the 5th", "12월 3일", "오후 2시", "周四", "下午三点". */
const TIME_RE = new RegExp(
  [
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
  ].join("|"),
  "i",
);

/** Meeting someone: a call, a visit, a meal. Not "meeting notes": the cue below has to be there too. */
const MEET_RE =
  /\b(?:meet(?:ing)?|call|sync|catch[- ]?up|visit|demo|interview|lunch|dinner|coffee|kick-?off|session|appointment|walk-?through|stand-?up|workshop|drop by|come by|stop by)\b|미팅|회의|통화|콜|상담|방문|면접|인터뷰|식사|점심|저녁|뵙|만나|촬영|워크숍|킥오프|会议|會議|开会|開會|通话|电话|视频|拜访|见面|面谈|面试|聚|吃饭|当面|到店|看样|沟通会|启动会|评审|彩排|采访/i;

/** Asking the user to agree to a time, or telling them a time changed. */
const PROPOSAL_CUE_RE =
  /\b(?:does (?:that|this|it|\w+day)\b[^.?!]{0,40}\bwork|would (?:that|this|\w+day)\b[^.?!]{0,40}\b(?:work|suit)|are you (?:free|around|available)|can you (?:do|make|join)|could you (?:do|make|join)|how about|what about|shall we|let'?s (?:meet|do|say)|free (?:on|at|for)|works? for you|pencil(?:led)? (?:in|you)|booking the|i'?ve (?:booked|moved|set up|scheduled)|(?:moved|moving|pushed|pushing|shifted) (?:to|from|back|up)|need to (?:cancel|move|push|reschedule)|is (?:off|cancell?ed)|(?:has been|been|was) cancell?ed|cancell?ing|reschedul\w*|instead of)\b|어떠(?:세요|신가요|실까요|십니까|신지|니|냐)|어때|괜찮으(?:세요|실까요|신가요|신지)|가능하(?:세요|실까요|신가요|신지|십니까)|되(?:세요|실까요|시나요)|뵙(?:고|겠|기)|방문(?:하고|드리|해도|드려도)|예약하고 싶|잡(?:았|을|아)|옮기|옮길|변경(?:되었|됐|하게|합니다|드립니다)|미뤄|연기|취소(?:되었|됐|하게|합니다|드립니다|말씀)|으로 하(?:죠|시죠|면)|方便吗|方便么|可以吗|行吗|有空|有时间|能否|能不能|来不来|想预约|预约|想约|约(?:个|一下|您|你)|定在|定了|改到|改期|改时间|推迟|提前到|取消/i;

/** Asking when the user is free, without proposing a time. */
const AVAILABILITY_RE =
  /\b(?:which (?:day|time|slot|date)s?\b[^.?!]{0,40}\b(?:work|suit|is best|are best)|what (?:day|time|date)s?\b[^.?!]{0,40}\b(?:work|suit|is best)|when (?:are you|would you be|is a good time|works)|your availability|a (?:couple|few) (?:of )?(?:times|slots|options) that work|send (?:me |over )?(?:some |a few )?(?:times|slots)|pick a (?:day|time|slot|date))\b|편하신 (?:시간|날|일정)|가능하신 (?:시간|날|일정|날짜)|괜찮으신 (?:시간|날|일정)|시간 (?:두어 개|몇 개|알려)|언제(?:가|쯤)? (?:괜찮|편하|가능|좋으)|날짜 정|일정 (?:조율|잡)|什么时候(?:方便|有空|有时间)|哪天(?:方便|有空|合适)|哪个时间|您看(?:哪天|什么时候|哪个时间)|时间您定|约个时间|定个时间/i;

function isBulk(email: SchedulingMail): boolean {
  return email.hasListUnsubscribe === true || (email.labels ?? []).some((l) => BULK_LABELS.has(l));
}

/**
 * A public event the user is asked to speak at or attend has a date, but the
 * date is not a proposed meeting time (standard M1: "will you speak at DevWorld
 * on 14 March?" is a request, Q4).
 */
const PUBLIC_EVENT_RE =
  /\b(?:speak(?:er|ing)?|keynote|conference|summit|panel|guest lecture|give a talk)\b|연사|특강|강연|세미나|컨퍼런스|출강|演讲|讲座|论坛|峰会|分享嘉宾/i;

/** A time, a way of meeting and a proposal cue within `window` characters of each other. */
function proposesTime(text: string, window = 260): boolean {
  const cueRe = new RegExp(PROPOSAL_CUE_RE.source, "gi");
  for (const cue of text.matchAll(cueRe)) {
    const at = cue.index ?? 0;
    const near = text.slice(Math.max(0, at - window), at + window);
    if (TIME_RE.test(near) && MEET_RE.test(near)) return true;
  }
  return false;
}

/** A time and a way of meeting next to a question: "Thursday 10:00 or Friday 14:00?" */
function asksAboutTime(text: string, window = 200): boolean {
  for (const q of text.matchAll(/[?？]/g)) {
    const at = q.index ?? 0;
    const near = text.slice(Math.max(0, at - window), at + 1);
    if (TIME_RE.test(near) && MEET_RE.test(near)) return true;
  }
  return false;
}

/** The other side cancelled or moved a booking: a clinic, a venue, a salon. */
const BOOKING_RE = /\b(?:reservation|appointment|booking)\b|예약|대관|预约|预订/i;
const BOOKING_CHANGE_RE =
  /\b(?:has been cancell?ed|was cancell?ed|been cancell?ed by|we (?:have|had) to cancel|will be away|unable to (?:honou?r|keep)|has (?:been )?(?:moved|changed|rescheduled))\b|취소(?:되어|되었|하게 되)|변경되었|예약 상태가 변경|已取消您|取消您的|预约变动|时间已变更/i;
const OWN_REQUEST_RE =
  /\b(?:as (?:you )?requested|at your request|you (?:have )?(?:cancell?ed|changed|rescheduled)|your (?:cancellation|change) (?:is|has been) confirmed)\b|요청하신|고객님이 (?:취소|변경)|직접 (?:취소|변경)|您已(?:取消|修改|变更)|根据您的(?:申请|要求)/i;

function bookingChangedByOtherSide(text: string): boolean {
  return BOOKING_RE.test(text) && BOOKING_CHANGE_RE.test(text) && !OWN_REQUEST_RE.test(text);
}

function asksAvailability(text: string, window = 260): boolean {
  const m = AVAILABILITY_RE.exec(text);
  if (!m) return false;
  return MEET_RE.test(text.slice(Math.max(0, m.index - window), m.index + window));
}

export type SchedulingVerdict =
  | {
      scheduling: true;
      why: "calendar-subject" | "first-detector" | "proposal" | "availability" | "booking-change";
    }
  | { scheduling: false; why: "bookkeeping" | "bulk" | "none" };

export function schedulingVerdict(email: SchedulingMail): SchedulingVerdict {
  const subject = email.subject ?? "";
  if (CALENDAR_BOOKKEEPING_SUBJECT_RE.test(subject))
    return { scheduling: false, why: "bookkeeping" };
  if (CALENDAR_CHANGE_SUBJECT_RE.test(subject))
    return { scheduling: true, why: "calendar-subject" };
  if (detectSchedulingIntent(email)) return { scheduling: true, why: "first-detector" };
  if (isBulk(email)) return { scheduling: false, why: "bulk" };
  const text = `${subject}\n${(email.body || email.snippet || "").slice(0, SCAN_CHARS)}`;
  // A change the user made themselves, confirmed back to them, is bookkeeping.
  if (BOOKING_RE.test(text) && OWN_REQUEST_RE.test(text))
    return { scheduling: false, why: "bookkeeping" };
  if (bookingChangedByOtherSide(text)) return { scheduling: true, why: "booking-change" };
  if (PUBLIC_EVENT_RE.test(text)) return { scheduling: false, why: "none" };
  if (proposesTime(text) || asksAboutTime(text)) return { scheduling: true, why: "proposal" };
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

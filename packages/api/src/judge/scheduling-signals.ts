/**
 * Scheduling detector, second version (flag JUDGE_SCHEDULING_V2, default OFF,
 * cohort-capable; docs/judge/lane-standard.md rules M1–M3 and I6, baseline
 * cluster "M1/M2/M3: MEETING → QUEUE").
 *
 * The first detector (keyword-policy.ts detectSchedulingIntent) is a short
 * English and Korean word list. It has no Chinese, misses calendar-system
 * subjects in Korean and Chinese ("초대:", "会议邀请") and misses cancellations.
 *
 * MEETING notifies, so this one is built precision-first. It keeps every
 * positive of the first detector except a calendar response ("Accepted: …"),
 * and adds two paths, each behind its own guards:
 *  1. calendar-subject: a calendar system's subject for an invitation, a change
 *     or a cancellation. Never bulk mail; never about an order, a sale, a
 *     flight, a delivery, a show or maintenance; and only with calendar-system
 *     evidence: the "… @ time" title form, an invitation's labelled lines
 *     (who, event, meeting id) next to its time line, or a calendar product's
 *     own address with a time. A prefix and a date are not enough:
 *     "Cancelled: flight KE123 on Dec 28" is not a meeting.
 *  2. booking-change: a clinic, venue or salon cancelled or moved the user's
 *     booking. Never bulk; one sentence has to say the booking itself changed
 *     (not its invoice, price or delivery); and the mail names a date.
 *
 * What it deliberately does NOT do: read a person's free-text proposal ("does
 * Thursday 3pm work?"). A rule-based version of that was built and measured on
 * a held-out slice written after it was frozen: it was right 4 times in 8.
 * Wording cannot tell "can you make it Thursday?" about a meeting from the
 * same words about a delivery or a webinar, so that path was removed; it needs
 * a question to the model, like the sales and bulk checks.
 *
 * Pure. English, Korean and Chinese. Reads the subject and the first
 * SCAN_CHARS of the body only, so quoted history further down does not count.
 */

import { boundedFromValue, extractEmailAddress } from "../mail/email-address.js";
import { judgeFlagOpenTo } from "./judge-flags.js";
import { detectSchedulingIntent } from "./keyword-policy.js";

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

/** Google's title form: "Invitation: Board sync @ Tue Oct 27, 3pm". */
const AT_TIME_TITLE_RE = new RegExp(
  `[:：][^@\\n]{1,200}@\\s?[^\\n]{0,24}(?:${DATE_OR_CLOCK}|\\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\b|\\d{4}년)`,
  "i",
);
/** A calendar product's own address: calendar-notification@, calendar_noreply@, …@calendar.vendor. */
const CALENDAR_SENDER_RE = /(?:^|[._+-])calendars?(?:[._+-][^@]*)?@|@(?:[a-z0-9-]+\.)*calendar\./i;
/** The labelled lines an invitation carries besides its time: who, what, how to join. */
const INVITATION_LINE_RE =
  /^\s*(?:who|organi[sz]er|attendees?|invitees?(?: email)?|guests?|host|event|canceled by|cancelled by|주최자|참석자|초대한 사람|일정 제목|组织者|發起人|发起人|与会者|参会人|参与者|邀请人|会议主题|會議主題|会议号|會議號)\s*[:：]|\b(?:meeting id|joining info|join with google meet|join zoom meeting|microsoft teams meeting)\b|회의 ?ID|会议 ?ID/im;
/** Things that have a date and a "cancelled"/"new"/"invitation" subject and are not meetings. */
const NOT_CALENDAR_RE =
  /\b(?:flights?|airlines?|boarding|trains?|ktx|check-?in|courier|pick-?up|parcels?|festival|concert|live|special|maintenance|downtime|outage|webinar)\b|항공|출발|탑승|열차|택배|수거|감사제|오픈|콘서트|예매|라이브|점검|航班|列车|登机|快递|派送|演唱会|门票|维护|直播/i;

/**
 * Real calendar-system evidence, not just a date: the "… @ time" title form, an
 * invitation's labelled lines next to its time line, or a calendar product's
 * own address with a time.
 */
function hasCalendarEvidence(email: SchedulingMail, subject: string, bodyHead: string): boolean {
  if (AT_TIME_TITLE_RE.test(subject)) return true;
  const head = bodyHead.slice(0, 700);
  const timed = TIME_LINE_RE.test(head);
  if (timed && INVITATION_LINE_RE.test(head)) return true;
  const address = boundedFromValue(extractEmailAddress(email.from ?? ""));
  return CALENDAR_SENDER_RE.test(address) && (timed || DATE_OR_CLOCK_RE.test(subject));
}

/** A calendar response: the meeting is settled and there is nothing to decide (standard I6). */
const CALENDAR_RESPONSE_SUBJECT_RE =
  /^\s*(?:\[|【)?\s*(?:accepted\s*:|tentative(?:ly accepted)?\s*:|수락\s*[:：]|수락됨|잠정적 수락|已接受|暂定接受)/i;
/** A reminder of something already settled. Switches off the new paths only, never the first detector. */
const CALENDAR_REMINDER_SUBJECT_RE =
  /^\s*(?:\[|【)?\s*(?:reminder\s*:|notification\s*:|일정 ?알림|리마인더|提醒\s*[:：]|日程提醒|会议提醒)/i;

/** The other side cancelled or moved a booking: a clinic, a venue, a salon. */
const BOOKING_RE = /\b(?:reservation|appointment|booking)\b|예약|대관|预约|预订/i;
const BOOKING_CHANGE_RE =
  /\b(?:has been cancell?ed|was cancell?ed|been cancell?ed by|we (?:have|had) to cancel|will be away|unable to (?:honou?r|keep)|has (?:been )?(?:moved|changed|rescheduled))\b|취소(?:되어|되었|하게 되)|변경되었|예약 상태가 변경|已取消您|取消您的|预约变动|时间已变更/i;
const OWN_REQUEST_RE =
  /\b(?:as (?:you )?requested|at your request|you (?:have )?(?:cancell?ed|changed|rescheduled)|your (?:cancellation|change|reschedul\w+)(?: request)? (?:is|has been|was) (?:confirmed|processed|completed))\b|요청하신|고객님이 (?:취소|변경)|직접 (?:취소|변경)|您已(?:取消|修改|变更)|根据您的(?:申请|要求)|您[^。\n]{0,30}提交的(?:改约|改期|取消|变更)申请/i;

/** The sentence is about money, goods or transport that came with a booking, not the booking's time. */
const NOT_THE_BOOKING_RE =
  /\b(?:invoice|receipt|price|rate|fee|total|amount|payment|refund|deposit|order|delivery|courier|parcel|flight|ticket|package|product|item)s?\b|#\s?\d{3,}|상품|가격|요금|금액|세금계산서|영수증|결제|환불|배송|택배|항공|价格|费用|金额|发票|订单|快递|航班|商品/i;

/**
 * One sentence says the booking itself was cancelled or moved by the other
 * side: "Your appointment has been cancelled by the clinic." An invoice for an
 * appointment that "has been changed" is about the invoice.
 */
function bookingChangedByOtherSide(text: string): boolean {
  if (OWN_REQUEST_RE.test(text)) return false;
  return text
    .split(/(?<=[。！？])|(?<=[.!?])\s+|\n+/)
    .some(
      (sentence) =>
        BOOKING_RE.test(sentence) &&
        BOOKING_CHANGE_RE.test(sentence) &&
        !NOT_THE_BOOKING_RE.test(sentence),
    );
}

export type SchedulingVerdict =
  | {
      scheduling: true;
      why: "calendar-subject" | "first-detector" | "booking-change";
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
  const text = `${subject}\n${body}`;
  const head = `${subject}\n${body.slice(0, 400)}`;
  if (
    CALENDAR_CHANGE_SUBJECT_RE.test(subject) &&
    !COMMERCE_RE.test(head) &&
    !NOT_CALENDAR_RE.test(head) &&
    hasCalendarEvidence(email, subject, body)
  )
    return { scheduling: true, why: "calendar-subject" };
  // A change the user made themselves, confirmed back to them, is bookkeeping.
  if (BOOKING_RE.test(text) && OWN_REQUEST_RE.test(text))
    return { scheduling: false, why: "bookkeeping" };
  if (!COMMERCE_RE.test(subject) && bookingChangedByOtherSide(text) && DATE_OR_CLOCK_RE.test(text))
    return { scheduling: true, why: "booking-change" };
  return { scheduling: false, why: "none" };
}

/**
 * The two scheduling signals of the v2 tier rule under JUDGE_SCHEDULING_V2:
 * `scheduling` (certain: a calendar system's subject or the first detector)
 * decides first, as before; `schedulingWide` (a booking the other side
 * changed) decides after an urgent or promotional score. Bookkeeping switches
 * both off.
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

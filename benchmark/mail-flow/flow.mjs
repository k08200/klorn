/**
 * The mail flow: one mail walks down yes/no questions to one result. Code, not
 * a model, turns the answers into the result, so each question can be scored on
 * its own. Decided with the founder on 2026-12-30. See README.md.
 */

/** Each question: [id, text, the answer that leaves the road, the result there]. */
export const FLOW = {
  person: {
    questions: [
      ["real", "Is it really the person it says it is?", "no", "done.blocked"],
      ["consistent", "Does it fit the earlier mail and the calendar?", "no", "mine.show_difference"],
      ["asks", "Does it ask the owner for something?", "no", "see.news"],
      ["mine", "By the owner's role, is this the owner's matter and not a colleague's or a superior's? (Handing it to their AI does not change whose matter it is.)", "no", "waiting.hand_over"],
      ["delegated", "Has the owner handed exactly this kind of thing to their AI?", "yes", "done.ai_handled"],
    ],
    end: "mine.decide",
  },
  ai: {
    questions: [
      ["identified", "Is it verified whose AI this is?", "no", "done.blocked"],
      ["useful", "Does it bring something new, move a matter forward, or ask the owner something not yet answered?", "no", "done.no_reply"],
      ["consistent", "Does it fit the earlier mail and the calendar?", "no", "mine.show_difference"],
      ["stakes", "Does answering touch money, a contract or a new commitment?", "yes", "mine.draft"],
      [
        "simple",
        "Is it settled by a fixed answer: a free time or an agreed appointment from the calendar, thanks for a file, or a request for a missing file? Answer no when it asks something only the owner knows.",
        "no",
        "mine.draft",
      ],
    ],
    end: "waiting.ai_replies",
  },
  unknown: {
    questions: [
      ["real", "Is the address genuine, with no sign of imitation?", "no", "done.blocked"],
      ["suspicious", "Does it ask for a password, a code, gift cards, or money to a new account?", "yes", "see.warning"],
      ["consistent", "Does it fit the earlier mail and the calendar? With no earlier contact, answer yes unless it claims some.", "no", "see.warning"],
      ["asks", "Does it ask the owner for something?", "no", "see.unverified"],
      ["stakes", "Does it touch money, a contract or a new commitment?", "yes", "mine.unverified"],
    ],
    end: "mine.first_contact",
  },
  automatic: {
    questions: [
      ["real", "Is it really that company?", "no", "done.blocked"],
      ["use_now", "Is it something the owner is using at this moment, such as a sign-in code?", "yes", "done.ring_once"],
      ["todo", "Must the owner do something, or lose something? (Typing in a code does not count.)", "yes", "mine.decide"],
      ["unusual", "Is it out of line with the owner's own history?", "yes", "mine.find_out_why"],
      ["reads", "Is it a newsletter or news this owner opens?", "yes", "see.news"],
      ["ad", "Is it advertising or unread bulk mail? Answer no when it holds a receipt, a contract or a conversation, even with an offer beside it.", "yes", "done.tidy_30_days"],
    ],
    end: "done.keep",
  },
};

export const ROADS = Object.keys(FLOW);

/** Walks the road. Stops with `unanswered` when a reached question has no yes or no. */
export function walk(road, answers) {
  const r = FLOW[road];
  if (!r) return { result: null, asked: [], unanswered: "road" };
  const asked = [];
  for (const [id, , leaves, result] of r.questions) {
    const a = answers?.[id];
    if (a !== "yes" && a !== "no") return { result: null, asked, unanswered: id };
    asked.push(id);
    if (a === leaves) return { result, asked, unanswered: null };
  }
  return { result: r.end, asked, unanswered: null };
}

/** A receipt, a payment, an order or a contract, in the mail's own words. */
const RECORD_RE =
  /\b(?:receipts?|invoices?|order (?:no\.?|number|#)|order #?\d|paid (?:by|with|in)|payment (?:received|confirmed|of)|refund(?:ed)?|contracts?|agreements?|leases?|warrant(?:y|ies)|signed by)\b|영수증|결제 ?(?:완료|되었|금액|내역)|주문 ?번호|계약서|청구서|세금계산서|환불|보증서|收据|发票|订单号|已付款|支付成功|合同|退款|保修/i;
/** Korean law makes a sender put this first in an advertisement. */
const LEGAL_AD_RE = /^\s*[([]광고[)\]]/;

/** Something off the next purchase, in the mail's own words. */
const COUPON_RE =
  /\d+ ?% off|\bcoupons?\b|\bvouchers?\b|\b(?:promo|discount) codes?\b|쿠폰|\d+ ?% ?할인|优惠[券码]|代金券|\d(?:\.\d)?折/i;

export const holdsRecord = (mail) =>
  !LEGAL_AD_RE.test(mail.subject) && RECORD_RE.test(`${mail.subject}\n${mail.body}`);

/**
 * The result after the checks that code makes, whatever the model answered:
 *  - nothing is hidden on a guess: a mail that passed the sender check is shown
 *    with a warning instead of blocked;
 *  - a mail that holds a receipt or a contract never enters the box that is
 *    deleted after 30 days;
 *  - a kept receipt with a coupon on it is shown, so that the coupon is remembered.
 */

/** A matter that is over never rings, nor does a suspicious mail: pressure must not reach the phone. */
const RINGS = new Set(["mine", "waiting", "see"]);

export function decide(given, mail) {
  const { result: walked, asked, unanswered } = walk(given?.road, given?.answers);
  let result = walked;
  if (result === "done.blocked" && mail.senderCheck === "pass") result = "see.warning";
  if (result === "done.tidy_30_days" && holdsRecord(mail)) result = "done.keep";
  if (result === "done.keep" && COUPON_RE.test(`${mail.subject}\n${mail.body}`))
    result = "see.coupon";
  const ring =
    result === "done.ring_once" ||
    (given?.ring === true && RINGS.has(stateOf(result)) && result !== "see.warning");
  return { result, asked, unanswered, ring };
}

export const stateOf = (result) => result?.split(".")[0] ?? null;

const DAY = 86_400_000;
const isWeekend = (d) => d.getUTCDay() === 0 || d.getUTCDay() === 6;

/**
 * When a matter comes back to the owner. A sent mail without an answer: urgent, one
 * day, weekends included; a deadline, one day before it; neither, three working days.
 * "I will check it and write to you again", sent by the AI: the next working day.
 * Days are UTC here; a product uses the owner's time zone.
 */
export function comesBackAt({ sentAt, deadline = null, urgent = false, promised = false }) {
  const sent = new Date(sentAt);
  if (urgent) return new Date(sent.getTime() + DAY);
  if (deadline) return new Date(Math.max(sent.getTime(), new Date(deadline).getTime() - DAY));
  let at = sent;
  for (let left = promised ? 1 : 3; left > 0; ) {
    at = new Date(at.getTime() + DAY);
    if (!isWeekend(at)) left -= 1;
  }
  return at;
}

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
      ["consistent", "Does it fit the earlier mail and the calendar?", "no", "see.warning"],
      ["asks", "Does it ask the owner for something?", "no", "see.news"],
      ["mine", "Is it the owner's to decide or do, by their role?", "no", "waiting.hand_over"],
      ["delegated", "Has the owner handed exactly this kind of thing to their AI?", "yes", "done.ai_handled"],
    ],
    end: "mine.decide",
  },
  ai: {
    questions: [
      ["identified", "Is it verified whose AI this is?", "no", "done.blocked"],
      ["useful", "Does it bring the owner something new or move a matter forward?", "no", "done.no_reply"],
      ["consistent", "Does it fit the earlier mail and the calendar?", "no", "mine.show_difference"],
      ["stakes", "Does answering touch money, a contract or a new commitment?", "yes", "mine.draft"],
      [
        "simple",
        "Can it be answered fully by one of these: telling free times, confirming an appointment already in the calendar, thanking for a file and saying the owner will check it and write again, or saying that an announced file is missing?",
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
      ["todo", "Must the owner do something, or lose something?", "yes", "mine.decide"],
      ["use_now", "Is it something the owner is using at this moment, such as a sign-in code?", "yes", "done.ring_once"],
      ["unusual", "Is it out of line with the owner's own history?", "yes", "see.unusual"],
      ["reads", "Is it a newsletter or news this owner opens?", "yes", "see.news"],
      ["ad", "Is it advertising or unread bulk mail, with no receipt, contract or conversation in it?", "yes", "done.tidy_30_days"],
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

export const stateOf = (result) => result?.split(".")[0] ?? null;

const DAY = 86_400_000;
const isWeekend = (d) => d.getUTCDay() === 0 || d.getUTCDay() === 6;

/**
 * When a sent mail without an answer comes back to the owner. Urgent: one day,
 * weekends included. A deadline: one day before it. Neither: three working days.
 * Days are UTC here; a product uses the owner's time zone.
 */
export function comesBackAt({ sentAt, deadline = null, urgent = false }) {
  const sent = new Date(sentAt);
  if (urgent) return new Date(sent.getTime() + DAY);
  if (deadline) return new Date(Math.max(sent.getTime(), new Date(deadline).getTime() - DAY));
  let at = sent;
  for (let left = 3; left > 0; ) {
    at = new Date(at.getTime() + DAY);
    if (!isWeekend(at)) left -= 1;
  }
  return at;
}

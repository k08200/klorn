/**
 * JUDGE_SCHEDULING_V2 off must be main, byte for byte in outcome. The expected
 * lanes below were produced by running keywordFallbackJudgement over this
 * fixture on a checkout of main (a6e1d65) and are compared here with the flag
 * off; with the flag on only the three calendar / booking mails move.
 * Synthetic mail only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isJudgePhishingFloorEnabled, keywordFallbackJudgement } from "../judge/poc-judge.js";
import * as signals from "../judge/scheduling-signals.js";

const FIXTURE = [
  {
    id: "p01",
    from: "Calendar <calendar-notification@cal.example>",
    subject: "Invitation: Board sync @ Tue Oct 27, 2026 3pm",
    snippet: "Dana invited you.",
    labels: [],
  },
  {
    id: "p02",
    from: "Dana Whitfield <dana@northwind.example>",
    subject: "Reminder: can we reschedule the meeting to Friday 3pm?",
    snippet: "Let me know.",
    labels: [],
  },
  {
    id: "p03",
    from: "Calendar <calendar-notification@cal.example>",
    subject: "초대: 시리즈A 후속 미팅 @ 2026년 12월 3일 (목) 오후 4:00",
    snippet: "일시: 12월 3일 오후 4:00\n참석자: 한지우",
    labels: [],
  },
  {
    id: "p04",
    from: "Calendar <calendar-notification@cal.example>",
    subject: "会议取消通知：釉料打样沟通会",
    snippet: "会议主题：釉料打样沟通会\n原定时间：2026/12/11 10:30",
    labels: [],
  },
  {
    id: "p05",
    from: "스튜디오온 <booking@studioon.example>",
    subject: "[스튜디오온] 12월 12일 대관 예약 취소 안내",
    snippet: "시설 점검으로 12월 12일 오후 2시 대관 예약이 취소되었습니다.",
    labels: [],
  },
  {
    id: "p06",
    from: "Air <no-reply@air.example>",
    subject: "Cancelled: flight KE123 on Dec 28",
    snippet: "Your flight was cancelled. Rebook today.",
    labels: [],
  },
  {
    id: "p07",
    from: "Northwind Store <deals@northwind.example>",
    subject: "Invitation to our Black Friday VIP sale",
    snippet: "Doors open Friday at 9am.",
    labels: ["CATEGORY_PROMOTIONS"],
    hasListUnsubscribe: true,
  },
  {
    id: "p08",
    from: "Dana Whitfield <dana@northwind.example>",
    subject: "Urgent: contract signature needed today",
    snippet: "Please sign by 5pm today or we lose the slot.",
    labels: [],
  },
  {
    id: "p09",
    from: "Stripe <receipts@stripe.example>",
    subject: "Your receipt #2291",
    snippet: "You paid $14.00.",
    labels: [],
  },
  {
    id: "p10",
    from: "Shop <no-reply@shop.example>",
    subject: "Cancelled: your order #48213",
    snippet: "Your order was cancelled on 12/03 at 10:15.",
    labels: [],
  },
  {
    id: "p11",
    from: "Dana Whitfield <dana@northwind.example>",
    subject: "Call tomorrow afternoon?",
    snippet: "Could we do a quick call tomorrow at 4:30pm?",
    labels: [],
  },
  {
    id: "p12",
    from: "Dana Whitfield <dana@northwind.example>",
    subject: "Quick sync",
    snippet: "Join here: https://meet.google.com/abc-defg-hij",
    body: "Join here: https://meet.google.com/abc-defg-hij",
    labels: [],
  },
  {
    id: "p13",
    from: "Calendar <calendar-notification@cal.example>",
    subject: "Accepted: Roadmap sync @ Thu Nov 26, 2026 3pm",
    snippet: "Dana accepted.",
    labels: [],
  },
  {
    id: "p14",
    from: "News <newsletter@acme.example>",
    subject: "This week at Acme",
    snippet: "Our community call is Thursday at 3pm.",
    labels: [],
    hasListUnsubscribe: true,
  },
  {
    id: "p15",
    from: "김민서 <minseo@dalbit.example>",
    subject: "미팅 일정 조율 부탁드립니다",
    snippet: "다음 주 가능한 시간 알려주세요.",
    labels: [],
  },
  {
    id: "p16",
    from: "Spam <x@spam.example>",
    subject: "Meeting invitation: claim your prize",
    snippet: "Click now.",
    labels: ["SPAM"],
  },
];

/** keywordFallbackJudgement(mail).tier on main, in fixture order. */
const ON_MAIN: Record<string, string> = {
  p01: "MEETING",
  p02: "MEETING",
  p03: "QUEUE",
  p04: "INFO",
  p05: "QUEUE",
  p06: "QUEUE",
  p07: "QUEUE",
  p08: "QUEUE",
  p09: "QUEUE",
  p10: "INFO",
  p11: "QUEUE",
  p12: "MEETING",
  p13: "INFO",
  p14: "SILENT",
  p15: "MEETING",
  p16: "QUEUE",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const lanes = (userId?: string) =>
  Object.fromEntries(FIXTURE.map((m) => [m.id, keywordFallbackJudgement(m, userId).tier]));

describe("JUDGE_SCHEDULING_V2 off equals main", () => {
  it("gives main's lane for every mail of a mixed fixture and never reaches the new detector", () => {
    const spy = vi.spyOn(signals, "schedulingSignalsV2");
    expect(lanes()).toEqual(ON_MAIN);
    expect(lanes("u1")).toEqual(ON_MAIN);
    expect(spy).not.toHaveBeenCalled();
  });

  it("is still main for a user outside the cohort", () => {
    vi.stubEnv("JUDGE_SCHEDULING_V2", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1");
    expect(lanes("u2")).toEqual(ON_MAIN);
    expect(lanes()).toEqual(ON_MAIN);
  });

  it("with the flag on moves only the calendar and booking mails", () => {
    vi.stubEnv("JUDGE_SCHEDULING_V2", "true");
    expect(lanes()).toEqual({ ...ON_MAIN, p03: "MEETING", p04: "MEETING", p05: "MEETING" });
  });
});

describe("JUDGE_PHISHING_FLOOR reads the same values as before it became cohort-capable", () => {
  it.each(["true", "TRUE", "1", "yes", "on", "On"])("%s is on", (value) => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", value);
    expect(isJudgePhishingFloorEnabled()).toBe(true);
    expect(isJudgePhishingFloorEnabled("u1")).toBe(true);
  });

  it.each(["", "false", "0", "no", "off", "enabled", "y", "2"])("%j is off", (value) => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", value);
    expect(isJudgePhishingFloorEnabled()).toBe(false);
    expect(isJudgePhishingFloorEnabled("u1")).toBe(false);
  });
});

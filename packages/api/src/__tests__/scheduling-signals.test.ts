/**
 * JUDGE_SCHEDULING_V2 (default OFF, cohort-capable): the second scheduling
 * detector and where its two signals sit in the v2 tier rule. MEETING
 * notifies, so most of this file is what must NOT be read as scheduling.
 * Synthetic mail only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectSchedulingIntent } from "../judge/keyword-policy.js";
import {
  isJudgeSchedulingV2Enabled,
  schedulingSignalsV2,
  schedulingVerdict,
} from "../judge/scheduling-signals.js";
import { tierFromFeaturesV2 } from "../judge/tier-policy.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const PERSON = "Dana Whitfield <dana@northwind.example>";
const mail = (subject: string, body: string, extra: object = {}) => ({
  from: PERSON,
  subject,
  snippet: body.slice(0, 200),
  body,
  labels: [] as string[],
  ...extra,
});
const isScheduling = (m: ReturnType<typeof mail>) => schedulingVerdict(m).scheduling;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flag", () => {
  it("is off by default and listed in the flag report", () => {
    expect(isJudgeSchedulingV2Enabled()).toBe(false);
    expect(isJudgeSchedulingV2Enabled("u1")).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_SCHEDULING_V2).toBe(false);
    vi.stubEnv("JUDGE_SCHEDULING_V2", "true");
    expect(isJudgeSchedulingV2Enabled()).toBe(true);
    expect(isJudgeSchedulingV2Enabled("anyone")).toBe(true);
  });

  it("opens to the rollout cohort only under 'cohort'", () => {
    vi.stubEnv("JUDGE_SCHEDULING_V2", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1, u2");
    expect(isJudgeSchedulingV2Enabled("u1")).toBe(true);
    expect(isJudgeSchedulingV2Enabled("u3")).toBe(false);
    // A call that knows no user (offline eval, playground) is in no cohort.
    expect(isJudgeSchedulingV2Enabled()).toBe(false);
    expect(collectFeatureFlags({ JUDGE_SCHEDULING_V2: "cohort" }).dynamic.JUDGE_SCHEDULING_V2).toBe(
      true,
    );
  });
});

describe("the review's false-MEETING inputs stay out", () => {
  // Each of these was MEETING with the first version of this detector and is
  // not scheduling for the first detector (QUEUE or SILENT on main).
  const cases: Array<[string, ReturnType<typeof mail>]> = [
    [
      "a sale called an invitation, bulk",
      mail("Invitation to our Black Friday VIP sale", "Doors open Friday at 9am. Shop early.", {
        from: "Northwind Store <deals@northwind.example>",
        hasListUnsubscribe: true,
      }),
    ],
    [
      "a workspace invitation from a system account",
      mail(
        "Invitation to join the Acme workspace",
        "Dana invited you to join Acme. Accept by Friday.",
        {
          from: "Acme <notify@acme.example>",
        },
      ),
    ],
    [
      "a cancelled order",
      mail(
        "Cancelled: your order #48213",
        "Your order was cancelled on 12/03 at 10:15. Refund in 3 days.",
        {
          from: "Shop <no-reply@shop.example>",
        },
      ),
    ],
    [
      "a Korean sale invitation",
      mail("초대: 연말 특가 세일에 초대합니다", "12월 3일 오전 10시부터 전 품목 할인.", {
        from: "달빛마켓 <event@dalbitmarket.example>",
      }),
    ],
    [
      "tickets on sale",
      mail("New event: Summer festival tickets on sale", "Saturday 5 July, gates at 2pm.", {
        from: "Festival <hello@festival.example>",
      }),
    ],
    [
      "a request with the meeting as its deadline",
      mail("Deck", "Can you send the deck before Thursday's meeting?"),
    ],
    [
      "a payment request that mentions a call",
      mail(
        "Invoice 311",
        "Could you make the payment by Friday? Happy to jump on a call if anything is unclear.",
      ),
    ],
    [
      "a Korean quote request for meeting materials",
      mail("견적 요청", "회의 자료에 넣을 견적서를 내일까지 보내주실 수 있을까요?"),
    ],
    [
      "a cancelled order with a customer-service call",
      mail("订单取消通知", "您的订单已取消，今天会有客服电话联系您。", {
        from: "商城 <service@shop.example>",
      }),
    ],
    [
      "the same from a person's address",
      mail("订单取消通知", "您的订单已取消，今天会有客服电话联系您。"),
    ],
    [
      "a bank sign-in notice",
      mail(
        "New sign-in to your account",
        "We noticed a new sign-in today at 14:30. If this was not you, call us.",
        {
          from: "Hana Bank <alerts@hanabank.example>",
        },
      ),
    ],
    [
      "a newsletter without an unsubscribe header",
      mail(
        "This week at Acme",
        "Three new templates shipped. Our community call is on Thursday at 3pm. Can you make it?",
        { from: "Acme Community <community@acme.example>" },
      ),
    ],
    [
      "the same newsletter from a person-shaped address",
      mail(
        "This week at Acme",
        "Three new templates shipped. Our community call is on Thursday at 3pm. Can you make it?",
      ),
    ],
  ];
  it.each(cases)("%s", (_name, m) => {
    expect(detectSchedulingIntent(m)).toBe(false);
    expect(schedulingVerdict(m).scheduling).toBe(false);
    expect(schedulingSignalsV2(m)).toEqual({ scheduling: false, schedulingWide: false });
  });

  it("keeps a v1 positive that starts with Reminder:", () => {
    const m = mail("Reminder: can we reschedule the meeting to Friday 3pm?", "Let me know.");
    expect(detectSchedulingIntent(m)).toBe(true);
    expect(schedulingVerdict(m)).toEqual({ scheduling: true, why: "first-detector" });
  });

  it("a promotional score still wins over anything this detector adds", () => {
    // The certain branch decides before the scores, so nothing bulk may reach it.
    const sale = cases[0][1];
    const d = tierFromFeaturesV2(
      { confidence: 0.9, senderTrust: 0.1, reversibility: 1, urgency: 0.05 },
      { ...schedulingSignalsV2(sale), transactional: false },
    );
    expect(d.tier).toBe("SILENT");
  });
});

describe("more mail that is not scheduling", () => {
  const person = (subject: string, body: string) => mail(subject, body);
  const from = (address: string, subject: string, body: string, extra: object = {}) =>
    mail(subject, body, { from: address, ...extra });
  const negatives: Array<[string, ReturnType<typeof mail>]> = [
    ["a deadline by a clock time", person("Proofs", "Can you send the proofs by 3pm tomorrow?")],
    ["a delivery window", person("Delivery", "Does Friday 2pm work for the delivery?")],
    ["a moved deadline", person("Timeline", "I've moved the deadline to 5pm Friday.")],
    ["a launch date question", person("Launch", "Shall we say Thursday for the launch?")],
    ["meeting notes", person("Notes", "Here are the meeting notes from Tuesday. Any comments?")],
    ["a deck for a meeting", person("Board", "Could you review the meeting deck by Wednesday?")],
    ["an invoice due date", person("Invoice", "The invoice is due on the 5th. Could you confirm?")],
    ["a status question", person("Status", "Are you still waiting on the samples from Monday?")],
    ["a past meeting", person("Thanks", "Thanks for the call on Tuesday, very useful.")],
    ["a phone number request", person("Contact", "Can you call the supplier today and ask?")],
    [
      "a cancelled subscription",
      person("Plan", "I need to cancel the subscription before Friday."),
    ],
    ["a refund question", person("Refund", "Will the refund arrive by Monday?")],
    ["opening hours", person("Hours", "We are open today until 6pm and closed tomorrow.")],
    ["a Korean delivery deadline", person("납품", "금요일까지 납품 가능하실까요?")],
    ["a Korean payment date", person("결제", "결제는 12월 3일까지 부탁드립니다. 괜찮으세요?")],
    ["Korean meeting minutes", person("회의록", "어제 회의록 공유드립니다. 확인 부탁드립니다.")],
    ["a Korean shipping notice", person("배송", "내일 오후 2시에 배송 예정입니다.")],
    [
      "a Korean cancelled order",
      person("주문 취소", "주문이 취소되었습니다. 환불은 3일 걸립니다."),
    ],
    ["a Chinese deadline", person("稿件", "周五之前能把稿子发给我吗？")],
    ["a Chinese delivery time", person("发货", "明天下午三点发货可以吗？")],
    ["Chinese meeting minutes", person("纪要", "附上周二的会议纪要，请查收。")],
    ["a Chinese refund", person("退款", "退款今天会到账，请留意。")],
    [
      "a webinar from a marketing address",
      from(
        "Acme <marketing@acme.example>",
        "Live demo Thursday 3pm",
        "Can you join us Thursday at 3pm?",
      ),
    ],
    [
      "a bulk event invitation",
      from(
        "Summit <events@summit.example>",
        "Invitation: Growth Summit, 12 Mar 9:00",
        "Register now.",
        {
          hasListUnsubscribe: true,
        },
      ),
    ],
    [
      "a promotions-tab invitation",
      from("Brand <hi@brand.example>", "Invitation: members evening, Sat 10:00", "Members only.", {
        labels: ["CATEGORY_PROMOTIONS"],
      }),
    ],
    [
      "a social invitation",
      from(
        "Linkly <invitations@linkly.example>",
        "Invitation: connect with Sam",
        "Sam wants to connect.",
        {
          labels: ["CATEGORY_SOCIAL"],
        },
      ),
    ],
    [
      "a new-event listing",
      from(
        "Tickets <no-reply@tickets.example>",
        "New event: Jazz night 12 Dec 20:00",
        "Tickets from $20.",
      ),
    ],
    [
      "a cancelled flight ticket",
      from(
        "Air <no-reply@air.example>",
        "Cancelled: ticket KE 123 on 12/03",
        "Your ticket was cancelled.",
      ),
    ],
    [
      "an automated survey",
      from(
        "Survey <no-reply@survey.example>",
        "How was your call?",
        "Are you free for a 2 minute survey today?",
      ),
    ],
    [
      "a speaking request",
      person("Speaking at DevWorld", "Would you give a talk at our conference on 14 March at 2pm?"),
    ],
    [
      "a webinar announcement from a person",
      person("Webinar", "Our webinar is on Thursday at 3pm. Can you make it?"),
    ],
    [
      "the user's own reschedule, confirmed",
      from(
        "Clinic <booking@clinic.example>",
        "Your appointment has been changed",
        "As you requested, your appointment has been moved to 12 Dec 11:00.",
      ),
    ],
    [
      "a Chinese own-request reschedule",
      from(
        "中医馆 <booking@clinic.example>",
        "您的预约时间已变更",
        "您于 12 月 9 日提交的改约申请已办理成功。新时间：12 月 19 日 11:00",
      ),
    ],
    [
      "an acceptance",
      from(
        "Calendar <calendar-notification@cal.example>",
        "Accepted: Roadmap sync @ Thu Nov 26, 2026 3pm",
        "Dana accepted.",
      ),
    ],
    [
      "a reminder the first detector does not know",
      from(
        "Calendar <calendar-notification@cal.example>",
        "Reminder: Board sync starts in 1 day",
        "Starts tomorrow 10:00.",
      ),
    ],
  ];
  it.each(negatives)("%s", (_name, m) => {
    expect(isScheduling(m)).toBe(false);
  });

  it("has at least 30 of them", () => {
    expect(negatives.length).toBeGreaterThanOrEqual(30);
  });
});

describe("calendar systems", () => {
  it.each([
    ["초대: 시리즈A 후속 미팅 - 2026년 12월 3일 (목) 오후 4:00", "세부 정보"],
    ["[일정 초대] 기업 선물세트 샘플 미팅 (11월 26일 목 오후 2:00)", "세부 정보"],
    ["会议邀请：产品评审 11月20日 14:00", "详情见下"],
    ["Canceled event: Partner sync @ Tue 24 Nov 2026 14:00", "This event has been canceled."],
    [
      "Canceled: Portfolio review with Hannah Lee",
      "The event below has been canceled.\nEvent Date/Time: 3:00pm - Friday, 4 December 2026",
    ],
    ["会议取消通知：釉料打样沟通会", "已取消以下会议：\n原定时间：2026/12/11 10:30-11:00"],
    [
      "周蔓邀请您参加腾讯会议：包装改版方案评审",
      "会议主题：包装改版方案评审\n会议时间：2026/12/03 15:00-16:00",
    ],
  ])("reads %s as a calendar change", (subject, body) => {
    expect(
      schedulingVerdict(
        mail(subject, body, { from: "Calendar <calendar-notification@cal.example>" }),
      ),
    ).toEqual({ scheduling: true, why: "calendar-subject" });
  });

  it("needs a calendar shape: a date or clock time in the subject or a time line in the body", () => {
    const system = { from: "Calendar <calendar-notification@cal.example>" };
    expect(isScheduling(mail("Canceled: Portfolio review", "See you around.", system))).toBe(false);
    expect(
      isScheduling(mail("초대: 신제품 소개", "자세한 내용은 아래를 확인하세요.", system)),
    ).toBe(false);
    expect(isScheduling(mail("New event: Open studio", "Come by any time.", system))).toBe(false);
  });
});

describe("bookings changed by the other side", () => {
  it("reads a venue's cancellation that names the date", () => {
    const m = mail(
      "[스튜디오온] 12월 12일 대관 예약 취소 안내",
      "시설 점검으로 12월 12일 오후 2시 대관 예약이 취소되었습니다. 다른 날짜로 다시 예약해 주세요.",
      { from: "스튜디오온 <booking@studioon.example>" },
    );
    expect(schedulingVerdict(m)).toEqual({ scheduling: true, why: "booking-change" });
  });

  it("stays out of bulk mail, orders and mail without a date", () => {
    const body = "Your appointment has been cancelled by the clinic on 12 Dec 11:00.";
    expect(isScheduling(mail("Appointment update", body, { hasListUnsubscribe: true }))).toBe(
      false,
    );
    expect(
      isScheduling(mail("Order #48213 update", body, { from: "Shop <no-reply@shop.example>" })),
    ).toBe(false);
    expect(isScheduling(mail("Appointment update", "Your booking has been cancelled."))).toBe(
      false,
    );
  });
});

describe("a person's free-text proposal is left to the first detector", () => {
  // A rule-based proposal path was measured on a held-out slice at 4 right in
  // 8 and removed. These stay whatever the first detector says they are.
  it.each([
    ["Call tomorrow afternoon?", "Could we do a quick call tomorrow at 4:30pm?"],
    ["dinner at mine", "Saturday the 5th, 6pm, my place. Can you make it?"],
    ["토요일 저녁", "이번 주 토요일 저녁 7시에 망원동 그 이자카야 어때?"],
    ["包装稿", "12月1日下午两点，方便来我们办公室吗？"],
    ["Intro", "Which day works best for you?"],
  ])("%s", (subject, body) => {
    const m = mail(subject, body);
    expect(schedulingVerdict(m).scheduling).toBe(detectSchedulingIntent(m));
  });

  it("adds nothing beyond the first detector for mail without a calendar or booking shape", () => {
    for (const [subject, body] of [
      ["Thursday", "I need to cancel Thursday's review call."],
      ["周会", "今天下午四点的项目周会取消了。"],
      ["Re: 예약 페이지", "목요일 2시 괜찮으세요?"],
    ]) {
      const m = mail(subject, body);
      const v = schedulingVerdict(m);
      expect(v.scheduling ? v.why : "first-detector").toBe("first-detector");
    }
  });
});

describe("schedulingSignalsV2 and the tier rule", () => {
  const calm = { confidence: 0.9, senderTrust: 0.7, reversibility: 0.5, urgency: 0.3 };
  const moved = mail(
    "[스튜디오온] 12월 12일 대관 예약 취소 안내",
    "시설 점검으로 12월 12일 오후 2시 대관 예약이 취소되었습니다.",
    { from: "스튜디오온 <booking@studioon.example>" },
  );

  it("splits a verdict into a certain and a wide signal", () => {
    expect(schedulingSignalsV2(moved)).toEqual({ scheduling: false, schedulingWide: true });
    expect(
      schedulingSignalsV2(mail("Invitation: Board sync @ Tue Oct 27 3pm", "Join us.")),
    ).toEqual({ scheduling: true, schedulingWide: false });
  });

  it("the wide signal makes a calm, confident mail MEETING", () => {
    const d = tierFromFeaturesV2(calm, { ...schedulingSignalsV2(moved), transactional: false });
    expect(d.tier).toBe("MEETING");
  });

  it("the wide signal never beats an urgent, a promotional or an unsure score", () => {
    const signals = { ...schedulingSignalsV2(moved), transactional: false };
    expect(tierFromFeaturesV2({ ...calm, urgency: 0.95 }, signals).tier).toBe("PUSH");
    expect(
      tierFromFeaturesV2(
        { confidence: 0.9, senderTrust: 0.1, reversibility: 1, urgency: 0.05 },
        signals,
      ).tier,
    ).toBe("SILENT");
    expect(tierFromFeaturesV2({ ...calm, confidence: 0.3 }, signals).tier).toBe("QUEUE");
  });
});

describe("second review: transactional mail with a date is not a meeting", () => {
  const sys = (address: string, subject: string, body: string, extra: object = {}) =>
    mail(subject, body, { from: address, ...extra });
  // The reviewer's probes.
  const probes: Array<[string, ReturnType<typeof mail>]> = [
    [
      "a cancelled flight",
      sys(
        "Air <no-reply@air.example>",
        "Cancelled: flight KE123 on Dec 28",
        "Your flight KE123 on Dec 28 at 09:40 was cancelled. Rebook in the app.",
      ),
    ],
    [
      "a concert listing",
      sys(
        "Venue <hello@venue.example>",
        "New event: Winter Jazz Night, Dec 28",
        "Doors 19:00. Limited seats.",
      ),
    ],
    [
      "a Korean store opening",
      sys(
        "달빛마켓 <event@dalbitmarket.example>",
        "초대: 12월 31일 연말 감사제 오픈",
        "12월 31일 오전 10시 오픈합니다.",
      ),
    ],
    [
      "an invoice that mentions an appointment",
      sys(
        "Clinic <billing@clinic.example>",
        "Your visit summary",
        "Invoice #20331 for your appointment on Dec 12 has been changed. The new total is $80.",
      ),
    ],
    [
      "a Korean package price change",
      sys(
        "여행사 <no-reply@tour.example>",
        "예약하신 상품 안내",
        "예약하신 상품의 가격이 변경되었습니다. 12월 30일 출발 상품이며 차액은 자동 환불됩니다.",
      ),
    ],
  ];
  // Twenty more, written before the fix.
  const more: Array<[string, ReturnType<typeof mail>]> = [
    [
      "a rebooked flight",
      sys(
        "Air <no-reply@air.example>",
        "Rescheduled: flight OZ102, Jan 3 14:20",
        "New departure 14:20.",
      ),
    ],
    [
      "a train ticket",
      sys(
        "Rail <no-reply@rail.example>",
        "Cancelled: KTX 105 on 12/29 08:00",
        "Your seat was released.",
      ),
    ],
    [
      "a hotel booking changed by the hotel's price",
      sys(
        "Stay <reservations@stay.example>",
        "Your reservation",
        "The rate for your reservation on Dec 20 has been changed to $140 per night.",
      ),
    ],
    [
      "a hotel booking confirmed",
      sys(
        "Stay <reservations@stay.example>",
        "Reservation confirmed",
        "Your reservation for Dec 20 15:00 check-in is confirmed.",
      ),
    ],
    [
      "a courier pickup window",
      sys(
        "Courier <no-reply@courier.example>",
        "New time proposed: pickup Dec 27 10:00",
        "Reply to choose another window.",
      ),
    ],
    [
      "a delivery rescheduled",
      sys(
        "Courier <no-reply@courier.example>",
        "Your delivery",
        "Your delivery booking has been rescheduled to Dec 27 between 10:00 and 12:00.",
      ),
    ],
    [
      "an invoice due date change",
      sys(
        "Vendor <billing@vendor.example>",
        "Invoice update",
        "The due date of invoice 4411 has been changed to Dec 30.",
      ),
    ],
    [
      "a subscription price change",
      sys(
        "App <no-reply@app.example>",
        "Plan update",
        "The price of your plan has been changed, effective Jan 1.",
      ),
    ],
    [
      "scheduled maintenance",
      sys(
        "Cloud <status@cloud.example>",
        "New event: scheduled maintenance Dec 29 02:00",
        "Expect 10 minutes of downtime.",
      ),
    ],
    [
      "a maintenance window moved",
      sys(
        "Cloud <status@cloud.example>",
        "Rescheduled: database maintenance, Dec 30 03:00",
        "The window moved by one day.",
      ),
    ],
    [
      "a promo with an appointment word",
      sys(
        "Salon <promo@salon.example>",
        "Year-end offer",
        "Book an appointment before Dec 31. Our holiday prices have been changed.",
      ),
    ],
    [
      "a festival invitation",
      sys(
        "Fest <hello@fest.example>",
        "Invitation: Winter Lights Festival, Dec 24 18:00",
        "Tickets at the gate.",
      ),
    ],
    [
      "a Korean flight change",
      sys(
        "항공 <no-reply@air.example>",
        "일정 변경: KE907 12월 28일 13:05 출발",
        "출발 시각이 변경되었습니다.",
      ),
    ],
    [
      "a Korean courier visit",
      sys(
        "택배 <no-reply@courier.example>",
        "일정 변경: 택배 방문 12월 27일 오후 2시",
        "기사님 방문 시간이 변경되었습니다.",
      ),
    ],
    [
      "a Korean server maintenance",
      sys(
        "호스팅 <notice@hosting.example>",
        "일정 변경: 서버 점검 12월 29일 오전 2시",
        "점검 시간이 변경되었습니다.",
      ),
    ],
    [
      "a Korean invoice",
      sys(
        "세무 <billing@tax.example>",
        "세금계산서 안내",
        "12월 20일 예약 건의 세금계산서 금액이 변경되었습니다.",
      ),
    ],
    [
      "a Korean promo opening",
      sys(
        "스토어 <event@store.example>",
        "초대: 12월 26일 오후 8시 라이브 특가",
        "지금 알림 신청하세요.",
      ),
    ],
    [
      "a Korean reservation price notice",
      sys(
        "숙소 <no-reply@stay.example>",
        "예약 안내",
        "예약하신 객실 요금이 변경되었습니다. 1월 2일 체크인.",
      ),
    ],
    [
      "a Korean concert ticket cancellation",
      sys(
        "티켓 <no-reply@ticket.example>",
        "취소된 일정: 12월 30일 콘서트 예매",
        "예매가 취소되어 환불됩니다.",
      ),
    ],
    [
      "a Chinese flight cancellation",
      sys("航空 <no-reply@air.example>", "日程取消：CA123 航班 12月28日 09:40", "您的航班已取消。"),
    ],
  ];
  it.each([...probes, ...more])("%s", (_name, m) => {
    expect(schedulingVerdict(m).scheduling).toBe(detectSchedulingIntent(m));
    const v = schedulingVerdict(m);
    expect(v.scheduling ? v.why : "first-detector").toBe("first-detector");
  });

  it("has the five probes and twenty more", () => {
    expect(probes).toHaveLength(5);
    expect(more).toHaveLength(20);
  });
});

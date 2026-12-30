/**
 * JUDGE_SCHEDULING_V2 (default OFF): the second scheduling detector and where
 * its two signals sit in the v2 tier rule. Synthetic mail only.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isJudgeSchedulingV2Enabled,
  schedulingSignalsV2,
  schedulingVerdict,
} from "../judge/scheduling-signals.js";
import { tierFromFeaturesV2 } from "../judge/tier-policy.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const mail = (subject: string, body: string, extra: object = {}) => ({
  from: "Dana Whitfield <dana@northwind.example>",
  subject,
  snippet: body.slice(0, 200),
  body,
  labels: [] as string[],
  ...extra,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flag", () => {
  it("is off by default and listed in the flag report", () => {
    expect(isJudgeSchedulingV2Enabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_SCHEDULING_V2).toBe(false);
    vi.stubEnv("JUDGE_SCHEDULING_V2", "true");
    expect(isJudgeSchedulingV2Enabled()).toBe(true);
  });
});

describe("schedulingVerdict — calendar systems", () => {
  it.each([
    "초대: 시리즈A 후속 미팅 - 2026년 12월 3일 (목) 오후 4:00",
    "[일정 초대] 기업 선물세트 샘플 미팅 (11월 26일 목 오후 2:00)",
    "[회의 초대] 루미북 도입 2차 데모 / 12.17(목) 14:00",
    "会议邀请：产品评审 11月20日 14:00",
    "周蔓邀请您参加腾讯会议：包装改版方案评审",
    "Canceled event: Partner sync @ Tue 24 Nov 2026 14:00",
    "Canceled: Portfolio review with Hannah Lee",
    "New Time Proposed: Brand guidelines handover",
    "취소된 일정: 기프트세트 포장 사양 협의",
    "【邀请更新】品牌分享会筹备会改期",
    "会议取消通知：釉料打样沟通会",
  ])("reads %s as a calendar change", (subject) => {
    expect(schedulingVerdict(mail(subject, "details below"))).toEqual({
      scheduling: true,
      why: "calendar-subject",
    });
  });

  it.each([
    "Accepted: Roadmap sync @ Thu Nov 26, 2026 3pm",
    "수락: 살롱체인 도입 상담 - 2026년 12월 9일 (수) 오후 3시",
    "Reminder: Board sync starts in 1 day",
    "Notification: Investor update call @ Tue Dec 1, 2026 10am",
    "[일정 알림] 킥오프 미팅이 내일 진행됩니다",
    "已接受：产品评审",
  ])("treats %s as bookkeeping, even where the first detector fired", (subject) => {
    expect(
      schedulingVerdict(mail(subject, "Jamie has accepted this invitation. meet.google.com/abc")),
    ).toEqual({ scheduling: false, why: "bookkeeping" });
  });
});

describe("schedulingVerdict — people proposing a time", () => {
  it.each([
    [
      "QBR",
      "I've got two rooms on hold for our quarterly call: Thursday 26 Nov at 10:00 or Friday at 14:00?",
    ],
    ["Re: 예약 페이지", "화면 직접 보면서 얘기하는 게 빠를 것 같아요. 목요일 2시 미팅 괜찮으세요?"],
    ["回复：包装稿第二版", "想当面过一下。下周二（11月24日）下午三点你方便吗？我带打样过去。"],
    ["Stand-up moved to Monday", "The stand-up is moved to Monday 10:00 so staging is ready."],
    [
      "12/2 건",
      "12월 2일(수) 오전에 뵙기로 한 미팅은 제가 출장이 잡혀 다음 주로 옮길 수 있을까요?",
    ],
    [
      "釉料沟通会改期通知",
      "原定12月9日（周三）的线上沟通会需要改期，新的时间定在12月11日下午3点。",
    ],
  ])("reads %s as a proposal", (subject, body) => {
    expect(schedulingVerdict(mail(subject, body)).scheduling).toBe(true);
  });

  it("reads an availability request for a meeting", () => {
    expect(
      schedulingVerdict(
        mail("Kickoff", "Send me a few times that work for the kickoff call and I'll book it."),
      ),
    ).toEqual({ scheduling: true, why: "availability" });
    expect(
      schedulingVerdict(mail("미팅", "미팅 관련해서 편하신 시간 두어 개 알려주시면 맞추겠습니다."))
        .scheduling,
    ).toBe(true);
    expect(schedulingVerdict(mail("启动会", "项目启动会想约一下，您看哪天方便")).scheduling).toBe(
      true,
    );
  });

  it("does not read the date of a public event as a proposed meeting time", () => {
    expect(
      schedulingVerdict(
        mail(
          "Speaking request",
          "Would you speak at the summit on 24 February at 2pm? We cover travel.",
        ),
      ).scheduling,
    ).toBe(false);
    expect(
      schedulingVerdict(
        mail(
          "특강 연사 초청",
          "12월 10일 오후 2시 창업 특강 연사로 모시고 싶습니다. 가능하실까요?",
        ),
      ).scheduling,
    ).toBe(false);
  });

  it("reads a booking the other side cancelled, not one the user cancelled", () => {
    const byVenue = mail(
      "Update on your appointment",
      "We are sorry: Dr Lim will be away and your appointment on Tue 8 Dec has been cancelled.",
    );
    const byUser = mail(
      "Your booking",
      "As requested, your appointment on Tue 8 Dec has been cancelled.",
    );
    expect(schedulingVerdict(byVenue)).toEqual({ scheduling: true, why: "booking-change" });
    expect(schedulingVerdict(byUser)).toEqual({ scheduling: false, why: "bookkeeping" });
  });
});

describe("schedulingVerdict — what is not scheduling", () => {
  it.each([
    [
      "Notes from the product review",
      "Summary of decisions and owners. Next steps are in the doc.",
    ],
    ["Signed SOW needed by Friday", "Please send the countersigned SOW by Friday so we can start."],
    ["배송 완료 안내", "주문하신 상품이 오늘 오후 2시에 배송 완료되었습니다."],
    ["We should catch up", "It's been a while. We should catch up sometime."],
    ["发票信息需要补充一下", "麻烦补充一下开票抬头和税号，谢谢。"],
  ])("leaves %s alone", (subject, body) => {
    expect(schedulingVerdict(mail(subject, body))).toEqual({ scheduling: false, why: "none" });
  });

  it("never reads a proposal out of bulk mail", () => {
    const body = "Join our live demo on Thursday at 3pm — can you make it?";
    expect(schedulingVerdict(mail("Live demo", body, { hasListUnsubscribe: true }))).toEqual({
      scheduling: false,
      why: "bulk",
    });
    expect(
      schedulingVerdict(mail("Live demo", body, { labels: ["CATEGORY_PROMOTIONS"] })).scheduling,
    ).toBe(false);
  });

  it("ignores wording deep in quoted history", () => {
    const body = `${"Thanks, noted. ".repeat(120)}\n> can we meet Thursday at 3pm?`;
    expect(schedulingVerdict(mail("Re: notes", body)).scheduling).toBe(false);
  });
});

describe("where the two signals sit in the tier rule", () => {
  const urgent = { confidence: 0.9, senderTrust: 0.8, reversibility: 0.3, urgency: 0.9 };
  const calm = { ...urgent, urgency: 0.3 };
  const promo = { confidence: 0.9, senderTrust: 0.1, reversibility: 0.95, urgency: 0.1 };

  it("splits a verdict into a certain and a wide signal", () => {
    expect(schedulingSignalsV2(mail("초대: 주간 회의", "일시: 목요일 10:00"))).toEqual({
      scheduling: true,
      schedulingWide: false,
    });
    expect(
      schedulingSignalsV2(mail("Re: plan", "Thursday 2pm for the review call — does that work?")),
    ).toEqual({
      scheduling: false,
      schedulingWide: true,
    });
    expect(schedulingSignalsV2(mail("Accepted: sync", "accepted"))).toEqual({
      scheduling: false,
      schedulingWide: false,
    });
  });

  it("lets a wide signal make MEETING out of a calm mail", () => {
    const d = tierFromFeaturesV2(calm, {
      scheduling: false,
      transactional: true,
      schedulingWide: true,
    });
    expect(d.tier).toBe("MEETING");
    expect(d.rule).toBe("scheduling");
  });

  it("keeps an urgent score PUSH and a promotional score SILENT over a wide signal", () => {
    const wide = { scheduling: false, transactional: false, schedulingWide: true };
    expect(tierFromFeaturesV2(urgent, wide).tier).toBe("PUSH");
    expect(tierFromFeaturesV2(promo, wide).tier).toBe("SILENT");
  });

  it("does not act on a wide signal below the confidence floor", () => {
    const wide = { scheduling: false, transactional: false, schedulingWide: true };
    expect(tierFromFeaturesV2({ ...calm, confidence: 0.3 }, wide).tier).toBe("QUEUE");
  });

  it("changes nothing when the wide signal is absent", () => {
    const signals = { scheduling: false, transactional: true };
    expect(tierFromFeaturesV2(calm, signals).tier).toBe("INFO");
  });
});

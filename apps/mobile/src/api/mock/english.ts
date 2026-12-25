/**
 * The mock's content in English, for the English store screenshots
 * (store-pack/capture/). The Korean fixtures stay the single source of ids,
 * times and shape: this table only swaps the text of an answer on its way out,
 * so the two languages cannot drift apart in structure.
 *
 * Off unless the page is opened with `?content=en` (contentLanguage in
 * transport.ts). It covers what those screenshots show — Home, Mail, the
 * reader, Calendar, Approvals; anything else stays Korean, and the capture
 * specs fail when Korean text reaches an English shot.
 *
 * People keep their names, romanised, so names and addresses still match.
 */
import { PUSH_HTML } from "./mail-fixtures";

const ENGLISH: Readonly<Record<string, string>> = {
  // ── Senders and people ────────────────────────────────────────────────
  "박서연 <seoyeon@hanbitpartners.example>": "Seoyeon Park <seoyeon@hanbitpartners.example>",
  "박서연 · 한빛파트너스 <seoyeon@hanbitpartners.example>":
    "Seoyeon Park · Hanbit Partners <seoyeon@hanbitpartners.example>",
  "김도윤 <doyun@example.com>": "Doyun Kim <doyun@example.com>",
  "한끼배달 <no-reply@hankki.example>": "Hankki Eats <no-reply@hankki.example>",
  "옷장마켓 <news@otjang.example>": "Otjang Market <news@otjang.example>",
  "모아페이 <payments@moapay.example>": "Moapay <payments@moapay.example>",
  "이하은 <haeun@hanbit.example>": "Haeun Lee <haeun@hanbit.example>",
  "구름보관함 <no-reply@gureum.example>": "Gureum Storage <no-reply@gureum.example>",
  "박민준 <minjun@hanbit.example>": "Minjun Park <minjun@hanbit.example>",
  "새벽카드 <noreply@saebyeok.example>": "Saebyeok Card <noreply@saebyeok.example>",
  "최유진 <yujin@studio.example>": "Yujin Choi <yujin@studio.example>",
  "빌드봇 <noreply@buildbot.example>": "Buildbot <noreply@buildbot.example>",
  "정민호 <minho@partners.example>": "Minho Jung <minho@partners.example>",
  "누리항공 <noreply@nuriair.example>": "Nuri Air <noreply@nuriair.example>",
  박서연: "Seoyeon Park",
  김민준: "Minjun Kim",
  이하은: "Haeun Lee",
  박도윤: "Doyun Park",
  한빛: "Hanbit",
  디자인팀: "Design team",

  // ── Subjects ──────────────────────────────────────────────────────────
  "계약서 수정본 — 오늘 서명 가능할까요?": "Revised contract — can you sign today?",
  "Re: 계약서 수정본 — 오늘 서명 가능할까요?": "Re: Revised contract — can you sign today?",
  "Re: 투자 미팅 목요일 → 금요일?": "Re: Investor meeting, Thursday → Friday?",
  "포트폴리오 피드백 부탁드려요": "Could you give me feedback on my portfolio?",
  "주문하신 음식이 배달 완료됐어요": "Your order has been delivered",
  "[광고] 가을 아우터 최대 70% — 오늘 자정까지":
    "[Ad] Up to 70% off fall jackets — ends at midnight",
  "10월 결제 내역 안내": "Your October payment summary",
  "디자인 시스템 v2 리뷰 자료": "Design system v2 — review materials",
  "구름보관함 200GB 구독이 갱신되었습니다": "Your Gureum Storage 200 GB plan has renewed",
  "다음 주 워크숍 장소 투표": "Vote: where to hold next week's workshop",
  "9월 카드 사용 내역이 도착했어요": "Your September card statement is ready",
  "촬영 일정 조율 — 다음 주 화요일 가능하실까요?": "Scheduling the shoot — does next Tuesday work?",
  "견적서 검토 부탁드립니다": "Please review the quote",
  "예약이 확정되었습니다 — 11월 3일 ICN → NRT": "Booking confirmed — Nov 3, ICN → NRT",

  // ── Row summaries ─────────────────────────────────────────────────────
  "오늘 18시 마감, 회신 기다림": "Due 6 PM today, waiting for your reply",
  "목 14:00 회사 일정과 겹침": "Clashes with a work event, Thu 2 PM",
  "영수증 · 답장 불필요": "Receipt · no reply needed",
  "광고 · 기록만": "Ad · kept on record only",
  "답장 필요 · 급하지 않음": "Needs a reply · not urgent",
  "영수증 · 보관됨": "Receipt · filed",
  "첨부 2개 · 금요일까지": "2 attachments · by Friday",
  "갱신 알림": "Renewal notice",
  "답장 필요": "Needs a reply",
  "명세서 · 답장 불필요": "Statement · no reply needed",
  "화 10:00 비어 있음": "You're free Tue 10 AM",
  "상태 알림": "Status update",
  "첨부 1개 · 이번 주 안에": "1 attachment · this week",
  "예약 확인": "Booking confirmation",

  // ── Home: titles and lane reasons ─────────────────────────────────────
  "박서연 님이 계약서 회신을 기다려요": "Seoyeon Park is waiting on the contract",
  "오늘 18시 마감 · 두 번 언급": "Due 6 PM today · mentioned twice",
  "목 14:00 투자사 미팅이 겹쳐요": "Thu 2 PM investor meeting has a conflict",
  "회사·파트너스 캘린더 충돌 · 금 15:00 제안":
    "Work and Partners calendars clash · Fri 3 PM offered",
  "김도윤 님의 포트폴리오 피드백 요청": "Doyun Kim wants feedback on a portfolio",
  "한끼배달 배달 완료": "Hankki Eats order delivered",

  // ── Reader: why it is in its lane, brief, sender, draft ───────────────
  "18시 마감을 두 번 적었고, 3주 동안 이 계약으로 6번 주고받은 사람이에요.":
    "They mentioned the 6 PM deadline twice, and you've traded 6 emails about this contract in 3 weeks.",
  "목 14:00 회사 일정과 겹쳐요. 금 15:00는 세 캘린더 모두 비어 있어요.":
    "It clashes with a work event on Thu at 2 PM. Fri at 3 PM is free on all three calendars.",
  "배달 완료 영수증이에요. 답장할 필요가 없어요.": "A delivery receipt. No reply needed.",
  "답장이 필요하지만 오늘 안에 급하지 않아요.": "It needs a reply, but not today.",
  "결제 내역 안내예요. 기록으로 보관해요.": "A payment summary, kept for your records.",
  "금요일까지 리뷰 요청 — 오늘 읽어 두면 좋아요.": "Review due Friday — worth reading today.",
  "팀 투표에 답장이 필요해요.": "A team vote needs your answer.",
  "광고 메일이에요. 기록만 하고 보이지 않게 해요.": "An ad. Kept on record, out of your way.",
  [PUSH_HTML]:
    '<div style="font-size:16px;line-height:1.65"><p>Hi Jisu,</p>' +
    "<p>I've made the changes to <b>clause 3</b> and <b>clause 7</b> that you asked for yesterday. If you can sign by 6 PM today, we can start next Monday.</p>" +
    '<p>The revised contract is attached, and you can see the change history <a href="https://docs.hanbitpartners.example/contract/v3">here</a>.</p>' +
    "<p>Thank you,<br>Seoyeon Park</p></div>",
  "지수님,\n\n어제 말씀하신 3조와 7조 수정 반영했습니다. 오늘 18시까지 서명해 주시면 다음 주 월요일부터 진행 가능합니다.\n\n확인 부탁드려요.\n박서연 드림":
    "Hi Jisu,\n\nI've made the changes to clause 3 and clause 7 that you asked for yesterday. If you can sign by 6 PM today, we can start next Monday.\n\nThank you,\nSeoyeon Park",
  "계약서_v3_한빛파트너스.pdf": "Contract_v3_Hanbit_Partners.pdf",
  "3조 지급 일정 2주 앞당김, 7조 해지 통보 30일 → 14일":
    "Clause 3: payment 2 weeks earlier. Clause 7: termination notice 30 → 14 days",
  "어제 요청하신 3조·7조 수정본을 보내며 오늘 18시 서명을 요청했어요.":
    "They sent the clause 3 and 7 changes you asked for yesterday and want a signature by 6 PM today.",
  "오늘 18시까지 서명": "Sign by 6 PM today",
  "수정본 확인": "Check the revised contract",
  "서명한 계약서": "The signed contract",
  "확인했다고 답하고 서명 시간을 알려 주세요.": "Confirm you've read it and say when you'll sign.",
  "한빛파트너스 계약 담당 · 3주간 메일 6번, 미팅 2번 · 보통 4시간 안에 회신":
    "Contracts at Hanbit Partners · 6 emails and 2 meetings in 3 weeks · usually replies within 4 hours",
  "계약서 v3 서명": "Signing contract v3",
  "지수님이 오늘 서명본을 보내기로 함": "You said you'd send the signed copy today",
  "서연님, 수정본 확인했습니다. 3조·7조 모두 괜찮아요. 오늘 오후 4시 전에 서명해서 회신드릴게요.":
    "Hi Seoyeon, I've read the revised contract. Clauses 3 and 7 both look good. I'll sign it and send it back before 4 PM today.",

  // ── Calendar ──────────────────────────────────────────────────────────
  "회사 캘린더": "Work calendar",
  "파트너스 캘린더": "Partners calendar",
  "팀 스탠드업": "Team standup",
  "디자인 리뷰 — 모바일 v1": "Design review — mobile v1",
  "모바일 v1 시안 최종 검토. 캘린더·파일·비서 화면을 함께 봐요.":
    "Final look at the mobile v1 designs: Calendar, Files and Assistant.",
  "투자사 미팅": "Investor meeting",
  "투자사 미팅 · Mark Chen": "Investor meeting · Mark Chen",
  "강남 사무실": "Gangnam office",
  "1:1 — 이하은": "1:1 — Haeun Lee",
  "하은 님 1:1": "1:1 with Haeun",
  "주간 계획": "Weekly planning",
  "채용 인터뷰 — 프로덕트 디자이너": "Interview — product designer",
  "파트너 정기 콜": "Partner check-in call",
  "점심 — 민지": "Lunch — Minji",
  성수동: "Seongsu-dong",
  "병원 예약": "Doctor's appointment",
  연세정형외과: "Hangang Clinic",
  "가족 저녁": "Family dinner",
  "분기 오프사이트 킥오프": "Quarterly offsite kickoff",
  "판교 본사 3층": "Pangyo HQ, 3rd floor",

  // ── Home: customers to reply to ───────────────────────────────────────
  "한서윤 <seoyun@example.com>": "Seoyun Han <seoyun@example.com>",
  "오지훈 <jihun@example.com>": "Jihun Oh <jihun@example.com>",
  "문가은 <gaeun@example.com>": "Gaeun Moon <gaeun@example.com>",
  "간판 견적 문의": "Quote for a shop sign",
  "납품 일정 확인": "Checking the delivery date",
  "현수막 견적": "Quote for a banner",
  "오늘 오후 5시까지 견적 부탁드립니다": "Please send the quote by 5 PM today",
  "오늘 중으로 회신 부탁드립니다": "Please reply by the end of today",
  "현수막 견적 좀 보내주실 수 있을까요": "Could you send me a quote for a banner?",

  // ── Approvals ─────────────────────────────────────────────────────────
  "서연님, 수정본 확인했습니다. 오늘 오후 4시 전에 서명해서 회신드릴게요.":
    "Hi Seoyeon, I've read the revised contract. I'll sign it and send it back before 4 PM today.",
  "“수정본 확인했습니다. 오늘 오후 4시 전에…”": "“I've read the revised contract. I'll sign it…”",
  "투자사 미팅을 금 15:00로": "Move the investor meeting to Fri 3 PM",
  "세 캘린더 모두 비어 있는 시간": "Free on all three calendars",
  "계약서 서명": "Sign the contract",
  "오늘 18시 전, 3·7조 수정 확인 후": "Before 6 PM today, after checking clauses 3 and 7",
  "계약서 서명 할 일 추가": "Add a task: sign the contract",
  "박서연 님 메일의 18시 마감": "The 6 PM deadline in Seoyeon Park's email",
};

/** A JSON answer with every string the table knows in English; the rest as is. */
export function toEnglish(value: unknown): unknown {
  if (typeof value === "string") return Object.hasOwn(ENGLISH, value) ? ENGLISH[value] : value;
  if (Array.isArray(value)) return value.map(toEnglish);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toEnglish(v)]));
  }
  return value;
}

/** The mock's JSON answers in English; files and signed links pass through. */
export async function englishResponse(res: Response): Promise<Response> {
  if (!res.headers.get("Content-Type")?.startsWith("application/json")) return res;
  return new Response(JSON.stringify(toEnglish(await res.json())), {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
}

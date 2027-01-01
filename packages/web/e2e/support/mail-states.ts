import type { MailStateInfo } from "@klorn/contract";
import { FLAGS_ON, type Flags, type Handler, listMail } from "./mail-cleanup";

/**
 * A made-up mailbox with the four states (FOUR_STATES_ENABLED), on 1 January 2027, 11:00 in
 * Seoul. `GET /api/email?state=` and the numbers are answered from the same rows, as the
 * server does; a move changes both, and its undo puts them back.
 */

export const STATES_ON = {
  ...FLAGS_ON,
  shellV3: true,
  mailV3: true,
  peopleHome: true,
  liquidGlass: true,
  fourStates: true,
  entitled: true,
} as unknown as Flags;

export const NOW = new Date("2027-01-01T02:00:00Z");
export const TIME_ZONE = "Asia/Seoul";
const at = (day: string, hour: string) => new Date(`${day}T${hour}:00+09:00`).toISOString();
const TODAY = "2027-01-01";
const YESTERDAY = "2026-12-31";

type Lines = Partial<MailStateInfo> & Pick<MailStateInfo, "state">;
type Row = [id: string, name: string, address: string, subject: string, date: string, info: Lines];

const ROWS: Row[] = [
  [
    "key",
    "한도윤",
    "doyun@office.example",
    "사무실 열쇠 돌려받기",
    at(YESTERDAY, "16:20"),
    {
      state: "mine",
      why: "시간을 하나 골라 답하면 돼요",
      quote: "31일까지 편한 시간을 알려 주세요.",
      dueAt: at(YESTERDAY, "23:59"),
      dueTimeKnown: false,
      mails: 2,
    },
  ],
  [
    "lunch",
    "서지안",
    "jian@lunchbox.example",
    "봄 행사 도시락 견적",
    at(TODAY, "10:12"),
    {
      state: "mine",
      why: "수량을 정해서 답하면 돼요",
      quote: "오늘 6시까지 수량을 알려 주시면 금요일에 맞출 수 있습니다.",
      dueAt: at(TODAY, "18:00"),
      mails: 3,
    },
  ],
  [
    "dentist",
    "해솔치과",
    "book@haesol.example",
    "1월 6일 예약 시간 변경",
    at(TODAY, "09:03"),
    {
      state: "mine",
      why: "새 시간이 괜찮은지 답하면 돼요",
      dueAt: at("2027-01-05", "23:59"),
      dueTimeKnown: false,
    },
  ],
  [
    "cards",
    "다온인쇄",
    "print@daon.example",
    "명함 시안 두 가지",
    at(YESTERDAY, "14:10"),
    {
      state: "mine",
      why: "시안을 하나 고르면 돼요",
      dueAt: at("2027-01-07", "23:59"),
      dueTimeKnown: false,
      mails: 4,
    },
  ],
  [
    "book",
    "새별문고",
    "shop@saebyeol.example",
    "주문하신 책 안내",
    at(TODAY, "10:58"),
    { state: "unsorted" },
  ],
  [
    "wash",
    "푸른세탁",
    "hello@pureun.example",
    "맡기신 옷이 나왔습니다",
    at(TODAY, "10:57"),
    { state: "unsorted" },
  ],
  [
    "venue",
    "이가람",
    "garam@hall.example",
    "2월 모임 장소 문의",
    at(YESTERDAY, "11:40"),
    { state: "waiting", why: "어제 물어봤어요. 답을 기다리는 중이에요", source: "reply", mails: 2 },
  ],
  [
    "refund",
    "나래상점",
    "help@narae.example",
    "환불 요청 접수",
    at("2026-12-30", "15:00"),
    { state: "waiting", why: "환불을 기다리는 중이에요", mails: 3 },
  ],
  [
    "paid",
    "한빛전력",
    "bill@power.example",
    "12월 전기 요금",
    at(TODAY, "08:00"),
    { state: "see", why: "결제됐어요" },
  ],
  [
    "minutes",
    "윤서아",
    "seoa@team.example",
    "화요일 회의 내용",
    at(YESTERDAY, "18:30"),
    { state: "see", why: "참조로만 받은 메일이에요" },
  ],
  [
    "fake",
    "택배 안내",
    "notice@parcel-help.example",
    "주소를 확인해 주세요",
    at(YESTERDAY, "13:00"),
    { state: "see", why: "보낸 사람이 확인되지 않았어요. 링크를 누르지 마세요", caution: true },
  ],
  ...[1, 2, 3].map(
    (i): Row => [
      `ad-${i}`,
      ["봄날가구", "새벽시장", "여행상점"][i - 1],
      `ad${i}@shop.example`,
      ["새해 첫 할인", "이번 주 과일", "겨울 여행 모음"][i - 1],
      at(YESTERDAY, `0${i}:00`),
      { state: "see", why: "광고예요", pile: "ads" },
    ],
  ),
  ...[1, 2].map(
    (i): Row => [
      `parcel-${i}`,
      ["빠른택배", "도담배송"][i - 1],
      `parcel${i}@post.example`,
      ["내일 도착해요", "상품이 출발했어요"][i - 1],
      at(YESTERDAY, `0${i + 4}:00`),
      { state: "see", why: "물건이 오고 있어요", pile: "parcels" },
    ],
  ),
  [
    "keys-done",
    "정하람",
    "haram@club.example",
    "동호회 회비",
    at(YESTERDAY, "20:00"),
    { state: "done", why: "해결됐다고 알려 왔어요", mails: 5 },
  ],
];

const info = (lines: Lines): MailStateInfo => ({
  why: null,
  quote: null,
  dueAt: null,
  missed: false,
  caution: false,
  source: "model",
  mails: 1,
  ...lines,
});

const LUNCH_BODY = `안녕하세요, 온봄도시락 서지안입니다.

요청하신 봄 행사 도시락 견적을 보내 드립니다. 한 개에 12,000원이고, 20개부터는 배달비를 받지 않습니다.

오늘 6시까지 수량을 알려 주시면 금요일에 맞출 수 있습니다. 채식 도시락이 필요하시면 몇 개인지도 같이 알려 주세요.

서지안 드림`;

/** The answers as the server hands them out: what only the owner knows is left open. */
const LUNCH_ANSWERS = [
  {
    label: "네, 주문할게요",
    reply:
      "안녕하세요, 지안 님. 견적 감사합니다. 아래대로 부탁드립니다.\n수량: ___\n채식 도시락: ___\n금요일에 뵙겠습니다.",
  },
  {
    label: "조금 더 생각해 볼게요",
    reply: "안녕하세요, 지안 님. 견적 감사합니다. 수량을 정하는 대로 다시 알려 드리겠습니다.",
  },
];

/** Placed by an earlier move of the user's. */
const LEARNED = {
  state: "see" as const,
  why: "전에 이 보낸 사람의 메일을 옮긴 대로 뒀어요",
  learned: true as const,
};

/** Asked three working days ago, and nothing came: the user's own matter again. */
export const SENT_LATE = {
  id: "sent:sent-late",
  gmailId: "sent-late",
  to: "문가온 <gaon@chairs.example>",
  subject: "의자 서른 개 빌리는 값",
  sentAt: at("2026-12-28", "10:00"),
  inbox: "primary",
  mailState: {
    state: "mine" as const,
    why: "월요일부터 답이 없어요. 다시 물어볼까요?",
    quote: null,
    dueAt: null,
    missed: false,
    caution: false,
    source: "reply" as const,
    mails: 1,
  },
};

/** Written by the user first: no mail came in, so it is no row of the list. */
const SENT_FIRST = {
  id: "sent:sent-first",
  gmailId: "sent-first",
  to: "오하늘 <haneul@print.example>",
  subject: "현수막 크기와 가격 문의",
  sentAt: at(TODAY, "09:40"),
  inbox: "primary",
  mailState: {
    state: "waiting" as const,
    why: "물어봤어요. 답을 기다리는 중이에요",
    quote: null,
    dueAt: null,
    missed: false,
    caution: false,
    source: "reply" as const,
    mails: 1,
  },
};

export function statesBox(extra?: Handler, { late = false } = {}) {
  const rows = ROWS.map(([id, name, address, subject, date, lines]) =>
    listMail(id, subject, {
      from: `${name} <${address}>`,
      senderEmail: address,
      date,
      tier: "QUEUE",
      mailState: info(lines),
    }),
  );
  /** Opened by its address only, so that the lists keep their numbers. */
  const doubt = listMail("doubt", "지난번 그 건", {
    from: "오세린 <serin@studio.example>",
    senderEmail: "serin@studio.example",
    date: at(TODAY, "09:20"),
    tier: "QUEUE",
    mailState: info({
      state: "mine",
      why: "확실하지 않아서 내 일에 뒀어요",
      quote: "그 건은 지난번 말씀하신 대로 하겠습니다.",
      ask: true,
    }),
  });
  const placed = listMail("placed", "이번 달 소식", {
    from: "가온서점 <news@gaon.example>",
    senderEmail: "news@gaon.example",
    date: at(TODAY, "08:30"),
    tier: "QUEUE",
    mailState: info(LEARNED),
  });
  const byAddress = [...rows, doubt, placed];
  const undo = new Map<string, () => void>();
  const stateOf = (row: Record<string, unknown>) => (row.mailState as MailStateInfo).state;
  const handler: Handler = (call) => {
    const answered = extra?.(call);
    if (answered) return answered;
    if (call.path === "/api/email" && call.method === "GET") {
      const state = new URLSearchParams(call.search).get("state") ?? "all";
      const emails = rows.filter((row) => state === "all" || stateOf(row) === state);
      const sent = state === "waiting" ? [SENT_FIRST] : state === "mine" && late ? [SENT_LATE] : [];
      const first = { sent };
      return {
        body: { emails, source: "gmail", total: emails.length, unread: 0, page: 1, ...first },
      };
    }
    if (call.path === "/api/email/states") {
      const counts = { mine: late ? 1 : 0, waiting: 1, see: 0, done: 0, later: 0, unsorted: 0 };
      for (const row of rows) counts[stateOf(row)] += 1;
      return { body: { counts, version: JSON.stringify(counts) } };
    }
    if (call.path === "/api/today/needs-you") {
      const items = rows
        .filter((row) => stateOf(row) === "mine")
        .map((row) => {
          const { dueAt, dueTimeKnown, why } = row.mailState as MailStateInfo;
          return {
            id: `replyDeadline:${row.id}`,
            kind: "replyDeadline",
            sourceId: row.id,
            title: row.subject,
            why,
            from: row.from,
            inboxAccountId: null,
            inboxLabel: null,
            primaryAction: "open",
            href: `/email/${row.id}`,
            at: dueAt,
            ...(dueTimeKnown === false ? { dueTimeKnown } : {}),
            overdue: dueAt !== null && Date.parse(dueAt) < NOW.getTime(),
          };
        });
      return {
        body: {
          items,
          needsYouCount: items.length + (late ? 1 : 0),
          incomplete: [],
          generatedAt: NOW.toISOString(),
        },
      };
    }
    if (call.path === "/api/email/waiting-on") {
      const sent = {
        gmailId: "sent-venue",
        threadId: "t-venue",
        to: "이가람 <garam@hall.example>",
        subject: "2월 모임 장소 문의",
        sentAt: at(YESTERDAY, "11:40"),
        daysWaiting: 1,
        inbox: "primary",
      };
      const first = { ...SENT_FIRST, threadId: "t-first", daysWaiting: 0 };
      const old = { ...SENT_LATE, threadId: "t-late", daysWaiting: 4, late: true };
      return { body: { items: [...(late ? [old] : []), sent, first], minDays: 0 } };
    }
    if (call.path === "/api/email/live/sent-first") {
      return { body: { data: { body: "3미터짜리는 얼마인가요?", snippet: null } } };
    }
    if (call.path === "/api/email/live/sent-venue") {
      return { body: { data: { body: "2월 첫째 주에 쓸 수 있을까요?", snippet: null } } };
    }
    if (call.path === "/api/calendar") {
      const event = (id: string, title: string, start: string, end: string) => ({
        id,
        title,
        startTime: at(TODAY, start),
        endTime: at(TODAY, end),
        allDay: false,
        location: null,
        meetingLink: null,
        color: null,
      });
      return {
        body: {
          events: [
            event("walk", "한강 산책", "13:00", "14:00"),
            event("dinner", "가족 저녁", "18:30", "20:00"),
          ],
        },
      };
    }
    // One mail per conversation here, so no thread panel.
    if (call.path.startsWith("/api/email/thread/")) return { body: { messages: [] } };
    const part = call.path.match(/^\/api\/email\/([^/]+)(?:\/([a-z-]+))?$/);
    const mail = part && byAddress.find((entry) => entry.id === part[1]);
    if (mail && part[2] === undefined && call.method === "GET") {
      return {
        body: {
          ...mail,
          to: "me@example.com",
          body:
            mail.id === "lunch" ? LUNCH_BODY : `${mail.subject}\n\n자세한 내용을 보내 드립니다.`,
          renderHtml: null,
          attachments: [],
          labels: ["INBOX"],
          isRead: true,
          canReply: true,
          needsReply: stateOf(mail) === "mine",
        },
      };
    }
    if (mail && part[2] === "reader-context") {
      return {
        body: {
          emailId: mail.id,
          tier: "QUEUE",
          tierReason: null,
          mailState: mail.mailState,
          linkedInboxId: null,
          newerId: null,
          olderId: null,
          repliedCount: 0,
          firstContact: false,
        },
      };
    }
    if (mail && part[2] === "caution") return { body: { emailId: mail.id, caution: null } };
    if (mail && part[2] === "answer-choices") {
      return {
        body: {
          emailId: mail.id,
          to: mail.senderEmail,
          subject: `Re: ${mail.subject}`,
          question: null,
          change: null,
          highlights: [],
          choices: mail.id === "lunch" ? LUNCH_ANSWERS : [],
          cached: false,
        },
      };
    }
    if (call.path === "/api/email/rules/pins") return { body: { pins: [] } };
    if (call.path === "/api/email/senders/blocks") return { body: { blocks: [] } };
    if (call.path === "/api/email/states/learned") {
      const things = [
        ["news@gaon.example", "s68", "읽기만 하면 돼요", "see"],
        ["office@long-name-of-a-company.example", "s79", "내 답이 필요해요", "mine"],
        ["notice@club.example", "unsure", null, "done"],
      ].map(([address, kind, about, state]) => ({ address, kind, about, state, at: TODAY }));
      return { body: { things } };
    }
    if (/^\/api\/email\/states\/learned\/(forget|restore)$/.test(call.path)) {
      return { body: { ok: true } };
    }
    if (call.path === "/api/email/placed/state/not-this") {
      placed.mailState = info({ state: "mine", why: "내 답이 필요해요" });
      return { body: { ok: true, info: placed.mailState, undoToken: null } };
    }
    const move = call.path.match(/^\/api\/email\/([^/]+)\/state(\/undo)?$/);
    const row = move && byAddress.find((entry) => entry.id === move[1]);
    if (!row || call.method !== "POST") return undefined;
    if (move[2]) {
      undo.get(String((call.body as { undoToken: string }).undoToken))?.();
      return { body: { ok: true } };
    }
    const before = row.mailState;
    row.mailState = info({ state: (call.body as { state: "done" }).state, source: "user" });
    undo.set(`u-${row.id}`, () => {
      row.mailState = before;
    });
    return { body: { ok: true, info: row.mailState, undoToken: `u-${row.id}` } };
  };
  return { handler, rows };
}

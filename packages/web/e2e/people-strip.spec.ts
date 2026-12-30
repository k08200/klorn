import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Flags,
  type Handler,
  horizontalOverflow,
  type Lang,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * The strip's words under PEOPLE_HOME: the headline names the matter, a face says
 * what its mail is about in a few words, and All mail and Calendar keep the
 * deadline, the next event and Queue. Every API call is mocked, made-up mail.
 */

const PEOPLE = {
  ...FLAGS_ON,
  shellV3: true,
  mailV3: true,
  peopleHome: true,
  dueDigest: true,
  calendarV2: true,
} as unknown as Flags;

const NOW = new Date(2026, 11, 23, 11, 20);
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, 23 + day, hour, minute).toISOString();

const WORDS = {
  ko: {
    people: [
      ["박서연", "계약서 수정안 확인 부탁드립니다", at(0, 18)],
      ["정하늘", "면접 가능 시간 회신 요청", at(-1, 9)],
      ["최민지", "명함 견적 문의드립니다", at(-1, 10)],
      ["이준호", "지난번에 말씀하신 자료를 어디에 올리면 될까요?", at(-1, 11)],
    ],
    awaited: ["김도윤", "Re: 견적서 요청드립니다"],
    deadline: "챌린지 접수",
    event: "투자자 미팅",
    headline: "오늘 마감은 계약서 답장 하나",
    topics: ["계약서 수정안", "면접 가능 시간", "명함 견적", "지난번에 말씀하신", "견적서"],
    low: [/챌린지 접수\s*내일 마감/, /투자자 미팅\s*오후 2:30/, /메일 12통/],
  },
  en: {
    people: [
      ["Dana Park", "Contract: 30 or 45 days?", at(0, 18)],
      ["Sam Ellis", "Question about pricing", at(-1, 9)],
      ["Ari Mills", "Budget numbers for Q1", at(-1, 10)],
      ["Jo Hart", "Can we move Thursday's review?", at(-1, 11)],
    ],
    awaited: ["Kim Lee", "Re: Photos from Tuesday"],
    deadline: "Challenge entry",
    event: "Investor call",
    headline: "Due today: Contract reply",
    topics: ["Contract", "Pricing", "Budget numbers", "Can we move", "Photos"],
    low: [/Challenge entry\s*Due tomorrow/, /Investor call\s*2:30/, /12/],
  },
} as const;

async function open(page: Page, path: string, lang: "ko" | "en", width = 1280, height = 900) {
  const words = WORDS[lang];
  const item = ([name, title, when]: readonly [string, string, string], i: number) => ({
    id: `${i ? "pushMail" : "replyDeadline"}:e-${i}`,
    kind: i ? "pushMail" : "replyDeadline",
    sourceId: `e-${i}`,
    title,
    why: "",
    from: `${name} <p${i}@mail.example>`,
    tier: "PUSH",
    inboxAccountId: null,
    inboxLabel: null,
    primaryAction: "reply",
    href: `/email/e-${i}`,
    at: when,
    overdue: false,
  });
  const fixed: Record<string, unknown> = {
    "/api/auth/me": { user: { ...signedInUser(PEOPLE), calendarV2: true, entitled: false } },
    "/api/calendar": {
      events: [
        {
          id: "v-1",
          title: words.event,
          description: null,
          location: null,
          startTime: at(0, 14, 30),
          endTime: at(0, 15, 30),
          allDay: false,
          color: null,
          readOnly: false,
        },
      ],
    },
    "/api/calendar/calendars": { accounts: [], defaultRef: null },
    "/api/calendar/next": { now: NOW.toISOString(), timeZone: "UTC", events: [] },
    "/api/today/needs-you": {
      needsYouCount: 4,
      items: words.people.map(item),
      incomplete: [],
      generatedAt: NOW.toISOString(),
    },
    "/api/commitments/due-soon": {
      items: [
        {
          id: "c-1",
          title: words.deadline,
          dueAt: at(1, 23, 59),
          dueText: "",
          dueBucket: "within24h",
          dueDays: 1,
          evidence: null,
          origin: "mail",
          counterpartyName: null,
          counterpartyEmail: null,
          emailId: "e-9",
          subject: null,
          linkedInboxAccountId: null,
        },
      ],
    },
    "/api/email/waiting-on": {
      minDays: 2,
      items: [
        {
          gmailId: "s-1",
          threadId: "t-1",
          to: `${words.awaited[0]} <w@mail.example>`,
          subject: words.awaited[1],
          sentAt: at(-5, 9),
          daysWaiting: 5,
          inbox: "primary",
        },
      ],
    },
    "/api/email": { emails: [], total: 12, page: 1, pageSize: 50, hasMore: false, source: "gmail" },
    "/api/notifications": { notifications: [], unread: 0 },
  };
  const handler: Handler = (call) => {
    if (call.method !== "GET") return undefined;
    if (call.path in fixed) return { body: fixed[call.path] };
    const id = /^\/api\/email\/(e-\d)(\/caution)?$/.exec(call.path);
    if (!id) return undefined;
    const [name, subject] = words.people[Number(id[1].slice(2))] ?? words.people[0];
    if (id[2]) return { body: { emailId: id[1], caution: null } };
    return {
      body: {
        id: id[1],
        gmailId: `g-${id[1]}`,
        threadId: null,
        linkedInboxAccountId: null,
        from: `${name} <p@mail.example>`,
        senderEmail: "p@mail.example",
        to: "me@work.example",
        subject,
        body: subject,
        snippet: null,
        date: at(0, 9, 42),
        attachments: [],
      },
    };
  };
  await page.clock.setFixedTime(NOW);
  await page.setViewportSize({ width, height });
  await signIn(page, { flags: PEOPLE, lang: lang as Lang, handler, lane: "ALL" });
  await page.goto(path);
  await expect(page.getByTestId("people-face").first()).toBeAttached();
}

for (const lang of ["ko", "en"] as const) {
  for (const width of [1280, 390]) {
    test(`Home says the matter, ${lang} ${width}`, async ({ page }) => {
      await open(page, "/today", lang, width);
      await expect(page.getByTestId("people-headline")).toHaveText(WORDS[lang].headline);
      const faces = page.getByTestId("people-face");
      for (const [i, topic] of WORDS[lang].topics.entries()) {
        await expect(faces.nth(i).locator(".ph-topic")).toHaveText(new RegExp(`^${topic}`));
      }
      // The whole subject stays within reach.
      await expect(faces.first()).toHaveAttribute("title", WORDS[lang].people[0][1]);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await shot(page, `people-strip-home-${lang}-${width}`);
    });
  }

  for (const [name, path] of [
    ["mail", "/email"],
    ["calendar", "/calendar"],
  ] as const) {
    test(`the low row on ${name} keeps the deadline, the event and Queue, ${lang}`, async ({
      page,
    }) => {
      await open(page, path, lang, 1440);
      const tiles = page.locator(".ph-tile");
      await expect(tiles).toHaveCount(3);
      for (const [i, text] of WORDS[lang].low.entries()) {
        await expect(tiles.nth(i)).toHaveText(text);
      }
      await expect(tiles.first()).toBeInViewport({ ratio: 1 });
      await expect(page.locator(".ph-crowd")).toHaveCSS("height", "72px");
      await shot(page, `people-strip-${name}-${lang}-1440`);
      await page.setViewportSize({ width: 1280, height: 800 });
      // No tile is cut: one that does not fit is left out, with the next frame.
      const cut = () =>
        tiles.evaluateAll((all) => {
          const pane = document.querySelector(".ph-scroll")?.getBoundingClientRect();
          return all.filter((tile) => {
            const box = tile.getBoundingClientRect();
            return box.width > 0 && pane !== undefined && box.right > pane.right + 1;
          }).length;
        });
      await expect.poll(cut).toBe(0);
      await shot(page, `people-strip-${name}-${lang}-1280`);
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
      await shot(page, `people-strip-${name}-${lang}-390`);
    });
  }
}

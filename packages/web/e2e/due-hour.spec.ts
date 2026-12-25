import type { Page } from "@playwright/test";
import {
  expect,
  FLAGS_ON,
  type Lang,
  listMail,
  mailbox,
  shot,
  signedInUser,
  signIn,
  test,
} from "./support/mail-cleanup";

/**
 * A deadline shows an hour only when the mail gives one: Today's "Due soon"
 * group and the Reader's deadline line. Every API call is mocked with made-up mail.
 */

// Thursday 14:05 in Seoul.
const NOW = new Date("2026-12-10T05:05:00Z");
const USER = {
  ...signedInUser(FLAGS_ON),
  shellV3: true,
  mailV3: true,
  dueDigest: true,
  dueHorizon: true,
};

const WORDS = {
  en: { date: "Dec 10", hour: /\d{1,2}:\d{2}/, long: "Thursday, December 10" },
  ko: { date: "12월 10일", hour: /\d{1,2}:\d{2}/, long: "12월 10일 목요일" },
};

const MAILS = {
  en: {
    now: ["Someone at the door", "I'm at your door right now"],
    today: ["Reply about the menu", "please reply today"],
    five: ["Signed copy", "has to reach our legal team by 5pm today"],
  },
  ko: {
    now: ["1층 방문객", "지금 1층에서 기다리고 있어요"],
    today: ["메뉴판 회신", "오늘 중으로 회신 부탁드립니다"],
    five: ["서명본 전달", "오늘 오후 5시까지 법무팀에 도착해야 합니다"],
  },
};
type Case = keyof (typeof MAILS)["en"];

const DUE: Record<Case, { dueAt: string; dueTimeKnown: boolean }> = {
  now: { dueAt: "2026-12-10T05:00:00.000Z", dueTimeKnown: false },
  today: { dueAt: "2026-12-10T14:59:00.000Z", dueTimeKnown: false },
  five: { dueAt: "2026-12-10T08:00:00.000Z", dueTimeKnown: true },
};
const CASES: Case[] = ["now", "five", "today"];

const dueSoonItem = (id: Case, lang: "en" | "ko") => ({
  id,
  title: MAILS[lang][id][0],
  ...DUE[id],
  dueText: null,
  dueBucket: "today",
  dueDays: 0,
  evidence: MAILS[lang][id][1],
  origin: "ask",
  counterpartyName: "Dana Park",
  counterpartyEmail: "dana@example.com",
  emailId: `e-${id}`,
  subject: MAILS[lang][id][0],
  linkedInboxAccountId: null,
  completionSuggested: false,
});

const BRIEFING = {
  date: new Date().toISOString().slice(0, 10),
  generated: false,
  note: null,
  notification: null,
  push: {
    state: "none",
    reason: null,
    deliveryId: null,
    acceptedAt: null,
    receivedAt: null,
    clickedAt: null,
  },
  automation: {
    configured: false,
    enabled: false,
    briefingTime: null,
    timezone: "UTC",
    reason: "no_config",
  },
};

/** Today's other cards, all empty. */
const EMPTY: Record<string, unknown> = {
  "/api/briefing/status": BRIEFING,
  "/api/email/accounts/health": { accounts: [] },
  "/api/inbox/customer-replies": { replies: [], gmailCheckIncomplete: false, nextCursor: null },
  "/api/calendar": { events: [] },
  "/api/commitments": { commitments: [] },
  "/api/today/needs-you": {
    needsYouCount: 0,
    items: [],
    incomplete: [],
    generatedAt: NOW.toISOString(),
  },
};

async function open(page: Page, lang: "en" | "ko", path: string) {
  await page.clock.setFixedTime(NOW);
  const row = (id: Case) => listMail(`e-${id}`, MAILS[lang][id][0], { tier: "QUEUE" });
  const box = mailbox(CASES.map(row), (call) => {
    if (call.path === "/api/auth/me") return { body: { user: USER } };
    if (call.path in EMPTY) return { body: EMPTY[call.path] };
    if (call.path === "/api/commitments/due-soon") {
      const items = CASES.map((id) => dueSoonItem(id, lang));
      return { body: { items, timeZone: "Asia/Seoul", generatedAt: NOW.toISOString() } };
    }
    const mail = CASES.find((id) => call.path.startsWith(`/api/email/e-${id}`));
    if (!mail) return undefined;
    if (call.path.endsWith("/next")) return { body: { next: null } };
    if (call.path.endsWith("/reader-context")) {
      const { dueAt: due, dueTimeKnown } = DUE[mail];
      const v3 = {
        policyVersion: null,
        rank: null,
        held: false,
        due,
        threadTurn: null,
        reasons: [],
        dueBucket: "today",
        dueDays: 0,
        dueEvidence: MAILS[lang][mail][1],
        dueSource: "ask",
        dueTimeKnown,
      };
      const none = { firstContact: false, repliedCount: null, senderLabel: null };
      const ends = { newerId: null, olderId: null, linkedInboxAccountId: null };
      return { body: { tier: "QUEUE", tierReason: null, ...none, ...ends, v3 } };
    }
    if (call.path !== `/api/email/e-${mail}`) return undefined;
    const body = {
      ...row(mail),
      threadId: null,
      cc: null,
      body: MAILS[lang][mail][1],
      renderHtml: null,
    };
    return { body: { ...body, unsubscribe: null, attachments: [] } };
  });
  await signIn(page, { flags: FLAGS_ON, lang: lang as Lang, handler: box.handler });
  await page.goto(path);
}

test.use({ timezoneId: "Asia/Seoul" });

for (const lang of ["en", "ko"] as const) {
  test(`Due soon names an hour only where the mail does (${lang})`, async ({ page }) => {
    await open(page, lang, "/today");
    const time = (id: Case) =>
      page.locator(`li:has(#due-soon-${id}) time[datetime="${DUE[id].dueAt}"]`);
    await expect(time("five").first()).toContainText(WORDS[lang].hour);
    for (const id of ["now", "today"] as const) {
      await expect(time(id).first()).toHaveText(WORDS[lang].date);
    }
    await shot(page, `due-soon-${lang}`);
  });

  test(`the Reader names an hour only where the mail does (${lang})`, async ({ page }) => {
    for (const id of CASES) {
      await open(page, lang, `/email/e-${id}?markRead=false`);
      const time = page.locator(`time[datetime="${DUE[id].dueAt}"]`).first();
      await expect(time).toContainText(WORDS[lang].long);
      if (id === "five") await expect(time).toContainText(WORDS[lang].hour);
      else await expect(time).not.toContainText(WORDS[lang].hour);
      await shot(page, `reader-due-${id}-${lang}`);
    }
  });
}

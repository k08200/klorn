/**
 * Weekly signal report — measured-only stats, ISO week keying, idempotent
 * delivery (Note unique key + Notification dedupe), silent skip for users
 * with an empty week.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  activeUsers: [] as Array<{ userId: string; _count: { _all: number } }>,
  tierRows: [] as Array<{ shownTier: string; _count: { _all: number } }>,
  corrections: 0,
  autoActions: 0,
  notes: [] as unknown[],
  noteDupe: false,
  notifications: [] as unknown[],
  pushes: [] as unknown[],
  pushActedOn: 0,
  pushActedWhere: [] as unknown[],
  users: [] as Array<{
    id: string;
    plan: string;
    role: string;
    automationConfig: { notifyDailyBriefing: boolean; notificationLanguage: string } | null;
  }>,
  usersFail: false,
  plansFail: false,
}));

class P2002 extends Error {
  code = "P2002";
}

vi.mock("../db.js", () => {
  const prisma = {
    decisionLabel: {
      groupBy: vi.fn(async (args: { by: string[] }) =>
        args.by.includes("userId") ? state.activeUsers : state.tierRows,
      ),
      // The PUSH-acted count asks by shownTier; the corrections count does not.
      count: vi.fn(async (args: { where: { shownTier?: unknown } }) => {
        if (args.where.shownTier === undefined) return state.corrections;
        state.pushActedWhere.push(args.where);
        return state.pushActedOn;
      }),
    },
    user: {
      findMany: vi.fn(async () => {
        if (state.usersFail) throw new Error("db down");
        return state.users;
      }),
    },
    agentLog: { count: vi.fn(async () => state.autoActions) },
    note: {
      create: vi.fn(async (args: unknown) => {
        if (state.noteDupe) throw new P2002("dup");
        state.notes.push(args);
        return { id: "n1" };
      }),
    },
    notification: {
      create: vi.fn(async (args: unknown) => {
        state.notifications.push(args);
        return { id: "nt1" };
      }),
    },
  };
  return { prisma, db: prisma };
});
// Paywall on: only PRO is entitled. Plans resolve to the user's own (no seats).
vi.mock("../billing/stripe.js", () => ({
  isEntitled: (plan: string, role?: string) => role === "ADMIN" || plan === "PRO",
}));
vi.mock("../org/effective-tier.js", () => ({
  effectivePlans: async (users: Array<{ id: string; plan: string }>) => {
    if (state.plansFail) throw new Error("org tables down");
    return new Map(users.map((u) => [u.id, u.plan]));
  },
}));
vi.mock("../report-db-failure.js", () => ({ logDbFailure: vi.fn(), captureDbFailure: vi.fn() }));
vi.mock("../notify/push.js", () => ({
  sendPushNotification: vi.fn(async (...args: unknown[]) => {
    state.pushes.push(args);
    return {};
  }),
}));

import {
  collectWeeklyStats,
  formatWeeklyReport,
  isoWeekKey,
  PRO_VALUE_MIN_ACTED,
  sendWeeklySignalReports,
  showsProValue,
} from "../pim/weekly-report.js";

const NOW = new Date("2026-08-24T09:00:00Z"); // a Monday

beforeEach(() => {
  state.activeUsers = [];
  state.tierRows = [];
  state.corrections = 0;
  state.autoActions = 0;
  state.notes = [];
  state.noteDupe = false;
  state.notifications = [];
  state.pushes = [];
  state.pushActedOn = 0;
  state.pushActedWhere = [];
  state.users = [];
  state.usersFail = false;
  state.plansFail = false;
});

function user(
  id: string,
  plan: string,
  config: { notifyDailyBriefing: boolean; notificationLanguage: string } | null = {
    notifyDailyBriefing: true,
    notificationLanguage: "en",
  },
) {
  return { id, plan, role: "USER", automationConfig: config };
}

describe("isoWeekKey", () => {
  it("computes ISO week keys across year boundaries", () => {
    expect(isoWeekKey(new Date("2026-08-24T09:00:00Z"))).toBe("2026-W35");
    expect(isoWeekKey(new Date("2026-01-01T00:00:00Z"))).toBe("2026-W01");
    // 2027-01-01 is a Friday → still ISO week 53 of 2026.
    expect(isoWeekKey(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
  });
});

describe("collectWeeklyStats + formatWeeklyReport", () => {
  it("aggregates measured counts and never invents numbers", async () => {
    state.tierRows = [
      { shownTier: "PUSH", _count: { _all: 12 } },
      { shownTier: "SILENT", _count: { _all: 33 } },
      { shownTier: "INFO", _count: { _all: 39 } },
      { shownTier: "QUEUE", _count: { _all: 47 } },
      { shownTier: "CALL", _count: { _all: 2 } }, // legacy → PUSH
    ];
    state.corrections = 4;
    state.autoActions = 3;

    const stats = await collectWeeklyStats("u1", NOW);
    expect(stats.total).toBe(133);
    expect(stats.byTier.PUSH).toBe(14); // 12 + 2 legacy CALL
    expect(stats.filtered).toBe(72);
    expect(stats.filteredPct).toBe(54);

    const text = formatWeeklyReport(stats);
    expect(text).toContain("133 emails triaged");
    expect(text).toContain("72 filtered out of your way (54% SILENT+INFO)");
    expect(text).toContain("4 correction(s)");
    expect(text).toContain("3 handled automatically");
    // No unmeasured claims.
    expect(text).not.toMatch(/hour|minute|saved/i);
  });

  it("omits correction/auto lines when their counts are zero", async () => {
    state.tierRows = [{ shownTier: "QUEUE", _count: { _all: 5 } }];
    const stats = await collectWeeklyStats("u1", NOW);
    const text = formatWeeklyReport(stats);
    expect(text).not.toContain("correction");
    expect(text).not.toContain("automatically");
  });
});

describe("sendWeeklySignalReports", () => {
  it("delivers note + notification + push once per active user", async () => {
    state.activeUsers = [{ userId: "u1", _count: { _all: 10 } }];
    state.tierRows = [{ shownTier: "QUEUE", _count: { _all: 10 } }];

    const sent = await sendWeeklySignalReports(NOW);
    expect(sent).toBe(1);
    const note = state.notes[0] as { data: { dayKey: string; title: string } };
    expect(note.data.dayKey).toBe("2026-W35");
    const notif = state.notifications[0] as { data: { dedupeKey: string } };
    expect(notif.data.dedupeKey).toBe("weekly:2026-W35");
    expect(state.pushes).toHaveLength(1);
    const [, , category] = state.pushes[0] as [string, unknown, string];
    expect(category).toBe("daily_briefing");
  });

  it("skips users already delivered this week (note P2002) without pushing", async () => {
    state.activeUsers = [{ userId: "u1", _count: { _all: 10 } }];
    state.tierRows = [{ shownTier: "QUEUE", _count: { _all: 10 } }];
    state.noteDupe = true;

    const sent = await sendWeeklySignalReports(NOW);
    expect(sent).toBe(0);
    expect(state.pushes).toHaveLength(0);
    expect(state.notifications).toHaveLength(0);
  });

  it("skips users whose window has no triaged mail", async () => {
    state.activeUsers = [{ userId: "u1", _count: { _all: 1 } }];
    state.tierRows = [];

    const sent = await sendWeeklySignalReports(NOW);
    expect(sent).toBe(0);
    expect(state.notes).toHaveLength(0);
  });
});

describe("PUSH mails acted on (paid-launch B2)", () => {
  it("counts this week's PUSH mails (legacy CALL included) replied to or archived, in Klorn or the provider", async () => {
    state.pushActedOn = 4;
    const stats = await collectWeeklyStats("u1", NOW);
    expect(stats.pushActedOn).toBe(4);
    const where = state.pushActedWhere[0] as Record<string, unknown>;
    expect(where).toMatchObject({
      userId: "u1",
      shownTier: { in: ["PUSH", "CALL"] },
      judgedAt: { gte: new Date(NOW.getTime() - 7 * 24 * 60 * 60_000) },
    });
    const stamps = (where.OR as Array<Record<string, unknown>>).map((c) => Object.keys(c)[0]);
    expect(stamps.sort()).toEqual(
      ["archivedAt", "providerArchivedAt", "providerRepliedAt", "repliedAt"].sort(),
    );
    // Opening, snoozing and starring do not finish a mail; a dismissal or an
    // unsubscribe is the opposite of acting on it.
    for (const stamp of ["openedAt", "snoozedAt", "starredAt", "dismissedAt", "unsubscribedAt"]) {
      expect(stamps).not.toContain(stamp);
    }
  });
});

describe("showsProValue", () => {
  const stats = (pushActedOn: number) =>
    ({
      total: 10,
      byTier: {},
      filtered: 0,
      filteredPct: 0,
      corrections: 0,
      autoActions: 0,
      pushActedOn,
    }) as never;

  it("is for a Free user with the digest on who acted on enough PUSH mail", () => {
    expect(PRO_VALUE_MIN_ACTED).toBe(3);
    expect(showsProValue(stats(3), { entitled: false, digestOn: true })).toBe(true);
    expect(showsProValue(stats(2), { entitled: false, digestOn: true })).toBe(false);
  });

  it("is never for an entitled user or one who turned the digest off", () => {
    expect(showsProValue(stats(9), { entitled: true, digestOn: true })).toBe(false);
    expect(showsProValue(stats(9), { entitled: false, digestOn: false })).toBe(false);
  });
});

describe("weekly report: language and the Free value line", () => {
  function week(pushActedOn: number) {
    state.activeUsers = [{ userId: "u1", _count: { _all: 10 } }];
    state.tierRows = [
      { shownTier: "PUSH", _count: { _all: 6 } },
      { shownTier: "QUEUE", _count: { _all: 4 } },
    ];
    state.pushActedOn = pushActedOn;
  }
  const noteContent = () => (state.notes[0] as { data: { content: string } }).data.content;
  const pushBody = () => (state.pushes[0] as [string, { body: string }])[1].body;

  it("adds the measured count and what Pro adds to a Free user's report, not to the push", async () => {
    week(4);
    state.users = [user("u1", "FREE")];
    await sendWeeklySignalReports(NOW);
    expect(noteContent()).toContain(
      "This week you replied to or archived 4 emails Klorn put in PUSH.",
    );
    expect(noteContent()).toMatch(/Pro adds reply drafts you approve and send/);
    const notif = state.notifications[0] as { data: { message: string } };
    expect(notif.data.message).toBe(noteContent());
    expect(pushBody()).not.toMatch(/Pro/);
    // No price, trial, purchase pointer or unmeasured claim: the report also
    // reaches the native app.
    expect(noteContent()).not.toMatch(/\$\d|trial|unlimited|saved|billing|upgrade/i);
  });

  it("leaves it out below the threshold, for Pro, and when the digest is off", async () => {
    for (const [acted, row] of [
      [PRO_VALUE_MIN_ACTED - 1, user("u1", "FREE")],
      [9, user("u1", "PRO")],
      [9, user("u1", "FREE", { notifyDailyBriefing: false, notificationLanguage: "en" })],
    ] as const) {
      state.notes = [];
      state.pushes = [];
      state.notifications = [];
      week(acted);
      state.users = [row];
      await sendWeeklySignalReports(NOW);
      expect(noteContent()).not.toMatch(/Pro adds/);
    }
  });

  it("writes the report in the user's notification language", async () => {
    week(3);
    state.users = [user("u1", "FREE", { notifyDailyBriefing: true, notificationLanguage: "ko" })];
    await sendWeeklySignalReports(NOW);
    const note = state.notes[0] as { data: { title: string; content: string } };
    expect(note.data.title).toBe("주간 시그널 리포트 — 2026-W35");
    expect(note.data.content).toContain("메일 10통 분류");
    expect(note.data.content).toContain("PUSH로 분류한 메일 중 3통에 답장하거나 보관하셨습니다");
    expect(pushBody()).toBe("10통 분류, 0통 걸러냄 (0%).");
  });

  it("defaults a user with no config row to the digest on, like notification-prefs", async () => {
    week(3);
    state.users = [user("u1", "FREE", null)];
    await sendWeeklySignalReports(NOW);
    expect(noteContent()).toMatch(/Pro adds/);
  });

  it("writes zh in full, with the same measured count", async () => {
    week(3);
    state.users = [user("u1", "FREE", { notifyDailyBriefing: true, notificationLanguage: "zh" })];
    await sendWeeklySignalReports(NOW);
    expect(noteContent()).toContain("已分类 10 封邮件");
    expect(noteContent()).toContain("你回复或归档了 3 封");
    expect(noteContent()).not.toMatch(/账单|升级/);
  });

  it("shows no Pro line to a user the sweep could not find (deleted mid-sweep)", async () => {
    week(9);
    state.users = [];
    await sendWeeklySignalReports(NOW);
    expect(noteContent()).not.toMatch(/Pro adds/);
  });

  it("keeps the language but shows no Pro line when the seat lookup fails", async () => {
    week(9);
    state.plansFail = true;
    state.users = [user("u1", "FREE", { notifyDailyBriefing: true, notificationLanguage: "ko" })];
    await sendWeeklySignalReports(NOW);
    expect(noteContent()).toContain("메일 10통 분류");
    expect(noteContent()).not.toMatch(/Pro에서는/);
  });

  it("still sends the plain English report when the user lookup fails", async () => {
    week(9);
    state.usersFail = true;
    expect(await sendWeeklySignalReports(NOW)).toBe(1);
    expect(noteContent()).toContain("10 emails triaged");
    expect(noteContent()).not.toMatch(/Pro adds/);
  });

  it("formats every language with the same measured numbers", async () => {
    week(5);
    const stats = await collectWeeklyStats("u1", NOW);
    for (const lang of ["en", "ko", "zh"] as const) {
      const text = formatWeeklyReport(stats, lang, { proValue: true });
      expect(text).toContain("10");
      expect(text).toContain("5");
      expect(text).toMatch(/PUSH 6/);
    }
  });
});

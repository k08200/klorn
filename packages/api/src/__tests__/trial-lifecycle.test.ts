import { beforeEach, describe, expect, it, vi } from "vitest";

type SendResult = "sent" | "skipped" | "failed" | "rejected";
type Row = {
  id: string;
  email: string;
  name: string | null;
  automationConfig: { notificationLanguage: string | null; timezone: string | null } | null;
  paddleSubscriptionId: string | null;
  subscriptionStatus: string | null;
  subscriptionRenewsAt: Date | null;
  subscriptionCancelAt: Date | null;
};

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  claims: new Set<string>(),
  findManyArgs: [] as unknown[],
  sendResults: [] as Array<SendResult | Error>,
  sends: [] as Array<{ to: string; subject: string; text: string; idempotencyKey: string }>,
}));

vi.mock("../db.js", () => ({
  prisma: {
    user: {
      findMany: vi.fn(async (args: unknown) => {
        state.findManyArgs.push(args);
        return state.rows;
      }),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          state.rows.find((r) => r.id === where.id) ?? null,
      ),
    },
    webhookEvent: {
      create: vi.fn(async ({ data }: { data: { id: string } }) => {
        if (state.claims.has(data.id)) throw Object.assign(new Error("dup"), { code: "P2002" });
        state.claims.add(data.id);
        return data;
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: string } }) => {
        state.claims.delete(where.id);
        return { count: 1 };
      }),
    },
  },
}));

vi.mock("../mail/email.js", async (importActual) => {
  const actual = await importActual<typeof import("../mail/email.js")>();
  return {
    ...actual,
    sendProLifecycleEmail: vi.fn(
      async (
        to: string,
        mail: { subject: string; text: string },
        opts: { idempotencyKey: string },
      ) => {
        state.sends.push({
          to,
          subject: mail.subject,
          text: mail.text,
          idempotencyKey: opts.idempotencyKey,
        });
        const next = state.sendResults.shift() ?? "sent";
        if (next instanceof Error) throw next;
        return next;
      },
    ),
  };
});

vi.mock("../report-db-failure.js", () => ({ logDbFailure: vi.fn(), captureDbFailure: vi.fn() }));

import {
  sendProWelcomeEmail,
  sendTrialEndingReminders,
  TRIAL_REMINDER_LEAD_MS,
} from "../billing/trial-lifecycle.js";
import { prisma } from "../db.js";
import { logDbFailure } from "../report-db-failure.js";

const NOW = new Date("2026-12-13T00:00:00.000Z");
const END = new Date("2026-12-14T12:00:00.000Z");

function trialRow(over: Partial<Row> = {}): Row {
  return {
    id: "u1",
    email: "ada@example.com",
    name: "Ada",
    automationConfig: { notificationLanguage: "en", timezone: "UTC" },
    paddleSubscriptionId: "sub_1",
    subscriptionStatus: "trialing",
    subscriptionRenewsAt: END,
    subscriptionCancelAt: null,
    ...over,
  };
}

beforeEach(() => {
  state.rows = [];
  state.claims.clear();
  state.findManyArgs = [];
  state.sendResults = [];
  state.sends = [];
});

describe("sendTrialEndingReminders", () => {
  it("asks only for renewing trials that end within the next two days", async () => {
    await sendTrialEndingReminders(NOW);
    expect(TRIAL_REMINDER_LEAD_MS).toBe(48 * 60 * 60 * 1000);
    expect(state.findManyArgs[0]).toMatchObject({
      where: {
        subscriptionStatus: "trialing",
        paddleSubscriptionId: { not: null },
        subscriptionCancelAt: null,
        subscriptionRenewsAt: { gt: NOW, lte: new Date(NOW.getTime() + TRIAL_REMINDER_LEAD_MS) },
      },
    });
  });

  it("mails a trial once, keyed by the subscription", async () => {
    state.rows = [trialRow()];
    expect(await sendTrialEndingReminders(NOW)).toEqual({ sent: 1, notSent: 0, errors: 0 });
    expect(state.sends).toHaveLength(1);
    expect(state.sends[0]).toMatchObject({
      to: "ada@example.com",
      idempotencyKey: "trial-ending/sub_1",
    });
    expect(state.claims.has("trial-ending:sub_1")).toBe(true);

    expect(await sendTrialEndingReminders(NOW)).toEqual({ sent: 0, notSent: 0, errors: 0 });
    expect(state.sends).toHaveLength(1);
  });

  it("writes in the user's notification language", async () => {
    state.rows = [
      trialRow({ automationConfig: { notificationLanguage: "ko", timezone: "Asia/Seoul" } }),
    ];
    await sendTrialEndingReminders(NOW);
    expect(state.sends[0].subject).toContain("Klorn Pro 무료 체험이");
    expect(state.sends[0].text).toContain("2026년 12월 14일");
  });

  it.each([
    "failed",
    "skipped",
  ] as const)("releases the claim after a %s send so the next sweep retries", async (result) => {
    state.rows = [trialRow()];
    state.sendResults = [result];
    expect(await sendTrialEndingReminders(NOW)).toEqual({ sent: 0, notSent: 1, errors: 0 });
    expect(state.claims.has("trial-ending:sub_1")).toBe(false);

    await sendTrialEndingReminders(NOW);
    expect(state.sends).toHaveLength(2);
    expect(state.sends[1].idempotencyKey).toBe("trial-ending/sub_1");
  });

  it("keeps the claim after a rejected address (Resend would refuse it again)", async () => {
    state.rows = [trialRow()];
    state.sendResults = ["rejected"];
    await sendTrialEndingReminders(NOW);
    expect(state.claims.has("trial-ending:sub_1")).toBe(true);
  });

  it("reports a claim it could not give back, without masking the send result", async () => {
    state.rows = [trialRow()];
    state.sendResults = ["failed"];
    vi.mocked(prisma.webhookEvent.deleteMany).mockRejectedValueOnce(new Error("db down"));
    expect(await sendTrialEndingReminders(NOW)).toEqual({ sent: 0, notSent: 1, errors: 0 });
    expect(vi.mocked(logDbFailure)).toHaveBeenCalledWith(
      "[BILLING] trial-ending claim release failed",
      expect.any(Error),
      { ids: { userId: "u1" } },
    );
  });

  it("goes on to the next trial when one send throws, and releases that claim", async () => {
    state.rows = [
      trialRow(),
      trialRow({ id: "u2", email: "bo@example.com", paddleSubscriptionId: "sub_2" }),
    ];
    state.sendResults = [new Error("boom"), "sent"];
    expect(await sendTrialEndingReminders(NOW)).toEqual({ sent: 1, notSent: 0, errors: 1 });
    expect(state.claims.has("trial-ending:sub_1")).toBe(false);
    expect(state.claims.has("trial-ending:sub_2")).toBe(true);
  });
});

describe("sendProWelcomeEmail", () => {
  it("names the trial end it is given (from the activating event)", async () => {
    // The stored row has no dates yet (an out-of-order event left it alone):
    // the mail still names the end the event carried.
    state.rows = [trialRow({ subscriptionStatus: null, subscriptionRenewsAt: null })];
    expect(await sendProWelcomeEmail("u1", "sub_1", END)).toBe("sent");
    expect(state.sends[0]).toMatchObject({
      subject: "Klorn Pro is on",
      idempotencyKey: "welcome-pro/sub_1",
    });
    expect(state.sends[0].text).toContain("December 14, 2026");
  });

  it("leaves the trial out for a subscription that starts paid", async () => {
    state.rows = [trialRow({ subscriptionStatus: "active" })];
    await sendProWelcomeEmail("u1", "sub_1", null);
    expect(state.sends[0].text).not.toMatch(/trial/i);
  });

  it("sends nothing for a user that no longer exists", async () => {
    expect(await sendProWelcomeEmail("gone", "sub_1", END)).toBe("noUser");
    expect(state.sends).toHaveLength(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// After a user's daily calls were used up, every sync tick tried every waiting
// mail again: thousands of refused calls and log lines a day (2026-12-30).

interface Mail {
  id: string;
  receivedAt: Date;
  summary: string | null;
}
let mails: Mail[] = [];
/** How often the text of any mail was asked for. */
let textReads = 0;
vi.mock("../db.js", () => {
  const prisma = {
    user: { findUnique: vi.fn(async () => null) },
    linkedInboxAccount: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    senderLabel: { findMany: vi.fn(async () => []) },
    emailMessage: {
      findMany: vi.fn(
        async ({
          take,
          where,
          select,
        }: {
          take?: number;
          where: { id?: { in: string[] } };
          select: { body?: boolean };
        }) => {
          if (select.body) textReads += 1;
          return mails
            .filter((mail) => mail.summary === null && (where.id?.in.includes(mail.id) ?? true))
            .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime())
            .slice(0, take)
            .map((mail) => ({
              ...mail,
              from: "a@example.com",
              subject: mail.id,
              ...(select.body ? { body: "Hello" } : {}),
              labels: [],
              priority: "NORMAL",
              updatedAt: mail.receivedAt,
            }));
        },
      ),
      update: vi.fn(async ({ where }: { where: { id: string } }) => {
        const mail = mails.find(({ id }) => id === where.id);
        if (mail) mail.summary = "done";
        order.push(where.id);
      }),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../providers/index.js", () => ({ getProviderChain: vi.fn(() => [{ name: "env" }]) }));
const call = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", () => ({ createCompletion: call, MODEL: "test-model" }));
vi.mock("../resolve-user-email.js", () => ({ resolveUserEmail: vi.fn(async () => "me@x.com") }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { UserRateLimitedError } from "../billing/quota-limiter.js";
import { COST_CAP_PAUSE_MS, summarizeUnsummarizedEmails } from "../mail/email-summarize.js";

const MINUTE = 60_000;
const NOON = Date.parse("2026-12-30T12:00:00Z");
const MIDNIGHT = Date.parse("2026-12-31T00:00:00Z");
const answer = { choices: [{ message: { content: '{"summary":"s"}' } }] };
const order: string[] = [];
let user = 0;
let userId = "";
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

const add = (id: string, at: number) => mails.push({ id, receivedAt: new Date(at), summary: null });
/** One sync tick a minute, as the scheduler does. */
async function ticks(count: number, id = userId) {
  for (let i = 0; i < count; i++) {
    await summarizeUnsummarizedEmails(id, 10).catch(() => 0);
    vi.setSystemTime(Date.now() + MINUTE);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  userId = `u${++user}`;
  mails = [];
  textReads = 0;
  order.length = 0;
  call.mockReset();
  for (let i = 0; i < 10; i++) add(`m${i}`, NOON - (10 - i) * MINUTE);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("summaries after the day's allowance is used up", () => {
  it("tries once, not on every tick, and catches up newest first after the reset", async () => {
    call.mockImplementation(async () => {
      if (Date.now() < MIDNIGHT) {
        throw new UserRateLimitedError("daily", MIDNIGHT - Date.now(), "background");
      }
      return answer;
    });

    await ticks(719);
    expect(call).toHaveBeenCalledTimes(1); // was 7,190: ten mails, 719 ticks
    expect(warn.mock.calls.length + error.mock.calls.length).toBe(1);

    add("late", Date.now());
    vi.setSystemTime(MIDNIGHT);
    await ticks(2);
    expect(order).toEqual(["late", "m9", "m8", "m7", "m6", "m5", "m4", "m3", "m2", "m1", "m0"]);
  });

  it("looks again every half hour when the money is spent", async () => {
    const spent = Object.assign(new Error("cap"), { name: "DailyCostCapExceededError" });
    call.mockRejectedValue(spent);
    await expect(summarizeUnsummarizedEmails(userId)).rejects.toBe(spent);

    vi.setSystemTime(NOON + MINUTE);
    await ticks(120);
    expect(COST_CAP_PAUSE_MS).toBe(30 * MINUTE);
    expect(call).toHaveBeenCalledTimes(5);
  });

  it("asks for the text of unchanged mail once, however often its summary fails", async () => {
    call.mockRejectedValue(new Error("not now"));
    await ticks(5);
    expect(call).toHaveBeenCalledTimes(50);
    expect(textReads).toBe(1);
  });

  it("holds back neither another user nor a summary the user asks for", async () => {
    call.mockRejectedValueOnce(new UserRateLimitedError("daily", MIDNIGHT - NOON, "background"));
    call.mockResolvedValue(answer);
    await ticks(1);
    expect(order).toEqual([]);

    expect(await summarizeUnsummarizedEmails(userId, 1, { asked: true })).toBe(1);
    expect(await summarizeUnsummarizedEmails(`${userId}-other`, 1)).toBe(1);
  });

  it("a mail that fails for itself does not stop the others", async () => {
    call.mockRejectedValueOnce(new Error("bad answer")).mockResolvedValue(answer);
    await ticks(1);
    expect(order).toHaveLength(9);
  });
});

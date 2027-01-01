import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * When the model read runs and what is remembered of it: after mail sorting,
 * within its own cap and never out of sorting's, once per mail across restarts.
 */

interface Stored {
  userId: string;
  event: string;
  meta: Record<string, unknown>;
  createdAt: Date;
}
const mocks = vi.hoisted(() => ({
  stored: [] as Stored[],
  findEvents: vi.fn(),
  load: vi.fn(() => ({ active: 0, waiting: 0, maxConcurrent: 2 })),
  usage: vi.fn(),
  allowsWork: vi.fn(async (..._args: unknown[]) => true),
  allowsWrite: vi.fn(async () => true),
  money: vi.fn(async () => true),
}));

vi.mock("../privacy/account-write-check.js", () => ({
  accountAllowsWork: mocks.allowsWork,
  writeUnlessWiped: async (
    _userId: string,
    _since: Date,
    write: (tx: unknown) => Promise<unknown>,
  ) => {
    if (!(await mocks.allowsWrite())) return false;
    const { prisma } = await import("../db.js");
    await write(prisma);
    return true;
  },
}));
vi.mock("../db.js", () => ({
  prisma: {
    analyticsEvent: {
      findMany: mocks.findEvents,
      create: async ({ data }: { data: Omit<Stored, "createdAt"> }) => {
        mocks.stored.push({ ...data, createdAt: new Date() });
      },
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: vi.fn(async () => ({})) }));
vi.mock("../llm/background-pacer.js", () => ({ backgroundLlmPacer: { load: mocks.load } }));
vi.mock("../mail/quote-request-read-room.js", () => ({ moneyForRead: mocks.money }));
vi.mock("../billing/quota-limiter.js", () => ({ getUserUsage: mocks.usage }));

import {
  BUSY_RETRY_MS,
  forgetModelReads,
  loadModelReads,
  MAX_READS_PER_DAY,
  MODEL_READ_EVENT,
  modelReadRequestIds,
  modelReadSettled,
  modelReadsWanted,
  queueModelReads,
  READS_KEPT_FOR_NEW,
  readCustomerRequestFor,
  resetQuoteRequestModelReads,
  SEARCH_EVERY_MS,
} from "../mail/quote-request-model-queue.js";
import { QUOTE_REQUEST_MODEL_READ_FLAG as FLAG } from "../mail/quote-request-model-read.js";

const USER = "user";
const ASK = "What would sensible look like from your end?";
const mail = (id: string) => ({
  id,
  from: "Pat <pat@example.com>",
  subject: "Fence replacement",
  body: `The side fence blew over.\n\n${ASK} Thanks, Pat`,
  snippet: null,
});
const yes = `{"sender": "customer", "request": true, "sentence": "${ASK}"}`;
const no = '{"sender": "other", "request": false, "sentence": ""}';
const model = (content: string) =>
  vi.fn(async (..._args: unknown[]) => ({ choices: [{ message: { content } }] }));
const start = async (complete: unknown, user = USER) => {
  resetQuoteRequestModelReads(complete as never);
  await loadModelReads(user);
};
const readMail = (id: string, user: string | undefined = USER) =>
  readCustomerRequestFor(mail(id), new Date("2026-12-07T17:00:00Z"), "UTC", true, user);
const used = (backgroundDailyUsed: number, rpmUsed = 0) => ({
  backgroundDailyUsed,
  backgroundDailyCap: 200,
  rpmUsed,
  rpmCap: 20,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => mail(`m${i}`));

beforeEach(() => {
  vi.stubEnv(FLAG, "true");
  mocks.stored.length = 0;
  mocks.load.mockReturnValue({ active: 0, waiting: 0, maxConcurrent: 2 });
  mocks.usage.mockReturnValue(used(0));
  mocks.money.mockReset().mockResolvedValue(true);
  mocks.allowsWork.mockReset().mockResolvedValue(true);
  mocks.allowsWrite.mockReset().mockResolvedValue(true);
  mocks.findEvents
    .mockReset()
    .mockImplementation(async ({ where }) =>
      mocks.stored
        .filter((row) => row.userId === where.userId && row.event === where.event)
        .toReversed(),
    );
});
afterEach(() => {
  resetQuoteRequestModelReads();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the quote-request model read", () => {
  it("lists a mail once the model said yes, with the mail's own sentence", async () => {
    const complete = model(yes);
    await start(complete);
    queueModelReads(USER, [mail("m1")]);
    expect(readMail("m1")).toBeNull();
    await vi.waitFor(() => expect(modelReadRequestIds(USER)).toEqual(["m1"]));
    expect(readMail("m1")).toEqual({ kind: "undated", reason: ASK, byModel: true });
    // Takes a free slot or none, never a place in line with mail sorting.
    expect(complete.mock.calls[0]?.[1]).toMatchObject({
      priority: "background",
      noWait: true,
      userId: USER,
    });
  });

  it("remembers answers across a restart, and stores no mail text", async () => {
    await start(model(yes));
    queueModelReads(USER, [mail("m1")]);
    await vi.waitFor(() => expect(mocks.stored).toHaveLength(1));
    expect(mocks.stored[0]).toMatchObject({ userId: USER, event: MODEL_READ_EVENT });
    expect(Object.keys(mocks.stored[0]?.meta ?? {}).sort()).toEqual(
      ["at", "emailId", "length", "request", "v"].sort(),
    );
    expect(JSON.stringify(mocks.stored)).not.toMatch(/fence|sensible|pat@/i);

    const after = model(no);
    await start(after);
    expect(readMail("m1")).toEqual({ kind: "undated", reason: ASK, byModel: true });
    queueModelReads(USER, [mail("m1")]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(after).not.toHaveBeenCalled();
  });

  it("keeps a lost answer apart from a no", async () => {
    await start(model("no JSON at all"));
    queueModelReads(USER, [mail("lost")]);
    await vi.waitFor(() => expect(mocks.stored).toHaveLength(1));
    expect(mocks.stored[0]?.meta).toMatchObject({ request: false, unreadable: true });
    await start(model(no));
    queueModelReads(USER, [mail("no")]);
    await vi.waitFor(() => expect(mocks.stored).toHaveLength(2));
    expect(mocks.stored[1]?.meta).toMatchObject({ request: false });
    expect(mocks.stored[1]?.meta).not.toHaveProperty("unreadable");
  });

  it("asks again after the model or the prompt changed", async () => {
    await start(model(yes));
    queueModelReads(USER, [mail("m1")]);
    await vi.waitFor(() => expect(mocks.stored).toHaveLength(1));
    vi.stubEnv("QUOTE_REQUEST_MODEL_READ_MODEL", "another-model");
    await start(model(no));
    expect(readMail("m1")).toBeNull();
  });

  it("waits while mail sorting uses or waits for the pacer", async () => {
    vi.useFakeTimers();
    const complete = model(no);
    await start(complete);
    mocks.load.mockReturnValue({ active: 1, waiting: 0, maxConcurrent: 2 });
    queueModelReads(USER, [mail("m1")]);
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * 3);
    mocks.load.mockReturnValue({ active: 0, waiting: 1, maxConcurrent: 2 });
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * 3);
    expect(complete).not.toHaveBeenCalled();
    mocks.load.mockReturnValue({ active: 0, waiting: 0, maxConcurrent: 2 });
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("keeps a mail's place when the slot is taken first, without spending the day's room", async () => {
    vi.useFakeTimers();
    let busy = true;
    const complete = vi.fn(async () => {
      if (busy) throw Object.assign(new Error("busy"), { name: "PacerBusyError" });
      return { choices: [{ message: { content: yes } }] };
    });
    await start(complete);
    queueModelReads(USER, [mail("m1")]);
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * 2);
    expect(readMail("m1")).toBeNull();
    busy = false;
    await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS);
    expect(readMail("m1")).toMatchObject({ byModel: true });
    vi.setSystemTime(Date.now() + 120_000);
    expect(modelReadsWanted(USER).all).toBe(MAX_READS_PER_DAY - 1);
  });

  it("runs one read at a time", async () => {
    let now = 0;
    let most = 0;
    const complete = vi.fn(async () => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 1));
      now -= 1;
      return { choices: [{ message: { content: no } }] };
    });
    await start(complete);
    await loadModelReads("second");
    queueModelReads(USER, many(5));
    queueModelReads("second", many(5));
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(10));
    expect(most).toBe(1);
  });

  it("goes on when sorting has used the whole shared count, and is left out of it", async () => {
    const complete = model(no);
    mocks.usage.mockReturnValue(used(200));
    await start(complete);
    queueModelReads(USER, many(3));
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(3));
    for (const [, options] of complete.mock.calls) {
      expect(options).toMatchObject({ ownDailyLimit: true, noWait: true, priority: "background" });
      expect(options).not.toHaveProperty("reserved");
    }
  });

  it("makes no call, and rests, when the money is needed for sorting", async () => {
    const complete = model(yes);
    mocks.money.mockResolvedValue(false);
    await start(complete);
    queueModelReads(USER, many(3));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.money).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    expect(modelReadsWanted(USER).all).toBe(0);
    // The mail is not blamed: it is looked for again after the rest.
    expect(modelReadSettled(USER, "m0")).toBe(false);
  });

  it("leaves half of the user's per-minute window alone", async () => {
    const complete = model(no);
    mocks.usage.mockReturnValue(used(0, 10));
    await start(complete);
    queueModelReads(USER, [mail("m1")]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(complete).not.toHaveBeenCalled();
  });

  it("has a daily cap that a restart does not reset", async () => {
    const complete = model(no);
    await start(complete);
    queueModelReads(USER, many(MAX_READS_PER_DAY + 20));
    await vi.waitFor(() => expect(mocks.stored).toHaveLength(MAX_READS_PER_DAY));
    expect(complete).toHaveBeenCalledTimes(MAX_READS_PER_DAY);
    expect(MAX_READS_PER_DAY).toBeLessThanOrEqual(150);

    const after = model(no);
    await start(after);
    expect(modelReadsWanted(USER).all).toBe(0);
    queueModelReads(USER, [mail("one-more")]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(after).not.toHaveBeenCalled();
  });

  it("lists nothing on failed calls and rests after two in a row", async () => {
    const complete = vi.fn(async () => {
      throw new Error("provider down");
    });
    await start(complete);
    queueModelReads(USER, many(5));
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(complete).toHaveBeenCalledTimes(2);
    expect(readMail("m0")).toBeNull();
    expect(modelReadsWanted(USER).all).toBe(0);
    expect(mocks.stored).toHaveLength(0);
  });

  it("reads on past a mail whose call fails, and passes it over for the day the second time", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-07T10:00:00Z") });
    const complete = vi.fn(async (params: { messages: Array<{ content: unknown }> }) => {
      if (String(params.messages[1]?.content).includes("Bad")) throw new Error("400");
      return { choices: [{ message: { content: yes } }] };
    });
    await start(complete);
    const bad = { ...mail("bad"), subject: "Bad" };
    /** One search: what Today would hand over, the bad mail first. */
    const search = async (...ids: string[]) => {
      expect(modelReadsWanted(USER).all).toBeGreaterThan(0);
      queueModelReads(
        USER,
        [bad, ...ids.map(mail)].filter(({ id }) => !modelReadSettled(USER, id)),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      vi.setSystemTime(Date.now() + SEARCH_EVERY_MS);
    };
    await search("good");
    expect(modelReadRequestIds(USER)).toEqual(["good"]);
    expect(modelReadSettled(USER, "bad")).toBe(false);
    await search("better");
    expect(modelReadRequestIds(USER)).toEqual(["better", "good"]);
    expect(modelReadSettled(USER, "bad")).toBe(true);
    await search();
    expect(complete).toHaveBeenCalledTimes(4);
    // Tried again the next day.
    vi.setSystemTime(new Date("2026-12-08T00:01:00Z"));
    expect(modelReadsWanted(USER).all).toBe(MAX_READS_PER_DAY);
    expect(modelReadSettled(USER, "bad")).toBe(false);
  });

  it("catches up the next day on a mailbox first opened late in a busy day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-07T22:00:00Z") });
    const complete = model(yes);
    await start(complete);
    const backlog = many(MAX_READS_PER_DAY + 40);
    /** One Today load: hands over what is still unread, newest first, as the search does. */
    const load = async () => {
      vi.setSystemTime(Date.now() + SEARCH_EVERY_MS);
      const room = modelReadsWanted(USER).all;
      const before = complete.mock.calls.length;
      const unread = backlog.filter(({ id }) => !modelReadSettled(USER, id)).slice(0, room);
      queueModelReads(USER, unread);
      await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(before + unread.length));
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await load();
    expect(modelReadRequestIds(USER)).toHaveLength(MAX_READS_PER_DAY);
    await load();
    expect(complete).toHaveBeenCalledTimes(MAX_READS_PER_DAY);

    vi.setSystemTime(new Date("2026-12-08T08:00:00Z"));
    await load();
    expect(modelReadRequestIds(USER)).toHaveLength(backlog.length);
    expect(complete).toHaveBeenCalledTimes(backlog.length);
  });

  it("logs why nothing is read, and nothing of the mail or the user", async () => {
    const lines: string[] = [];
    const keep = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    const spies = (["log", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(keep),
    );
    const failing = (name: string) =>
      vi.fn(async () => {
        throw Object.assign(new Error(`${ASK} pat@example.com`), { name, status: 429 });
      });
    try {
      await start(failing("RateLimitError"));
      queueModelReads(USER, [mail("m1")]);
      await vi.waitFor(() => expect(lines).toHaveLength(1));
      await start(failing("DailyCostCapExceededError"));
      queueModelReads(USER, [mail("m1")]);
      await vi.waitFor(() => expect(lines).toHaveLength(2));
      mocks.money.mockResolvedValueOnce(false);
      await start(model(yes));
      queueModelReads(USER, many(3));
      await vi.waitFor(() => expect(lines).toHaveLength(3));
      mocks.money.mockRejectedValueOnce(new Error("no database"));
      await start(model(yes));
      queueModelReads(USER, many(3));
      await vi.waitFor(() => expect(lines).toHaveLength(4));
      // A read that works, and a pacer slot taken first, say nothing.
      await start(failing("PacerBusyError"));
      queueModelReads(USER, [mail("m2")]);
      await start(model(yes));
      queueModelReads(USER, [mail("m3")]);
      await vi.waitFor(() => expect(readMail("m3")).not.toBeNull());
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain("[quote-request-read] call failed: RateLimitError 429");
    expect(lines[1]).toContain("paused, allowance spent: DailyCostCapExceededError");
    expect(lines[2]).toContain("paused: the money left today is kept for mail sorting");
    expect(lines[3]).toContain("paused, failed before the call");
    for (const secret of [ASK, "pat@example.com", "Fence", USER, "m1"]) {
      for (const line of lines)
        expect(line.replace("quote-request-read", "")).not.toContain(secret);
    }
  });

  it("does not hold a spent allowance against the mail", async () => {
    const complete = vi.fn(async () => {
      throw Object.assign(new Error("cap"), { name: "DailyCostCapExceededError" });
    });
    await start(complete);
    for (let i = 1; i <= 3; i++) {
      queueModelReads(USER, [mail("m1")]);
      await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(i));
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(modelReadSettled(USER, "m1")).toBe(false);
  });

  it("does nothing for a user outside the cohort, not even a query", async () => {
    vi.stubEnv(FLAG, "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", USER);
    const complete = model(yes);
    await start(complete, "other");
    queueModelReads("other", [mail("m1")]);
    expect(modelReadsWanted("other").all).toBe(0);
    expect(mocks.findEvents).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(readMail("m1", "other")).toBeNull();
  });

  it("stops using answers the moment the flag closes", async () => {
    await start(model(yes));
    queueModelReads(USER, [mail("m1")]);
    await vi.waitFor(() => expect(readMail("m1")).not.toBeNull());
    vi.stubEnv(FLAG, "");
    expect(readMail("m1")).toBeNull();
    expect(modelReadRequestIds(USER)).toEqual([]);
  });

  it("reads nothing more once the user's data is wiped, and keeps nothing of a read under way", async () => {
    let answer: (content: string) => void = () => undefined;
    const complete = vi.fn(
      () =>
        new Promise((resolve) => {
          answer = (content) => resolve({ choices: [{ message: { content } }] });
        }),
    );
    await start(complete);
    queueModelReads(USER, many(5));
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    forgetModelReads(USER);
    answer(yes);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(mocks.stored).toHaveLength(0);
    await loadModelReads(USER);
    expect(modelReadRequestIds(USER)).toEqual([]);
  });

  it("asks the database before each read, for a wipe another instance served", async () => {
    const complete = model(yes);
    await start(complete);
    mocks.allowsWork.mockResolvedValueOnce(true).mockResolvedValue(false);
    queueModelReads(USER, many(5));
    await vi.waitFor(() => expect(mocks.allowsWork).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(mocks.allowsWork).toHaveBeenCalledTimes(2);
    expect(modelReadRequestIds(USER)).toEqual([]);
  });

  it("forgets the user when the write finds a wipe", async () => {
    mocks.allowsWrite.mockResolvedValue(false);
    const complete = model(yes);
    await start(complete);
    queueModelReads(USER, many(5));
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(complete).toHaveBeenCalledTimes(1);
    expect(mocks.stored).toHaveLength(0);
    expect(modelReadRequestIds(USER)).toEqual([]);
  });

  it("starts no read while the remembered answers cannot be loaded", async () => {
    mocks.findEvents.mockRejectedValueOnce(new Error("db down"));
    const complete = model(yes);
    await start(complete);
    queueModelReads(USER, [mail("m1")]);
    expect(modelReadsWanted(USER).all).toBe(0);
    expect(complete).not.toHaveBeenCalled();
    await loadModelReads(USER);
    expect(modelReadsWanted(USER).all).toBe(MAX_READS_PER_DAY);
  });
});

describe("the part of the day kept for new mail", () => {
  const NOW = new Date("2026-12-07T15:00:00Z");
  const HOUR = 3_600_000;
  const OLD_ROOM = MAX_READS_PER_DAY - READS_KEPT_FOR_NEW;
  const from = (prefix: string, n: number, ageHours: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...mail(`${prefix}${i}`),
      receivedAt: new Date(Date.now() - ageHours * HOUR),
    }));
  const read = async (complete: { mock: { calls: unknown[] } }, calls: number) => {
    await vi.waitFor(() => expect(complete.mock.calls).toHaveLength(calls));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(complete.mock.calls).toHaveLength(calls);
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });

  it("leaves room for a request that comes after a mailbox full of old mail", async () => {
    const complete = model(yes);
    await start(complete);
    expect(modelReadsWanted(USER)).toEqual({ all: MAX_READS_PER_DAY, old: OLD_ROOM });
    queueModelReads(USER, from("old", MAX_READS_PER_DAY, 48));
    await read(complete, OLD_ROOM);

    vi.setSystemTime(Date.now() + SEARCH_EVERY_MS);
    expect(modelReadsWanted(USER)).toEqual({ all: READS_KEPT_FOR_NEW, old: 0 });
    queueModelReads(USER, from("new", 1, 0));
    await read(complete, OLD_ROOM + 1);
    expect(modelReadRequestIds(USER)[0]).toBe("new0");
  });

  it("reads a new mail before the old ones that wait already", async () => {
    let free = () => {};
    const first = new Promise<void>((resolve) => {
      free = resolve;
    });
    const complete = vi.fn(async (..._args: unknown[]) => {
      if (complete.mock.calls.length === 1) await first;
      return { choices: [{ message: { content: yes } }] };
    });
    await start(complete);
    queueModelReads(USER, from("old", 5, 48));
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    vi.setSystemTime(Date.now() + SEARCH_EVERY_MS);
    // Only new ones are looked for while mails wait.
    expect(modelReadsWanted(USER)).toEqual({ all: MAX_READS_PER_DAY - 6, old: 0 });
    queueModelReads(USER, from("new", 1, 0));
    free();
    await read(complete, 6);
    expect(modelReadRequestIds(USER).toReversed().slice(0, 2)).toEqual(["old0", "new0"]);
  });

  it("lets new mail use what older mail left", async () => {
    const complete = model(no);
    await start(complete);
    queueModelReads(USER, from("new", MAX_READS_PER_DAY, 1));
    await read(complete, MAX_READS_PER_DAY);
  });

  it("gives the rest to older mail in the last hour of the day", async () => {
    const complete = model(no);
    await start(complete);
    queueModelReads(USER, from("old", MAX_READS_PER_DAY, 48));
    await read(complete, OLD_ROOM);
    vi.setSystemTime(new Date("2026-12-07T23:00:00Z"));
    expect(modelReadsWanted(USER)).toEqual({ all: READS_KEPT_FOR_NEW, old: READS_KEPT_FOR_NEW });
    queueModelReads(USER, from("rest", READS_KEPT_FOR_NEW + 5, 48));
    await read(complete, MAX_READS_PER_DAY);
  });

  it("knows after a restart how many old ones were read, and says no more of them", async () => {
    await start(model(no));
    queueModelReads(USER, [...from("old", 3, 48), ...from("new", 2, 1)]);
    await vi.waitFor(() => expect(mocks.stored).toHaveLength(5));
    expect(mocks.stored.filter(({ meta }) => meta.old === true)).toHaveLength(3);
    expect(JSON.stringify(mocks.stored)).not.toContain("receivedAt");
    await start(model(no));
    expect(modelReadsWanted(USER)).toEqual({ all: MAX_READS_PER_DAY - 5, old: OLD_ROOM - 3 });
  });
});

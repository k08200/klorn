/**
 * V3_FACTS_ALL_MAIL: v3 facts extraction on every new mail. The runner queues
 * instead of skipping, yields every pacer slot to the v2 judge, keeps its own
 * budget, and logs every skip with its reason.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserUsageSnapshot } from "../billing/quota-limiter.js";
import {
  callCountOk,
  createFactsAllMailRunner,
  deferDelayMs,
  type FactsAllMailDeps,
  type FactsAllMailSettings,
  headroomOk,
  inFlightLimit,
  rpmOk,
  SWEEP_BATCH,
  shadowMailFromRow,
} from "../judge/v3/facts-all-mail.js";
import {
  isV3FactsAllMailEnabled,
  startFactsAllMailSweep,
  v3FactsAllMailMode,
} from "../judge/v3/facts-all-mail-flag.js";
import type { ShadowMail } from "../judge/v3/shadow.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const NOW = new Date("2026-12-16T09:00:00Z");

function mail(id: string, over: Partial<ShadowMail> = {}): ShadowMail {
  return {
    emailId: id,
    threadId: `t-${id}`,
    from: "Sarah <sarah@partner.io>",
    to: "me@acme.com",
    cc: null,
    subject: "Contract",
    snippet: "Could you confirm by Friday?",
    body: "Could you confirm by Friday?",
    labels: ["INBOX"],
    receivedAt: new Date(NOW.getTime() - 60_000),
    hasListUnsubscribe: false,
    listId: null,
    precedence: null,
    autoSubmitted: null,
    dateHeader: null,
    hasCalendarInvite: null,
    senderAuthenticated: true,
    ...over,
  };
}

const settings: FactsAllMailSettings = {
  maxInFlight: 1,
  queueMax: 10,
  userDailyMax: 300,
  userDailyUsd: 0.3,
  globalDailyUsd: 5,
  callShare: 0.5,
  maxAgeMs: 72 * 3600_000,
  maxWaitMs: 30 * 60_000,
  sweepIntervalMs: 10 * 60_000,
  globalReserveCents: 500,
  floorCents: 25,
};

function usage(over: Partial<UserUsageSnapshot> = {}): UserUsageSnapshot {
  return {
    rpmUsed: 0,
    rpmCap: 12,
    dailyUsed: 10,
    dailyCap: 500,
    foregroundDailyUsed: 0,
    foregroundDailyCap: 300,
    backgroundDailyUsed: 10,
    backgroundDailyCap: 200,
    ...over,
  };
}

interface Harness {
  deps: FactsAllMailDeps;
  clock: { now: number };
  timers: Array<{ fn: () => void; ms: number }>;
  logs: string[];
  stored: string[];
  load: { active: number; waiting: number; maxConcurrent: number };
  /** Fires the pending timers after moving the clock past them. */
  fireTimers(): void;
}

function harness(over: Partial<FactsAllMailDeps> = {}): Harness {
  const clock = { now: NOW.getTime() };
  const timers: Harness["timers"] = [];
  const logs: string[] = [];
  const stored: string[] = [];
  const load = { active: 0, waiting: 0, maxConcurrent: 2 };
  const deps: FactsAllMailDeps = {
    now: () => new Date(clock.now),
    enabled: vi.fn(() => true),
    policyLive: vi.fn(() => false),
    hasFacts: vi.fn(async () => false),
    spentToday: vi.fn(async () => ({ count: 0, usd: 0 })),
    globalSpentTodayUsd: vi.fn(async () => 0),
    costGates: vi.fn(async () => ({
      user: { allowed: true, remainingCents: 90, capCents: 100 },
      global: { allowed: true, remainingCents: 4000 },
    })),
    usage: vi.fn(() => usage()),
    pacerLoad: () => load,
    credentials: vi.fn(async () => undefined),
    extractAndStore: vi.fn((job) => {
      stored.push(job.mail.emailId);
      return Promise.resolve();
    }),
    recentUnextracted: vi.fn(async () => []),
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
    },
    log: (line) => {
      logs.push(line);
    },
    report: vi.fn(),
    ...over,
  };
  return {
    deps,
    clock,
    timers,
    logs,
    stored,
    load,
    fireTimers() {
      const due = timers.splice(0);
      const longest = Math.max(0, ...due.map((t) => t.ms));
      clock.now += longest;
      for (const t of due) t.fn();
    },
  };
}

const skipLogs = (h: Harness) => h.logs.filter((l) => l.includes("skipped:"));

describe("V3_FACTS_ALL_MAIL flag", () => {
  const prev = { flag: process.env.V3_FACTS_ALL_MAIL, cohort: process.env.ROLLOUT_COHORT_USER_IDS };
  afterEach(() => {
    if (prev.flag === undefined) delete process.env.V3_FACTS_ALL_MAIL;
    else process.env.V3_FACTS_ALL_MAIL = prev.flag;
    if (prev.cohort === undefined) delete process.env.ROLLOUT_COHORT_USER_IDS;
    else process.env.ROLLOUT_COHORT_USER_IDS = prev.cohort;
  });

  it("is off by default", () => {
    delete process.env.V3_FACTS_ALL_MAIL;
    expect(v3FactsAllMailMode()).toBe("off");
    expect(isV3FactsAllMailEnabled("u1")).toBe(false);
  });

  it("'true' opens it to every user", () => {
    process.env.V3_FACTS_ALL_MAIL = "true";
    expect(isV3FactsAllMailEnabled("u1")).toBe(true);
    expect(isV3FactsAllMailEnabled("anyone")).toBe(true);
  });

  it("'cohort' opens it to the rollout cohort only", () => {
    process.env.V3_FACTS_ALL_MAIL = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "founder, u2";
    expect(isV3FactsAllMailEnabled("founder")).toBe(true);
    expect(isV3FactsAllMailEnabled("u3")).toBe(false);
  });

  it("the scheduler's sweep starter does nothing (no module load, no query) while off", async () => {
    delete process.env.V3_FACTS_ALL_MAIL;
    await expect(startFactsAllMailSweep("u1")).resolves.toBeUndefined();
  });

  it("the admin flags report shows it: off by default, on for true and cohort", () => {
    const on = (v?: string) =>
      collectFeatureFlags((v === undefined ? {} : { V3_FACTS_ALL_MAIL: v }) as NodeJS.ProcessEnv)
        .dynamic.V3_FACTS_ALL_MAIL;
    expect(on()).toBe(false);
    expect(on("true")).toBe(true);
    expect(on("cohort")).toBe(true);
    expect(on("off")).toBe(false);
  });
});

describe("pure gates", () => {
  it("never takes the pacer's last slot", () => {
    expect(inFlightLimit(4, { active: 0, waiting: 0, maxConcurrent: 2 })).toBe(1);
    expect(inFlightLimit(2, { active: 0, waiting: 0, maxConcurrent: 4 })).toBe(2);
    // A one-slot pacer still lets one extraction through when nobody waits.
    expect(inFlightLimit(1, { active: 0, waiting: 0, maxConcurrent: 1 })).toBe(1);
  });

  it("keeps the judge's share of the call count and RPM", () => {
    expect(callCountOk(usage({ backgroundDailyUsed: 99 }), 0.5)).toBe(true);
    expect(callCountOk(usage({ backgroundDailyUsed: 100 }), 0.5)).toBe(false);
    expect(rpmOk(usage({ rpmUsed: 5 }), 0.5)).toBe(true);
    expect(rpmOk(usage({ rpmUsed: 6 }), 0.5)).toBe(false);
  });

  it("keeps the user's floor, at most half of a small cap", () => {
    expect(headroomOk({ allowed: true, remainingCents: 30, capCents: 100 }, 25)).toBe(true);
    expect(headroomOk({ allowed: true, remainingCents: 20, capCents: 100 }, 25)).toBe(false);
    // A 10¢ free cap: the floor is 5¢, so extraction is not shut out entirely.
    expect(headroomOk({ allowed: true, remainingCents: 6, capCents: 10 }, 25)).toBe(true);
    expect(headroomOk({ allowed: true, remainingCents: 4, capCents: 10 }, 25)).toBe(false);
    expect(headroomOk({ allowed: false, remainingCents: 90, capCents: 100 }, 25)).toBe(false);
    expect(headroomOk({ allowed: true, remainingCents: 0, capCents: 0 }, 25)).toBe(true);
  });

  it("backs off exponentially up to a minute", () => {
    expect(deferDelayMs(1)).toBe(4_000);
    expect(deferDelayMs(2)).toBe(8_000);
    expect(deferDelayMs(10)).toBe(60_000);
  });
});

describe("facts-all-mail runner", () => {
  it("extracts every queued mail, not a sample", async () => {
    const h = harness();
    const r = createFactsAllMailRunner(h.deps, settings);
    for (const id of ["e1", "e2", "e3", "e4", "e5"])
      expect(r.enqueue("u1", mail(id), "QUEUE")).toBe("queued");
    await r.whenIdle();
    expect(h.stored).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    expect(r.counts()).toMatchObject({ stored: 5 });
    expect(skipLogs(h)).toEqual([]);
  });

  it("runs one at a time with the default pacer (the judge keeps the other slot)", async () => {
    let concurrent = 0;
    let peak = 0;
    const h = harness({
      extractAndStore: vi.fn(async () => {
        concurrent++;
        peak = Math.max(peak, concurrent);
        await new Promise((res) => setTimeout(res, 5));
        concurrent--;
      }),
    });
    const r = createFactsAllMailRunner(h.deps, { ...settings, maxInFlight: 3 });
    for (const id of ["e1", "e2", "e3"]) r.enqueue("u1", mail(id), "QUEUE");
    await r.whenIdle();
    expect(peak).toBe(1);
  });

  it("arms no timer while every slot is busy (the finished call pumps the queue)", async () => {
    let release: () => void = () => undefined;
    const h = harness({
      extractAndStore: vi.fn(
        () =>
          new Promise<void>((res) => {
            release = res;
          }),
      ),
    });
    const r = createFactsAllMailRunner(h.deps, settings);
    for (const id of ["e1", "e2"]) r.enqueue("u1", mail(id), "QUEUE");
    await vi.waitFor(() => expect(h.deps.extractAndStore).toHaveBeenCalledTimes(1));
    expect(h.timers).toHaveLength(0);
    release();
    await vi.waitFor(() => expect(h.deps.extractAndStore).toHaveBeenCalledTimes(2));
    release();
    await r.whenIdle();
  });

  it("waits while the judge holds or waits for the pacer, then extracts (no skip)", async () => {
    const h = harness();
    h.load.waiting = 1;
    const r = createFactsAllMailRunner(h.deps, settings);
    r.enqueue("u1", mail("e1"), "PUSH");
    await r.whenIdle();
    expect(h.deps.extractAndStore).not.toHaveBeenCalled();
    expect(r.queueLength()).toBe(1);
    expect(h.timers).toHaveLength(1);

    h.load.waiting = 0;
    h.fireTimers();
    await r.whenIdle();
    expect(h.stored).toEqual(["e1"]);
    expect(r.counts()).toMatchObject({ deferred: 1, stored: 1 });
    expect(skipLogs(h)).toEqual([]);
  });

  it("defers on a PacerBusyError (slot taken between check and call) and retries", async () => {
    const busy = Object.assign(new Error("busy"), { name: "PacerBusyError" });
    const h = harness();
    (h.deps.extractAndStore as ReturnType<typeof vi.fn>).mockRejectedValueOnce(busy);
    const r = createFactsAllMailRunner(h.deps, settings);
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    expect(h.stored).toEqual([]);
    h.fireTimers();
    await r.whenIdle();
    expect(h.stored).toEqual(["e1"]);
  });

  it("waits out a full RPM share instead of skipping", async () => {
    const h = harness({ usage: vi.fn(() => usage({ rpmUsed: 8 })) });
    const r = createFactsAllMailRunner(h.deps, settings);
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    expect(h.stored).toEqual([]);
    expect(skipLogs(h)).toEqual([]);
    (h.deps.usage as ReturnType<typeof vi.fn>).mockReturnValue(usage({ rpmUsed: 0 }));
    h.fireTimers();
    await r.whenIdle();
    expect(h.stored).toEqual(["e1"]);
  });

  it("gives up after the max wait and logs it", async () => {
    const h = harness();
    h.load.waiting = 1;
    const r = createFactsAllMailRunner(h.deps, { ...settings, maxWaitMs: 1_000 });
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    h.fireTimers();
    await r.whenIdle();
    h.fireTimers();
    await r.whenIdle();
    expect(r.counts()).toMatchObject({ gave_up: 1 });
    expect(skipLogs(h)).toEqual(["[judge-v3] facts-all-mail skipped: gave_up"]);
    expect(r.queueLength()).toBe(0);
  });

  it("serves users round-robin: one user's backlog does not hold another's new mail", async () => {
    const h = harness();
    const r = createFactsAllMailRunner(h.deps, settings);
    h.load.waiting = 1; // hold everything in the queue first
    r.enqueue("heavy", mail("h1"), "QUEUE");
    r.enqueue("heavy", mail("h2"), "QUEUE");
    r.enqueue("heavy", mail("h3"), "QUEUE");
    r.enqueue("light", mail("l1"), "QUEUE");
    await r.whenIdle();
    h.load.waiting = 0;
    h.fireTimers();
    await r.whenIdle();
    h.fireTimers();
    await r.whenIdle();
    expect(h.stored).toHaveLength(4);
    expect(h.stored.indexOf("l1")).toBeLessThan(h.stored.indexOf("h3"));
  });

  it("passes the user's own provider key (BYOK) to the extraction", async () => {
    const own = { anthropicApiKey: "sk-test" } as never;
    const h = harness({ credentials: vi.fn(async () => own) });
    const r = createFactsAllMailRunner(h.deps, settings);
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    expect(h.deps.extractAndStore).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", credentials: own, v2Tier: "QUEUE" }),
    );
  });

  it("does not extract a mail that already has a facts row", async () => {
    const h = harness({ hasFacts: vi.fn(async () => true) });
    const r = createFactsAllMailRunner(h.deps, settings);
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    expect(h.deps.extractAndStore).not.toHaveBeenCalled();
    expect(r.counts()).toMatchObject({ exists: 1 });
    expect(skipLogs(h)).toEqual([]);
  });

  const skipCases: Array<[string, Partial<FactsAllMailDeps>, Partial<FactsAllMailSettings>]> = [
    ["calls", { usage: vi.fn(() => usage({ backgroundDailyUsed: 150 })) }, {}],
    ["user_daily_count", { spentToday: vi.fn(async () => ({ count: 300, usd: 0 })) }, {}],
    ["user_daily_budget", { spentToday: vi.fn(async () => ({ count: 1, usd: 0.31 })) }, {}],
    [
      "user_budget",
      {
        costGates: vi.fn(async () => ({
          user: { allowed: true, remainingCents: 10, capCents: 100 },
          global: { allowed: true, remainingCents: 4000 },
        })),
      },
      {},
    ],
    [
      "global_budget",
      {
        costGates: vi.fn(async () => ({
          user: { allowed: true, remainingCents: 90, capCents: 100 },
          global: { allowed: true, remainingCents: 400 },
        })),
      },
      {},
    ],
    ["global_daily_budget", { globalSpentTodayUsd: vi.fn(async () => 5) }, {}],
    ["budget_unknown", { costGates: vi.fn(async () => Promise.reject(new Error("db"))) }, {}],
    ["policy_live", { policyLive: vi.fn(() => true) }, {}],
  ];

  for (const [reason, over, set] of skipCases) {
    it(`skips with reason ${reason} and logs it without ids`, async () => {
      const h = harness(over);
      const r = createFactsAllMailRunner(h.deps, { ...settings, ...set });
      r.enqueue("u1", mail("e1"), "QUEUE");
      await r.whenIdle();
      expect(h.deps.extractAndStore).not.toHaveBeenCalled();
      expect(r.counts()[reason]).toBe(1);
      expect(skipLogs(h)).toEqual([`[judge-v3] facts-all-mail skipped: ${reason}`]);
      expect(h.logs.join("\n")).not.toContain("u1");
      expect(h.logs.join("\n")).not.toContain("e1");
    });
  }

  it("an extraction-only global cap of 0 means no such cap", async () => {
    const h = harness({ globalSpentTodayUsd: vi.fn(async () => 999) });
    const r = createFactsAllMailRunner(h.deps, { ...settings, globalDailyUsd: 0 });
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    expect(h.stored).toEqual(["e1"]);
  });

  it("skips mail older than the max age (an initial sync is not new mail)", () => {
    const h = harness();
    const r = createFactsAllMailRunner(h.deps, settings);
    const old = mail("e1", { receivedAt: new Date(NOW.getTime() - 73 * 3600_000) });
    expect(r.enqueue("u1", old, "QUEUE")).toBe("too_old");
    expect(skipLogs(h)).toEqual(["[judge-v3] facts-all-mail skipped: too_old"]);
  });

  it("skips past the queue bound, logged, and dedupes a mail already queued", async () => {
    const h = harness();
    h.load.waiting = 1;
    const r = createFactsAllMailRunner(h.deps, { ...settings, queueMax: 2 });
    expect(r.enqueue("u1", mail("e1"), "QUEUE")).toBe("queued");
    expect(r.enqueue("u1", mail("e1"), "QUEUE")).toBe("duplicate");
    expect(r.enqueue("u1", mail("e2"), "QUEUE")).toBe("queued");
    await r.whenIdle();
    expect(r.enqueue("u1", mail("e3"), "QUEUE")).toBe("queue_full");
    expect(skipLogs(h)).toEqual(["[judge-v3] facts-all-mail skipped: queue_full"]);
  });

  it("does nothing while the flag is off for the user", () => {
    const h = harness({ enabled: vi.fn(() => false) });
    const r = createFactsAllMailRunner(h.deps, settings);
    expect(r.enqueue("u1", mail("e1"), "QUEUE")).toBe("disabled");
    expect(r.queueLength()).toBe(0);
  });

  it("a cost-cap refusal is a skip; an unexpected error is reported by name", async () => {
    const cap = Object.assign(new Error("cap"), { name: "DailyCostCapExceededError" });
    const boom = new TypeError("provider said: secret mail text");
    const h = harness();
    (h.deps.extractAndStore as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(cap)
      .mockRejectedValueOnce(boom);
    const r = createFactsAllMailRunner(h.deps, settings);
    r.enqueue("u1", mail("e1"), "QUEUE");
    r.enqueue("u1", mail("e2"), "QUEUE");
    await r.whenIdle();
    expect(r.counts()).toMatchObject({ cost_cap: 1, failed: 1 });
    expect(h.deps.report).toHaveBeenCalledWith(boom, "u1", "e2");
    expect(h.logs.join("\n")).not.toContain("secret");
  });

  it("logs a summary of outcomes every 100", async () => {
    const h = harness();
    const r = createFactsAllMailRunner(h.deps, { ...settings, queueMax: 200 });
    for (let i = 0; i < 100; i++) r.enqueue("u1", mail(`e${i}`), "QUEUE");
    await r.whenIdle();
    expect(h.logs.filter((l) => l.includes("outcomes since boot"))).toEqual([
      '[judge-v3] facts-all-mail outcomes since boot: {"stored":100}',
    ]);
  });
});

describe("facts-all-mail sweep", () => {
  it("queues judged recent mail with no facts row, throttled per user", async () => {
    const h = harness({
      recentUnextracted: vi.fn(async () => [
        { mail: mail("s1"), v2Tier: "QUEUE" },
        { mail: mail("s2"), v2Tier: "PUSH" },
      ]),
    });
    const r = createFactsAllMailRunner(h.deps, { ...settings, queueMax: 200 });
    expect(await r.sweep("u1")).toBe(2);
    await r.whenIdle();
    expect(h.stored).toEqual(["s1", "s2"]);
    const [, since, createdBefore, limit] = (h.deps.recentUnextracted as ReturnType<typeof vi.fn>)
      .mock.calls[0] as [string, Date, Date, number];
    expect(NOW.getTime() - since.getTime()).toBe(settings.maxAgeMs);
    expect(createdBefore.getTime()).toBeLessThan(NOW.getTime());
    expect(limit).toBe(SWEEP_BATCH);
    // Within the interval: no second query.
    expect(await r.sweep("u1")).toBe(0);
    expect(h.deps.recentUnextracted).toHaveBeenCalledTimes(1);
    h.clock.now += settings.sweepIntervalMs;
    await r.sweep("u1");
    expect(h.deps.recentUnextracted).toHaveBeenCalledTimes(2);
  });

  it("asks for no more rows than the queue has room for", async () => {
    const h = harness();
    h.load.waiting = 1;
    const r = createFactsAllMailRunner(h.deps, { ...settings, queueMax: 3 });
    r.enqueue("u1", mail("e1"), "QUEUE");
    await r.whenIdle();
    await r.sweep("u1");
    const limit = (h.deps.recentUnextracted as ReturnType<typeof vi.fn>).mock.calls[0]?.[3];
    expect(limit).toBe(2);
  });

  it("holds (no query, no re-queue) while the user's budget would refuse", async () => {
    const h = harness({ spentToday: vi.fn(async () => ({ count: 300, usd: 0 })) });
    const r = createFactsAllMailRunner(h.deps, settings);
    expect(await r.sweep("u1")).toBe(0);
    expect(h.deps.recentUnextracted).not.toHaveBeenCalled();
    expect(r.counts()).toMatchObject({ sweep_held: 1 });
  });

  it("does nothing for a user the flag does not cover, or under policy v3", async () => {
    const off = harness({ enabled: vi.fn(() => false) });
    expect(await createFactsAllMailRunner(off.deps, settings).sweep("u1")).toBe(0);
    const live = harness({ policyLive: vi.fn(() => true) });
    expect(await createFactsAllMailRunner(live.deps, settings).sweep("u1")).toBe(0);
    expect(off.deps.recentUnextracted).not.toHaveBeenCalled();
    expect(live.deps.recentUnextracted).not.toHaveBeenCalled();
  });

  it("a failing query is reported, never thrown", async () => {
    const h = harness({ recentUnextracted: vi.fn(async () => Promise.reject(new Error("db"))) });
    const r = createFactsAllMailRunner(h.deps, settings);
    await expect(r.sweep("u1")).resolves.toBe(0);
    expect(h.deps.report).toHaveBeenCalledWith(expect.any(Error), "u1", null);
  });
});

describe("shadowMailFromRow (the sweep's view of a stored mail)", () => {
  const row = {
    id: "e1",
    threadId: "t1",
    from: "List <news@list.io>",
    to: "me@acme.com",
    cc: "",
    subject: "Weekly",
    snippet: "s",
    body: "b",
    labels: ["INBOX"],
    receivedAt: NOW,
    listUnsubscribeMailto: null,
    listUnsubscribeUrl: "https://list.io/u",
    autoResponseHeaders: { listId: "<weekly.list.io>", precedence: "bulk", autoSubmitted: null },
    dmarcPass: null,
    authentication: { dkim: "pass", dmarc: "pass" },
    attachments: [{ mimeType: "application/octet-stream", filename: "invite.ICS" }],
  };

  it("rebuilds the header signals the extractor reads", () => {
    const m = shadowMailFromRow(row);
    expect(m).toMatchObject({
      emailId: "e1",
      cc: null,
      hasListUnsubscribe: true,
      listId: "<weekly.list.io>",
      precedence: "bulk",
      autoSubmitted: null,
      dateHeader: null,
      senderAuthenticated: true,
      hasCalendarInvite: true,
    });
  });

  it("treats missing or malformed stored headers as unknown", () => {
    const m = shadowMailFromRow({
      ...row,
      listUnsubscribeUrl: null,
      autoResponseHeaders: "garbage",
      authentication: null,
      dmarcPass: false,
      attachments: [],
    });
    expect(m).toMatchObject({
      hasListUnsubscribe: false,
      listId: null,
      precedence: null,
      senderAuthenticated: false,
      hasCalendarInvite: null,
    });
  });
});

/**
 * The live facts path (attention engine v3 with JUDGE_V3_POLICY on): the facts
 * call is part of the judge for that user. Unlike the shadow it waits for its
 * slot, uses reserved budget and the user's credentials, stores the row before
 * answering, and on a deadline answers "timeout" while the call finishes and
 * stores in the background. It never throws.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captureError = vi.hoisted(() => vi.fn());
vi.mock("../sentry.js", () => ({ captureError }));

import { extractFacts } from "../judge/v3/facts-extractor.js";
import { extractFactsForDecision, type LiveFactsDeps } from "../judge/v3/live-facts.js";
import type { ShadowMail } from "../judge/v3/shadow.js";

const mail: ShadowMail = {
  emailId: "e1",
  threadId: "t1",
  from: "Sarah <sarah@partner.io>",
  to: "me@acme.com",
  cc: null,
  subject: "Contract",
  snippet: "Could you confirm by Tuesday 6pm?",
  body: "Could you confirm by Tuesday 6pm?",
  labels: ["INBOX"],
  receivedAt: new Date("2026-10-30T00:12:00Z"),
  hasListUnsubscribe: false,
  listId: null,
  precedence: null,
  autoSubmitted: null,
  dateHeader: null,
  hasCalendarInvite: null,
  senderAuthenticated: true,
};

const extraction = { source: "llm", facts: {}, usage: null } as never;
const rel = { sentCount: 1 } as never;

function deps(over: Partial<LiveFactsDeps> = {}): LiveFactsDeps {
  return {
    userContext: vi.fn(async () => ({ userAddresses: ["me@acme.com"], timeZone: "Asia/Seoul" })),
    repliedAfter: vi.fn(async () => false),
    extract: vi.fn(async () => extraction),
    relationship: vi.fn(async () => rel),
    save: vi.fn(async () => undefined),
    now: () => new Date("2026-10-30T00:12:03Z"),
    ...over,
  };
}

const opts = { v2Tier: "QUEUE" as const, deadlineMs: 20_000 };

afterEach(() => {
  vi.useRealTimers();
});

describe("extractFactsForDecision", () => {
  it("extracts with reserved budget, waiting (no noWait), with the user's credentials", async () => {
    const d = deps();
    const credentials = { anthropicApiKey: "user-key" } as never;
    await extractFactsForDecision("u1", mail, { ...opts, credentials }, d);
    const [, o] = (d.extract as ReturnType<typeof vi.fn>).mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(o).toMatchObject({ userId: "u1", reserved: true, credentials });
    expect(o.noWait).toBeUndefined();
  });

  it("stores the row (v2 lane frozen) before answering ok, and returns the facts and relationship", async () => {
    const d = deps();
    const r = await extractFactsForDecision("u1", mail, opts, d);
    expect(r).toEqual({ status: "ok", extraction, relationship: rel });
    expect(d.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u1",
        source: "EMAIL",
        sourceId: "e1",
        v2Tier: "QUEUE",
        extraction,
        relationship: rel,
      }),
    );
    expect(d.relationship).toHaveBeenCalledWith("u1", mail.from, ["me@acme.com"], true, "e1");
  });

  it("answers timeout at the deadline, then still finishes and stores in the background", async () => {
    vi.useFakeTimers();
    let release: () => void = () => {};
    const d = deps({
      extract: vi.fn(
        () =>
          new Promise((r) => {
            release = () => r(extraction);
          }),
      ) as never,
    });
    const pending = extractFactsForDecision("u1", mail, { ...opts, deadlineMs: 1000 }, d);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toEqual({ status: "timeout" });
    expect(d.save).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(d.save).toHaveBeenCalledTimes(1));
  });

  it("uses the facts already read when policy v3.3's second question is slow", async () => {
    vi.useFakeTimers({ now: mail.receivedAt });
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    try {
      const first = {
        asks: [
          { kind: "reply", object: "confirm", due: null, evidence: "Could you confirm by Tuesday" },
        ],
        addressedTo: "me_direct",
        threadTurn: "mine_to_reply",
        event: null,
        transaction: null,
        risk: [],
        kind: "work_thread",
        ambiguous: false,
      };
      const complete = vi
        .fn()
        .mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify(first) } }] })
        .mockReturnValueOnce(new Promise(() => {}));
      const d = deps({
        extract: ((input: never, o: object) =>
          extractFacts(input, { ...o, complete } as never)) as never,
      });
      const pending = extractFactsForDecision("u1", mail, opts, d);
      await vi.advanceTimersByTimeAsync(opts.deadlineMs);
      expect(await pending).toMatchObject({ status: "ok", extraction: { source: "llm" } });
      expect(complete).toHaveBeenCalledTimes(2);
      expect(d.save).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("maps budget refusals to budget, anything else to error, and never throws", async () => {
    for (const name of ["DailyCostCapExceededError", "UserRateLimitedError"]) {
      const err = Object.assign(new Error("x"), { name });
      const r = await extractFactsForDecision(
        "u1",
        mail,
        opts,
        deps({
          extract: vi.fn(async () => {
            throw err;
          }),
        }),
      );
      expect(r).toEqual({ status: "budget" });
    }
    const boom = await extractFactsForDecision(
      "u1",
      mail,
      opts,
      deps({
        save: vi.fn(async () => {
          throw new Error("db down");
        }),
      }),
    );
    expect(boom).toEqual({ status: "error" });
    const syncThrow = await extractFactsForDecision(
      "u1",
      mail,
      opts,
      deps({
        userContext: vi.fn(() => {
          throw new Error("sync");
        }) as never,
      }),
    );
    expect(syncThrow).toEqual({ status: "error" });
  });

  it("a no-LLM extraction is still ok (source none); the caller decides the lane", async () => {
    const none = { source: "none", facts: null, usage: null } as never;
    const r = await extractFactsForDecision(
      "u1",
      mail,
      opts,
      deps({ extract: vi.fn(async () => none) }),
    );
    expect(r).toMatchObject({ status: "ok", extraction: none });
  });
});

describe("extractFactsForDecision: deadline hygiene", () => {
  it("clears its timer once answered", async () => {
    vi.useFakeTimers();
    await extractFactsForDecision("u1", mail, opts, deps());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("marks the work abandoned at the deadline, so the extractor won't retry", async () => {
    vi.useFakeTimers();
    let seen: (() => boolean) | undefined;
    let release: () => void = () => {};
    const d = deps({
      extract: vi.fn((_i: unknown, o: { abandoned?: () => boolean }) => {
        seen = o.abandoned;
        return new Promise((r) => {
          release = () => r(extraction);
        });
      }) as never,
    });
    const pending = extractFactsForDecision("u1", mail, { ...opts, deadlineMs: 500 }, d);
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toEqual({ status: "timeout" });
    expect(seen?.()).toBe(true);
    release();
  });

  it("a failure after the deadline is contained (no unhandled rejection) and logs the name only", async () => {
    vi.useFakeTimers();
    captureError.mockClear();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let fail: () => void = () => {};
    const d = deps({
      extract: vi.fn(
        () =>
          new Promise((_r, rej) => {
            fail = () =>
              rej(Object.assign(new Error("echo: secret mail text"), { name: "ProviderError" }));
          }),
      ) as never,
    });
    const pending = extractFactsForDecision("u1", mail, { ...opts, deadlineMs: 100 }, d);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toEqual({ status: "timeout" });
    fail();
    await vi.waitFor(() => expect(captureError).toHaveBeenCalled());
    const sent = (captureError.mock.calls[0] as unknown as [Error])[0];
    expect(sent.message).toContain("ProviderError");
    expect(sent.message).not.toContain("secret mail text");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret mail text");
    warn.mockRestore();
  });
});

describe("extractFactsForDecision: a mail without facts leaves a log line", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });
  const lines = () =>
    warn.mock.calls
      .map((c: unknown[]) => c.join(" "))
      .filter((l: string) => / facts: kind=/.test(l));
  const throwing = (name: string) =>
    deps({
      extract: vi.fn(async () => {
        throw Object.assign(new Error("echo: secret mail text"), { name });
      }),
    });
  /** A call still open at the 1000 ms deadline, and the ways it can end. */
  async function pastDeadline() {
    vi.useFakeTimers();
    let answer: (value: unknown) => void = () => {};
    let fail: (err: Error) => void = () => {};
    const open = new Promise((res, rej) => {
      answer = res;
      fail = rej;
    });
    const d = deps({ extract: vi.fn(() => open) as never });
    const pending = extractFactsForDecision("u1", mail, { ...opts, deadlineMs: 1000 }, d);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toEqual({ status: "timeout" });
    expect(lines()).toEqual(["[judge-v3] no facts: kind=timeout ms=1000"]);
    await vi.advanceTimersByTimeAsync(500);
    return { answer, fail };
  }

  it("says nothing when the facts came in time", async () => {
    await extractFactsForDecision("u1", mail, opts, deps());
    expect(lines()).toEqual([]);
  });

  it.each([
    ["DailyCostCapExceededError", "budget"],
    ["UserRateLimitedError", "budget"],
    ["ProviderError", "error"],
  ])("names a %s as %s, and nothing about the mail", async (name, kind) => {
    await extractFactsForDecision("u1", mail, opts, throwing(name));
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(new RegExp(`^\\[judge-v3\\] no facts: kind=${kind} ms=\\d+$`));
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret mail text|sarah|Contract|e1|u1/);
  });

  it("names an answer without usable facts", async () => {
    const none = { source: "none", facts: null, usage: null } as never;
    await extractFactsForDecision("u1", mail, opts, deps({ extract: vi.fn(async () => none) }));
    expect(lines()[0]).toMatch(/^\[judge-v3\] no facts: kind=no_answer ms=\d+$/);
  });

  it("tells a call that finished late from one that failed late", async () => {
    const slow = await pastDeadline();
    slow.answer(extraction);
    await vi.advanceTimersByTimeAsync(0);
    expect(lines()).toHaveLength(2);
    expect(lines()[1]).toBe("[judge-v3] late facts: kind=stored ms=1500");

    warn.mockClear();
    const broken = await pastDeadline();
    broken.fail(Object.assign(new Error("x"), { name: "UserRateLimitedError" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(lines()).toHaveLength(2);
    expect(lines()[1]).toBe("[judge-v3] late facts: kind=budget ms=1500");
  });
});

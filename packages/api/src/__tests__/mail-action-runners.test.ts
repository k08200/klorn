/**
 * docs/design/mail-cleanup-actions.md (PR2, design §1): per-provider execution.
 *   - Gmail label actions: one batchModify per ≤500 ids PER ACCOUNT; trash one by one;
 *   - Outlook: ≤4 in flight, a 429 retried then reported PROVIDER_RATE_LIMITED;
 *   - every message in its own stored account; failures as fixed codes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  batchModifyGmail: vi.fn(async () => ({ success: true })),
  google: { trash: vi.fn(async () => ({ success: true })) },
  outlook: { markSpam: vi.fn() },
  naver: { archive: vi.fn(async () => ({ success: true })) },
}));

vi.mock("../mail/gmail-label-actions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../mail/gmail-label-actions.js")>();
  return { ...original, batchModifyGmail: m.batchModifyGmail };
});
vi.mock("../mail/providers/dispatch.js", () => ({
  mailActionsForProvider: (provider: string) =>
    provider === "GOOGLE"
      ? { provider, trash: m.google.trash }
      : provider === "OUTLOOK"
        ? { provider, markSpam: m.outlook.markSpam }
        : provider === "NAVER"
          ? { provider, archive: m.naver.archive }
          : {
              provider,
              archive: async () => ({ unsupported: true, error: "no" }),
              trash: async () => ({ unsupported: true, error: "no" }),
            },
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { runProviderStep } = await import("../mail/mail-action-runners.js");

const target = (i: number, provider = "GOOGLE", account: string | null = null) => ({
  emailId: `e${i}`,
  providerMessageId: `${provider.toLowerCase()}-${i}`,
  linkedInboxAccountId: account,
  provider: provider as never,
});
const noSleep = { sleep: vi.fn(async () => {}) };

beforeEach(() => {
  vi.clearAllMocks();
  m.batchModifyGmail.mockResolvedValue({ success: true });
});

describe("Gmail", () => {
  it("archives 1,050 mails of two accounts in one batchModify per 500 per account", async () => {
    const primary = Array.from({ length: 1000 }, (_, i) => target(i));
    const linked = Array.from({ length: 50 }, (_, i) => target(2000 + i, "GOOGLE", "acc-2"));
    const results = await runProviderStep("u1", "archive", [...primary, ...linked], noSleep);

    expect(m.batchModifyGmail).toHaveBeenCalledTimes(3);
    const calls = m.batchModifyGmail.mock.calls as unknown as Array<
      [string, string[], unknown, string | null]
    >;
    expect(calls.map(([, ids, , account]) => [ids.length, account])).toEqual([
      [500, null],
      [500, null],
      [50, "acc-2"],
    ]);
    expect(calls[0][2]).toEqual({ addLabelIds: [], removeLabelIds: ["INBOX"] });
    expect([...results.values()].every((outcome) => outcome.ok)).toBe(true);
  });

  it("report spam is +SPAM −INBOX; a not-connected account fails its chunk with a code", async () => {
    m.batchModifyGmail.mockResolvedValueOnce({ error: "Gmail not connected." } as never);
    const results = await runProviderStep("u1", "markSpam", [target(1), target(2)], noSleep);
    const calls = m.batchModifyGmail.mock.calls as unknown as Array<[string, string[], unknown]>;
    expect(calls[0][2]).toEqual({ addLabelIds: ["SPAM"], removeLabelIds: ["INBOX"] });
    expect(results.get("e1")).toEqual({ ok: false, code: "NOT_CONNECTED" });
  });

  it("trash has no batch call: one at a time, in the mail's account", async () => {
    await runProviderStep("u1", "trash", [target(1), target(2, "GOOGLE", "acc-2")], noSleep);
    expect(m.batchModifyGmail).not.toHaveBeenCalled();
    expect(m.google.trash.mock.calls).toEqual([
      ["u1", "google-1", null],
      ["u1", "google-2", "acc-2"],
    ]);
  });

  it("a thrown batch reports a code, never the provider's text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.batchModifyGmail.mockRejectedValueOnce(
      Object.assign(new Error("CANARY quoted subject"), {
        name: "GaxiosError",
        response: { status: 503, data: {} },
      }),
    );
    const results = await runProviderStep("u1", "archive", [target(1)], noSleep);
    expect(results.get("e1")).toEqual({ ok: false, code: "PROVIDER_UNAVAILABLE" });
    expect(JSON.stringify([...results])).not.toContain("CANARY");
  });
});

describe("Outlook", () => {
  it("keeps at most 4 calls in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    m.outlook.markSpam.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return { success: true };
    });
    const targets = Array.from({ length: 12 }, (_, i) => target(i, "OUTLOOK", "acc-ol"));
    const results = await runProviderStep("u1", "markSpam", targets, noSleep);
    expect(peak).toBe(4);
    expect(results.size).toBe(12);
  });

  it("retries a 429 with backoff, then reports it rate limited", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const throttled = Object.assign(new Error("Graph POST failed: http 429"), { graphStatus: 429 });
    m.outlook.markSpam
      .mockRejectedValueOnce(throttled)
      .mockResolvedValueOnce({ success: true })
      .mockRejectedValue(throttled);
    const first = await runProviderStep(
      "u1",
      "markSpam",
      [target(1, "OUTLOOK", "acc-ol")],
      noSleep,
    );
    expect(first.get("e1")).toEqual({ ok: true });
    const second = await runProviderStep(
      "u1",
      "markSpam",
      [target(2, "OUTLOOK", "acc-ol")],
      noSleep,
    );
    expect(second.get("e2")).toEqual({ ok: false, code: "PROVIDER_RATE_LIMITED" });
    expect(noSleep.sleep).toHaveBeenCalledWith(500);
    expect(noSleep.sleep).toHaveBeenCalledWith(2000);
  });
});

describe("other providers", () => {
  it("an IMAP mailbox runs its moves together; KLORN answers unsupported", async () => {
    const results = await runProviderStep(
      "u1",
      "archive",
      [target(1, "NAVER", "acc-n"), target(2, "NAVER", "acc-n"), target(3, "KLORN", "acc-k")],
      noSleep,
    );
    expect(m.naver.archive).toHaveBeenCalledTimes(2);
    expect(results.get("e3")).toEqual({ ok: false, code: "UNSUPPORTED" });
  });
});

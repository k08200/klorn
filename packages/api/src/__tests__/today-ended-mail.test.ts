import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), capture: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));
vi.mock("../report-db-failure.js", () => ({ captureDbFailure: mocks.capture }));

import { endedMailIds, isEndedMail } from "../judge/today-ended-mail.js";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);
const offer = (due: string | null, over: object = {}) => ({
  kind: "promotion",
  addressedTo: "bulk",
  risk: [],
  transaction: null,
  asks: [{ kind: "decide", object: "sale", due, evidence: "ends Friday" }],
  ...over,
});
const code = (over: object = {}) => ({
  kind: "notification",
  addressedTo: "me_direct",
  risk: [],
  transaction: { kind: "code", actionRequired: true },
  asks: [],
  ...over,
});
const PAST = "2026-12-18T23:59:00-08:00";

describe("mail whose moment has passed", () => {
  it.each<[string, unknown, Date, boolean]>([
    ["a promotion past its end date", offer(PAST), minutesAgo(9000), true],
    ["a promotion still running", offer("2026-12-25T00:00:00Z"), minutesAgo(5), false],
    ["a promotion without a date", offer(null), minutesAgo(9000), false],
    ["a promotion with an unreadable date", offer("Friday"), minutesAgo(9000), false],
    ["a past date on mail that is no promotion", offer(PAST, { kind: "work_thread" }), NOW, false],
    ["a past offer written to the user", offer(PAST, { addressedTo: "me_direct" }), NOW, false],
    [
      "an overdue invoice inside a promotion",
      offer(PAST, { transaction: { kind: "invoice", actionRequired: true } }),
      NOW,
      false,
    ],
    ["a past offer with a risk", offer(PAST, { risk: ["phishing_suspect"] }), NOW, false],
    ["a code from an hour and a minute ago", code(), minutesAgo(61), true],
    ["a code from an hour ago", code(), minutesAgo(60), false],
    [
      "an old code with a security alert",
      code({ risk: ["security_alert"] }),
      minutesAgo(999),
      false,
    ],
    ["no facts", null, minutesAgo(9000), false],
  ])("%s", (_name, facts, receivedAt, ended) => {
    expect(isEndedMail(facts, receivedAt, NOW)).toBe(ended);
  });

  it("answers the ended ids only, and none when the read fails", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      { id: "ended", receivedAt: minutesAgo(9000), facts: offer(PAST) },
      { id: "fresh-code", receivedAt: minutesAgo(1), facts: code() },
    ]);
    expect(await endedMailIds("user", minutesAgo(10_000), NOW)).toEqual(["ended"]);
    mocks.queryRaw.mockRejectedValueOnce(new Error("db down"));
    expect(await endedMailIds("user", minutesAgo(10_000), NOW)).toEqual([]);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });
});

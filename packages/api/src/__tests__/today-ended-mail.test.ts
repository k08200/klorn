import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), capture: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));
vi.mock("../report-db-failure.js", () => ({ captureDbFailure: mocks.capture }));

import { endedMailIds, isEndedMail } from "../judge/today-ended-mail.js";
import { extractFacts } from "../judge/v3/facts-extractor.js";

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
const CODE_SUBJECT = "Your verification code";
const dues = (...list: Array<string | null>) => ({
  asks: list.map((due) => ({ kind: "decide", object: "sale", due, evidence: "ends" })),
});

afterEach(() => vi.unstubAllEnvs());

describe("mail whose moment has passed", () => {
  it.each<[string, unknown, Date, boolean]>([
    ["a promotion past its end date", offer(PAST), minutesAgo(9000), true],
    ["a promotion still running", offer("2026-12-25T00:00:00Z"), minutesAgo(5), false],
    [
      "a sale still running after its early bird",
      offer(null, dues("2026-12-20T23:59:00Z", "2026-12-31T23:59:00Z")),
      minutesAgo(9000),
      false,
    ],
    [
      "a sale past every one of its dates",
      offer(null, dues("2026-12-22T23:59:00Z", "2026-12-20T23:59:00Z", null)),
      minutesAgo(9000),
      true,
    ],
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
    expect(isEndedMail(facts, CODE_SUBJECT, receivedAt, NOW)).toBe(ended);
  });

  it.each([
    ["Your verification code", true],
    ["[Klorn] 인증번호 안내", true],
    // Codes the user bought: the facts call this a code mail too.
    ["Orders Are Ready-Retrieve Your Codes", false],
    ["", false],
  ])("an old code mail with the subject %j", (subject, ended) => {
    expect(isEndedMail(code(), subject, minutesAgo(9000), NOW)).toBe(ended);
  });

  it("keeps plain sale mail: the extractor finds no ask in it, so no date", async () => {
    const read = (path: string) =>
      JSON.parse(readFileSync(new URL(`../../eval/${path}`, import.meta.url), "utf8")).items;
    type Mail = { id: string; from: string; subject: string; snippet: string; labels: string[] };
    const mails = new Map<string, Mail>(
      read("judge-eval-set.json").map((mail: Mail) => [mail.id, mail]),
    );
    type Labelled = { id: string; labels: { kind?: string; asksPresent?: boolean } };
    const sales = (read("facts/synthetic-facts.json") as Labelled[]).filter(
      ({ labels }) => labels.kind === "promotion",
    );
    expect(sales.length).toBeGreaterThan(5);
    for (const { id, labels } of sales) {
      expect(labels.asksPresent, id).toBe(false);
      const mail = mails.get(id) as Mail;
      // The labelled answer, through the real parse, evidence, date and merge steps.
      const answer = {
        asks: [],
        addressedTo: "bulk",
        threadTurn: "none",
        event: null,
        transaction: null,
        risk: [],
        kind: "promotion",
        ambiguous: false,
      };
      const { facts } = await extractFacts(
        {
          from: mail.from,
          subject: mail.subject,
          snippet: mail.snippet,
          body: null,
          to: "me@acme.com",
          cc: null,
          userAddresses: ["me@acme.com"],
          labels: mail.labels,
          hasListUnsubscribe: true,
          listId: null,
          precedence: null,
          autoSubmitted: null,
          hasCalendarInvite: false,
          userRepliedAfter: false,
          dateHeader: null,
          receivedAt: minutesAgo(9000),
          userTimeZone: null,
        },
        { complete: async () => ({ choices: [{ message: { content: JSON.stringify(answer) } }] }) },
      );
      expect(facts, id).toMatchObject({ kind: "promotion", addressedTo: "bulk", asks: [] });
      expect(isEndedMail(facts, mail.subject, minutesAgo(9000), NOW), id).toBe(false);
    }
  });

  it("answers the ended ids only, and none when the read fails", async () => {
    mocks.queryRaw.mockResolvedValueOnce([{ version: "1" }]).mockResolvedValueOnce([
      { id: "ended", subject: "Sale", receivedAt: minutesAgo(9000), facts: offer(PAST) },
      { id: "old-code", subject: CODE_SUBJECT, receivedAt: minutesAgo(90), facts: code() },
      { id: "bought", subject: "Your codes", receivedAt: minutesAgo(90), facts: code() },
      { id: "fresh-code", subject: CODE_SUBJECT, receivedAt: minutesAgo(1), facts: code() },
    ]);
    expect(await endedMailIds("user", minutesAgo(10_000), NOW)).toEqual(["ended", "old-code"]);
    const { strings } = mocks.queryRaw.mock.calls[1]?.[0] as { strings: string[] };
    expect(strings.join("?")).toContain(`e."subject" AS subject`);
    mocks.queryRaw
      .mockRejectedValueOnce(new Error("db down"))
      .mockRejectedValueOnce(new Error("db down"));
    expect(await endedMailIds("user", minutesAgo(10_000), NOW)).toEqual([]);
    expect(mocks.capture).toHaveBeenCalledTimes(1);
  });

  it("asks nothing and leaves nothing out while the kill switch is off", async () => {
    mocks.queryRaw.mockClear();
    vi.stubEnv("TODAY_ENDED_MAIL_ENABLED", "false");
    expect(await endedMailIds("user", minutesAgo(10_000), NOW)).toEqual([]);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });
});

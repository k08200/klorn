/**
 * isKnownSender (judge/known-sender.ts) decides whether the phishing floor may
 * leave a DMARC-passed mail alone, so every doubtful case must answer "no".
 * The fake answers the queries from a small row list, as Postgres would.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emailFindMany = vi.hoisted(() => vi.fn());
const sentFindMany = vi.hoisted(() => vi.fn());

vi.mock("../db.js", () => ({
  db: { emailMessage: { findMany: emailFindMany }, sentMessage: { findMany: sentFindMany } },
  prisma: {},
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { isKnownSender, KNOWN_SENDER_MIN_DAYS } from "../judge/known-sender.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const SENDER = "appleid@id.apple.com";

interface Row {
  id: string;
  from: string;
  fromAddress: string | null;
  labels: string[];
  receivedAt: Date;
}
let rows: Row[] = [];
const mail = (over: Partial<Row> = {}): Row => ({
  id: "old",
  from: `Apple <${SENDER}>`,
  fromAddress: SENDER,
  labels: ["INBOX"],
  receivedAt: daysAgo(30),
  ...over,
});

const ask = (sender = SENDER) => isKnownSender("u1", sender, "judged", NOW);

beforeEach(() => {
  rows = [];
  emailFindMany.mockReset();
  sentFindMany.mockReset();
  sentFindMany.mockResolvedValue([]);
  emailFindMany.mockImplementation(async ({ where }) =>
    rows.filter(
      (r) =>
        r.id !== where.id?.not &&
        (where.fromAddress === undefined || r.fromAddress === where.fromAddress) &&
        (where.from === undefined || r.from.toLowerCase().includes(where.from.contains)) &&
        (where.labels === undefined || r.labels.includes(where.labels.has)) &&
        (where.receivedAt === undefined || r.receivedAt < where.receivedAt.lt),
    ),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["true", "false"])("isKnownSender, SENDER_ADDRESS_INDEX_ENABLED=%s", (index) => {
  beforeEach(() => {
    vi.stubEnv("SENDER_ADDRESS_INDEX_ENABLED", index);
  });

  it("knows an address that sent mail a while ago", async () => {
    rows = [mail()];
    expect(await ask()).toBe(true);
    expect(emailFindMany.mock.calls.every(([q]) => q.where.userId === "u1")).toBe(true);
  });

  it("does not know a sender with no history, or only the mail being judged", async () => {
    expect(await ask()).toBe(false);
    rows = [mail({ id: "judged" })];
    expect(await ask()).toBe(false);
  });

  it("does not count a first mail sent just before", async () => {
    rows = [mail({ receivedAt: daysAgo(KNOWN_SENDER_MIN_DAYS - 1) })];
    expect(await ask()).toBe(false);
  });

  it("does not know another address of the same domain, or a longer look-alike", async () => {
    rows = [
      mail({ from: "Apple <news@id.apple.com>", fromAddress: "news@id.apple.com" }),
      mail({ from: `x <not${SENDER}>`, fromAddress: `not${SENDER}` }),
    ];
    expect(await ask()).toBe(false);
  });

  it("one spam mail from it outweighs its history and the user's own mail to it", async () => {
    rows = [mail(), mail({ id: "s", labels: ["SPAM"], receivedAt: daysAgo(1) })];
    sentFindMany.mockResolvedValue([{ sentAt: daysAgo(40), to: SENDER, threadId: null }]);
    expect(await ask()).toBe(false);
  });

  it("knows an address the user has written to, matched exactly", async () => {
    sentFindMany.mockResolvedValue([
      { sentAt: daysAgo(1), to: `Apple <${SENDER}>`, threadId: null },
    ]);
    expect(await ask()).toBe(true);
    sentFindMany.mockResolvedValue([{ sentAt: daysAgo(1), to: `not${SENDER}`, threadId: null }]);
    expect(await ask()).toBe(false);
  });

  it("answers no when the lookup fails or there is no address", async () => {
    emailFindMany.mockRejectedValue(new Error("db down"));
    expect(await ask()).toBe(false);
    expect(await ask("")).toBe(false);
  });
});

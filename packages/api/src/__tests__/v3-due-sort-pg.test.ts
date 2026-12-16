import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of DUE_HORIZON's QUEUE order (deadline plan stage SB).
// The deadline lives twice: in SQL (due-source.ts dueAtSql, the sort) and in
// JS (dueInputsFor + resolveDue, the wire). This pins the two to the same
// deadline on the same rows, the order built on it, threads and the Reader's
// neighbours, and that no stored text can make the sort fail. Skipped unless
// KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import {
  neighbourEmailIdsInLane,
  pageEmailIdsInLane,
  pageThreadsInLane,
} from "../judge/email-lanes.js";
import {
  dueAtSql,
  dueInputsFor,
  resolveDue,
  safeTimestamptz,
  usableDueString,
} from "../judge/v3/due-source.js";
import { IMPORTANCE_PRIOR } from "../judge/v3/importance.js";
import { isShownHeld, UNDECIDED_V3_ROW } from "../judge/v3/item-wire.js";

const describePg = url ? describe : describe.skip;
const NOW = new Date("2026-12-16T06:00:00.000Z");
const HOUR = 3_600_000;
const at = (h: number) => new Date(NOW.getTime() + h * HOUR);
/** An ISO string in Seoul's offset for `at(h)`. */
const kst = (h: number) =>
  new Date(at(h).getTime() + 9 * HOUR).toISOString().replace(/\.\d{3}Z$/, "+09:00");

interface Seed {
  key: string;
  receivedAt: Date;
  threadId?: string;
  /** "acct" = the linked account; absent = the primary inbox. */
  account?: "acct";
  item: {
    tier: string;
    v3Importance?: number;
    v3Due?: Date;
    heldAt?: Date;
  } | null;
  facts?: unknown;
  commitments?: Array<{
    owner: "USER" | "COUNTERPARTY" | "TEAM" | "UNKNOWN";
    status?: "OPEN" | "DONE" | "DISMISSED";
    dueAt: Date | null;
  }>;
}

const ask = (due: unknown, evidence = "quote") => ({ kind: "reply", object: "o", due, evidence });

const SEEDS: Seed[] = [
  { key: "held", receivedAt: at(-3), item: { tier: "QUEUE", v3Importance: 0.9, heldAt: at(-1) } },
  {
    key: "decided-48h",
    receivedAt: at(-4),
    item: { tier: "QUEUE", v3Importance: 0.5, v3Due: at(48) },
  },
  {
    key: "ask-2h",
    receivedAt: at(-5),
    item: { tier: "QUEUE", v3Importance: 0.3 },
    facts: { asks: [ask(kst(2), "in two hours")] },
  },
  // The decision's due wins over an earlier ask on the same mail.
  {
    key: "decided-over-ask",
    receivedAt: at(-6),
    item: { tier: "QUEUE", v3Due: at(30) },
    facts: { asks: [ask(kst(1))] },
  },
  {
    key: "ask-overdue",
    receivedAt: at(-40),
    item: { tier: "QUEUE" },
    facts: { asks: [ask(kst(-30), "yesterday")] },
  },
  {
    key: "ask-multi",
    receivedAt: at(-7),
    item: { tier: "QUEUE" },
    facts: { asks: [ask(kst(200)), ask(null), ask("2026-12-17T03:00:00Z", "earliest")] },
  },
  // Every value here is unreadable: no deadline, and no error.
  {
    key: "ask-bad",
    receivedAt: at(-8),
    item: { tier: "QUEUE", v3Importance: 0.6 },
    facts: {
      asks: [
        ask("2026-02-30T09:00:00Z"),
        ask("0000-01-01T00:00:00Z"),
        ask("2026-12-17T09:00:00+15:00"),
        ask("2026-12-17T24:00:00Z"),
        ask("tomorrow"),
        ask(5),
        "not an ask",
        null,
      ],
    },
  },
  {
    key: "asks-object",
    receivedAt: at(-9),
    item: { tier: "QUEUE" },
    facts: { asks: { due: kst(1) } },
  },
  { key: "facts-scalar", receivedAt: at(-9.5), item: { tier: "QUEUE" }, facts: "not facts" },
  // An open user-owed commitment in the thread, from another message of it.
  {
    key: "commit-source",
    receivedAt: at(-50),
    threadId: "T",
    item: { tier: "INFO" },
    commitments: [{ owner: "USER", dueAt: at(20) }],
  },
  { key: "commit-thread", receivedAt: at(-10), threadId: "T", item: { tier: "QUEUE" } },
  // Same thread id in another account: Gmail thread ids are per account.
  {
    key: "commit-other-account",
    receivedAt: at(-11),
    threadId: "T",
    account: "acct",
    item: { tier: "QUEUE" },
  },
  {
    key: "commit-counterparty",
    receivedAt: at(-12),
    threadId: "C",
    item: { tier: "QUEUE" },
    commitments: [{ owner: "COUNTERPARTY", dueAt: at(5) }],
  },
  {
    key: "commit-done",
    receivedAt: at(-13),
    threadId: "D",
    item: { tier: "QUEUE" },
    commitments: [
      { owner: "USER", status: "DONE", dueAt: at(6) },
      { owner: "TEAM", dueAt: null },
      { owner: "UNKNOWN", dueAt: at(400) },
    ],
  },
  { key: "vip-no-due", receivedAt: at(-14), item: { tier: "QUEUE", v3Importance: 1 } },
  { key: "plain-new", receivedAt: at(-0.5), item: { tier: "QUEUE" } },
  { key: "plain-old", receivedAt: at(-60), item: { tier: "QUEUE" } },
  { key: "unjudged-ask", receivedAt: at(-15), item: null, facts: { asks: [ask(kst(100))] } },
  { key: "push-ask", receivedAt: at(-1), item: { tier: "PUSH" }, facts: { asks: [ask(kst(1))] } },
];

let userId = "";
let accountId = "";
const idOf = new Map<string, string>();
const keyOf = new Map<string, string>();
const seedOf = (key: string) => SEEDS.find((s) => s.key === key) as Seed;

beforeAll(async () => {
  if (!url) return;
  const user = await prisma.user.create({ data: { email: `due-${randomUUID()}@test.local` } });
  userId = user.id;
  accountId = (
    await prisma.linkedInboxAccount.create({
      data: { userId, provider: "GOOGLE", email: `acct-${randomUUID()}@test.local` },
    })
  ).id;
  for (const seed of SEEDS) {
    const email = await prisma.emailMessage.create({
      data: {
        userId,
        gmailId: `g-${randomUUID()}`,
        threadId: seed.threadId ?? null,
        linkedInboxAccountId: seed.account ? accountId : null,
        from: "Sender <s@example.com>",
        to: "me@test.local",
        subject: seed.key,
        receivedAt: seed.receivedAt,
      },
    });
    idOf.set(seed.key, email.id);
    keyOf.set(email.id, seed.key);
    if (seed.item) {
      await prisma.attentionItem.create({
        data: {
          userId,
          source: "EMAIL",
          sourceId: email.id,
          type: "REPLY_NEEDED",
          title: seed.key,
          tier: seed.item.tier,
          v3Importance: seed.item.v3Importance ?? null,
          v3Due: seed.item.v3Due ?? null,
          heldAt: seed.item.heldAt ?? null,
        },
      });
    }
    if (seed.facts !== undefined) {
      await prisma.attentionFacts.create({
        data: {
          userId,
          source: "EMAIL",
          sourceId: email.id,
          factsVersion: 1,
          factsSource: "llm",
          extractedAt: NOW,
          facts: seed.facts as Prisma.InputJsonValue,
          evidenceCheck: {},
        },
      });
    }
    for (const c of seed.commitments ?? []) {
      await prisma.commitment.create({
        data: {
          userId,
          title: seed.key,
          owner: c.owner,
          status: c.status ?? "OPEN",
          dueAt: c.dueAt,
          sourceType: "EMAIL",
          sourceId: email.id,
          threadId: seed.threadId ?? null,
          evidenceText: `promise in ${seed.key}`,
        },
      });
    }
  }
});

afterAll(async () => {
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

const query = (over: Record<string, unknown> = {}) => ({
  userId,
  lane: "QUEUE" as const,
  scope: { kind: "all" as const },
  dueSortedAt: NOW,
  skip: 0,
  take: 50,
  ...over,
});

const QUEUE_KEYS = SEEDS.filter((s) => !s.item || s.item.tier === "QUEUE").map((s) => s.key);

/** The JS deadline per mail, as the wire reads it (the lane rule aside: every row as QUEUE). */
async function jsDueByKey(): Promise<Map<string, number | null>> {
  const ids = SEEDS.map((s) => idOf.get(s.key) as string);
  const inputs = await dueInputsFor(userId, ids);
  return new Map(
    SEEDS.map((s) => {
      const decision = s.item?.v3Due ? { at: s.item.v3Due, evidence: null } : null;
      const due = resolveDue(
        decision,
        "QUEUE",
        inputs.byEmail.get(idOf.get(s.key) as string) ?? {
          ask: null,
          commitment: null,
        },
      );
      return [s.key, due ? due.at.getTime() : null];
    }),
  );
}

/** The order the contract states, computed in memory over the JS deadlines. */
function expectedOrder(keys: string[], due: Map<string, number | null>): string[] {
  const rows = keys.map((key) => {
    const s = seedOf(key);
    const importance = s.item?.v3Importance ?? IMPORTANCE_PRIOR.unknown;
    const held =
      s.item !== null &&
      isShownHeld({ ...UNDECIDED_V3_ROW, tier: s.item.tier, heldAt: s.item.heldAt ?? null }, NOW) &&
      importance > IMPORTANCE_PRIOR.unknown;
    return { key, id: idOf.get(key) as string, held, importance, due: due.get(key) ?? null, s };
  });
  return rows
    .sort((x, y) => {
      if (x.held !== y.held) return x.held ? -1 : 1;
      if (x.held && y.held) {
        if (x.importance !== y.importance) return y.importance - x.importance;
        return (x.s.item?.heldAt?.getTime() ?? 0) - (y.s.item?.heldAt?.getTime() ?? 0);
      }
      if (x.due !== y.due) {
        if (x.due === null) return 1;
        if (y.due === null) return -1;
        return x.due - y.due;
      }
      if (x.importance !== y.importance) return y.importance - x.importance;
      const t = y.s.receivedAt.getTime() - x.s.receivedAt.getTime();
      if (t !== 0) return t;
      return x.id < y.id ? -1 : 1;
    })
    .map((r) => r.key);
}

describePg("DUE_HORIZON: the SQL deadline and the wire's agree", () => {
  it("dueAtSql gives every mail the deadline resolveDue gives it", async () => {
    const rows = await prisma.$queryRaw<Array<{ id: string; due: Date | null }>>(Prisma.sql`
      SELECT e."id" AS id, ${dueAtSql()} AS due
      FROM "EmailMessage" e
      LEFT JOIN "AttentionItem" a
        ON a."sourceId" = e."id" AND a."userId" = e."userId" AND a."source" = 'EMAIL'
      WHERE e."userId" = ${userId}`);
    const js = await jsDueByKey();
    const sql = new Map(
      rows.map((r) => [keyOf.get(r.id) as string, r.due ? r.due.getTime() : null]),
    );
    expect(Object.fromEntries(sql)).toEqual(Object.fromEntries(js));
    // Spot checks of the rules, independent of the JS side.
    const due = (key: string) => sql.get(key);
    expect(due("decided-over-ask")).toBe(at(30).getTime());
    expect(due("ask-2h")).toBe(at(2).getTime());
    expect(due("ask-multi")).toBe(new Date("2026-12-17T03:00:00Z").getTime());
    expect(due("commit-thread")).toBe(at(20).getTime());
    expect(due("commit-source")).toBe(at(20).getTime());
    for (const key of [
      "ask-bad",
      "asks-object",
      "facts-scalar",
      "commit-other-account",
      "commit-counterparty",
      "vip-no-due",
    ]) {
      expect(due(key), key).toBeNull();
    }
    // DONE and undated rows are skipped; the open UNKNOWN-owner one counts.
    expect(due("commit-done")).toBe(at(400).getTime());
  });

  it("safeTimestamptz reads exactly what usableDueString accepts, and never throws", async () => {
    const values = [
      "2026-12-17T09:00:00Z",
      "2026-12-17T09:00Z",
      "2026-12-17T09:00:00.123Z",
      "2026-12-17T09:00:00.123456789+09:00",
      "2026-12-17T09:00:00+14:59",
      "2026-12-17T09:00:00-14:00",
      "2026-12-17T09:00:00+15:00",
      "2026-12-17T09:00:00+09:60",
      "2028-02-29T00:00:00Z",
      "2000-02-29T00:00:00Z",
      "2100-02-29T00:00:00Z",
      "2027-02-29T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-12-31T23:59:59Z",
      "2026-13-01T00:00:00Z",
      "2026-00-10T00:00:00Z",
      "2026-12-00T00:00:00Z",
      "2026-12-17T24:00:00Z",
      "2026-12-17T23:60:00Z",
      "2026-12-17T23:59:60Z",
      "0000-01-01T00:00:00Z",
      "0001-01-01T00:00:00Z",
      "9999-12-30T23:59:59-14:00",
      "2026-12-17T09:00:00",
      "2026-12-17",
      "2026-12-17 09:00:00Z",
      " 2026-12-17T09:00:00Z",
      "",
      "tomorrow",
    ];
    for (const value of values) {
      const [row] = await prisma.$queryRaw<Array<{ due: Date | null }>>(
        Prisma.sql`SELECT ${safeTimestamptz(Prisma.sql`${value}::text`)} AS due`,
      );
      const expected = usableDueString(value) ? new Date(value).getTime() : null;
      expect(row?.due ? row.due.getTime() : null, value).toBe(expected);
    }
  });
});

describePg("DUE_HORIZON: the QUEUE by deadline", () => {
  it("held first, then soonest due (overdue first), then importance, then newest", async () => {
    const page = await pageEmailIdsInLane(query());
    const got = page.ids.map((id) => keyOf.get(id));
    expect(got).toEqual(expectedOrder(QUEUE_KEYS, await jsDueByKey()));
    expect(page.total).toBe(QUEUE_KEYS.length);
    // Spot checks of the contract, independent of the in-memory order.
    expect(got.slice(0, 4)).toEqual(["held", "ask-overdue", "ask-2h", "commit-thread"]);
    expect(got.indexOf("vip-no-due")).toBeGreaterThan(got.indexOf("unjudged-ask"));
    expect(got.indexOf("ask-bad")).toBeLessThan(got.indexOf("plain-new")); // importance 0.6 > prior
    expect(got).not.toContain("push-ask");
    expect(got).not.toContain("commit-source");
  });

  it("wins over the v3 ranked order, and pages the same order", async () => {
    const full = (await pageEmailIdsInLane(query({ rankedAt: NOW }))).ids;
    expect(full).toEqual((await pageEmailIdsInLane(query())).ids);
    const second = (await pageEmailIdsInLane(query({ skip: 3, take: 3 }))).ids;
    expect(second).toEqual(full.slice(3, 6));
  });

  it("leaves other lanes and the unsorted QUEUE in time order", async () => {
    for (const over of [{ dueSortedAt: undefined }, { lane: "ALL" }, { lane: "PUSH" }]) {
      const page = await pageEmailIdsInLane(query(over));
      const times = page.ids.map((id) => seedOf(keyOf.get(id) as string).receivedAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
    }
  });

  it("sorts a thread by its newest message in the view", async () => {
    const threads = await pageThreadsInLane(query());
    const got = threads.rows.map((r) => keyOf.get(r.id));
    // commit-thread and commit-source share a thread, but commit-source is INFO:
    // the QUEUE view holds one message of it.
    expect(got).toEqual(expectedOrder(QUEUE_KEYS, await jsDueByKey()));
    expect(threads.total).toBe(QUEUE_KEYS.length);
  });

  it("the Reader's neighbours follow the deadline order", async () => {
    const order = expectedOrder(QUEUE_KEYS, await jsDueByKey());
    const n = await neighbourEmailIdsInLane({
      ...query(),
      emailId: idOf.get(order[4] as string) as string,
    });
    expect(keyOf.get(n.newerId ?? "")).toBe(order[3]);
    expect(keyOf.get(n.olderId ?? "")).toBe(order[5]);
    const foreign = await neighbourEmailIdsInLane({
      ...query(),
      userId: randomUUID(),
      emailId: idOf.get(order[4] as string) as string,
    });
    expect(foreign).toEqual({ newerId: null, olderId: null });
  });
});

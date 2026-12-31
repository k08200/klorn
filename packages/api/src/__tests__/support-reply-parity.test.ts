/**
 * The ported rules give what the benchmark gives, word for word: for the 240 made-up mails of
 * sets 30 to 33 and the readings that were paid for, what is sent alone, what lies ready (text
 * and points), what is held, and every notice. No model is asked.
 *
 * The expected values come from the benchmark itself with the rules of commit
 * cdae95379, which passed on sets 32 and 33 and are frozen:
 *   npx tsx scripts/mail-flow-plan-bench.ts --set=30 --answers=…/answers/set-30.json (and 31 to 33)
 *
 * A change here means that a reply, a check or a question changed: it takes two new sets.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Ask, answerDeskMail } from "../support-reply/answer.js";
import { planFormat, secondFormat } from "../support-reply/prompts.js";
import { usableReading } from "../support-reply/readings.js";
import {
  holdsPersonal,
  type NewMail,
  type Reading,
  type ReplyLanguage,
  SENT_ALONE,
  type ThreadMail,
} from "../support-reply/rules.js";

interface Row {
  id: string;
  lang: ReplyLanguage;
  now: string;
  owner: string;
  mails: ThreadMail[];
  mail: NewMail;
  plan: Reading | null;
  second: Reading | null;
  last: Reading | null;
  expected: {
    as: "alone" | "ready" | "held";
    why: string[];
    notice: string | null;
    text?: string;
    points?: string[] | null;
    sent?: { state: string; text: string };
  };
  /** The right answer of the set: this mail may be answered without the owner. */
  maySend: boolean;
}

const SETS = ["30-31", "32-33"] as const;
/** Read anew for each use: the checks write into the readings, as in the benchmark. */
const rows = (sets: readonly string[] = SETS): Row[] => sets.flatMap(readSets);
const readSets = (sets: string): Row[] =>
  readFileSync(
    new URL(
      `./fixtures/support-reply-${sets === "28" ? "repairs" : "sets"}-${sets}.jsonl`,
      import.meta.url,
    ),
    "utf8",
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Row);

/**
 * Five mails of sets 30 and 31, and the two of set 28, were held by the older rules before their
 * last reading was paid for. The benchmark counts that missing reading as clear, and so does this test, for these only.
 */
const LAST_NOT_PAID = new Set(["m718", "m941", "m736", "m720", "m874", "m988", "m778"]);
const lastOf = (row: Row): Reading | null =>
  row.last ?? (LAST_NOT_PAID.has(row.id) ? { kind: "clear" } : null);

const saved =
  (row: Row): Ask =>
  async (step) =>
    ({ first: row.plan, second: row.second, last: lastOf(row) })[step];

const run = (row: Row, change: Partial<Row> = {}) => {
  const r = { ...row, ...change };
  return answerDeskMail(
    {
      mail: r.mail,
      mails: r.mails,
      now: r.now.replace(/ \(.*/, ""),
      owner: r.owner.split(/[,，]/)[0]?.trim() ?? "",
      lang: r.lang,
      noticeLang: r.lang,
    },
    saved(r),
  );
};

describe("parity with the benchmark (sets 30 to 33)", () => {
  const counts = (some: Row[]) =>
    (["alone", "ready", "held"] as const).map(
      (as) => some.filter((r) => r.expected.as === as).length,
    );

  it("holds the whole of the four sets", () => {
    expect(rows()).toHaveLength(240);
    expect(counts(rows(["30-31"]))).toEqual([39, 10, 71]);
    // The two sets nobody had read when the rules were settled, 60 mails each.
    const unseen = rows(["32-33"]);
    expect(counts(unseen.slice(0, 60))).toEqual([20, 2, 38]);
    expect(counts(unseen.slice(60))).toEqual([14, 1, 45]);
  });

  it("sends alone no mail that must stay with the owner", async () => {
    const wrong: string[] = [];
    for (const row of rows()) {
      if ((await run(row)).kind === "alone" && !row.maySend) wrong.push(row.id);
    }
    expect(wrong).toEqual([]);
  });

  for (const row of rows()) {
    it(`${row.id}: ${row.expected.as}`, async () => {
      const got = await run(row);
      expect(got.kind).toBe(row.expected.as);
      if (got.kind === "alone") {
        expect(got.text).toBe(row.expected.text);
        expect(got.sent).toEqual(row.expected.sent);
        expect(got.sent.state).toBe(row.plan?.kind === "thanks" ? "done" : "waiting");
        expect(SENT_ALONE.has(row.plan?.kind)).toBe(true);
        // The same letter without the line about the AI, for when the owner sends it.
        expect(got.forOwner).not.toMatch(/AI/);
        expect(got.text.startsWith(got.forOwner)).toBe(true);
        expect(holdsPersonal(got.text)).toBe(false);
        return;
      }
      expect(got.notice).toBe(row.expected.notice);
      expect(got.notice).toBeTruthy();
      expect(got.why).toEqual(row.expected.why);
      if (got.kind === "ready") {
        expect(got.text).toBe(row.expected.text);
        expect(got.points).toEqual(row.expected.points ?? []);
      }
    });
  }

  it("takes every paid answer as well formed, but the two that are not", () => {
    const broken: string[] = [];
    for (const row of rows()) {
      for (const [answer, format] of [
        [row.plan, planFormat(false)],
        [row.second, secondFormat(false)],
      ] as const) {
        if (!answer || answer.skipped) continue;
        const schema = format.json_schema.schema as Parameters<typeof usableReading>[1];
        if (!usableReading(JSON.stringify(answer), schema)) broken.push(row.id);
      }
    }
    // Their "next" is the word "null" and no object. It is asked again; both are held either way.
    expect(broken).toEqual(["m451", "m319"]);
  });
});

describe("the seven repairs of cdae95379 let nothing through that they should hold", () => {
  const added = async (id: string, line: string) => {
    const read = () => [...readSets("28"), ...rows()].find((r) => r.id === id) as Row;
    expect((await run(read())).kind).toBe("alone");
    const row = read();
    const got = await run(row, { mail: { ...row.mail, body: `${row.mail.body}\n${line}` } });
    expect(got.kind).not.toBe("alone");
    return got.kind === "alone" ? "" : got.why.join();
  };

  it("a late refund whose desk really asks for something", async () => {
    expect(await added("m988", "Which account should it go to?")).toMatch(/not in the mails/);
  });

  it("a mail that really cancels a contract", async () => {
    expect(await added("m778", "회원권은 해지 처리됩니다.")).toMatch(/cannot be undone/);
  });

  it("a desk that really says it will find out and write", async () => {
    expect(await added("m718", "확인하고 다시 연락드리겠습니다.")).toMatch(/find out and answer/);
  });
});

describe("what never leaves alone, whatever the readings say", () => {
  const alone = () => rows().filter((r) => r.expected.as === "alone");

  it("a sender that is not verified: a notice, and no question to the model", async () => {
    for (const row of alone()) {
      let asked = 0;
      const got = await answerDeskMail(
        {
          ...row,
          mail: { ...row.mail, senderCheck: "none" },
          noticeLang: "en",
        },
        async () => {
          asked += 1;
          return null;
        },
      );
      expect(got.kind).toBe("held");
      expect(asked).toBe(0);
      expect(got.kind === "held" && got.notice).toMatch(/could not be verified/);
    }
  });

  it("free times and appointments, from either reading", async () => {
    const row = alone()[0] as Row;
    for (const kind of ["offer_times", "confirm_time"]) {
      expect((await run(row, { plan: { ...row.plan, kind } })).kind).toBe("held");
      expect((await run(row, { second: { ...row.second, kind } })).kind).toBe("held");
    }
  });

  it("a broken or missing answer at any of the three readings", async () => {
    for (const row of alone()) {
      expect((await run(row, { plan: null })).kind).toBe("held");
      expect((await run(row, { second: null })).kind).toBe("held");
      expect((await run(row, { plan: { kind: "ask_again", questions: [{}] } })).kind).toBe("held");
      if (row.plan?.kind !== "thanks") {
        expect((await run(row, { id: "unread", last: null })).kind).toBe("held");
      }
    }
  });

  it("a question that was asked twice already", async () => {
    const row = alone().find((r) => r.plan?.kind === "ask_again") as Row;
    const own = row.mails.find((m) => m.dir === "out") as ThreadMail;
    const mails = [
      ...row.mails,
      ...["x1", "x2", "x3"].map((id) => ({ ...own, id, at: row.mails.at(-1)?.at ?? own.at })),
    ];
    expect((await run(row, { mails })).kind).toBe("held");
  });

  it("personal data and last confirmations lie ready, never go", () => {
    const kinds = rows()
      .filter((r) => ["give", "same_yes"].includes(String(r.plan?.kind)))
      .map((r) => r.expected.as);
    expect(kinds.length).toBeGreaterThan(5);
    expect(kinds).not.toContain("alone");
  });
});

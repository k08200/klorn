/**
 * The ported rules give what the benchmark gives, word for word: for the 120 made-up mails of
 * sets 30 and 31 and the readings that were paid for, what is sent alone, what lies ready (text
 * and points), what is held, and every notice. No model is asked.
 *
 * The expected values come from the benchmark itself at commit 1a3a2ec1c:
 *   npx tsx scripts/mail-flow-plan-bench.ts --set=30 --answers=…/answers/set-30.json (and 31)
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
}

const FILE = new URL("./fixtures/support-reply-sets-30-31.jsonl", import.meta.url);
/** Read anew for each use: the checks write into the readings, as in the benchmark. */
const rows = (): Row[] =>
  readFileSync(FILE, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Row);

const saved =
  (row: Row): Ask =>
  async (step) =>
    ({ first: row.plan, second: row.second, last: row.last })[step];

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

describe("parity with the benchmark (sets 30 and 31)", () => {
  it("holds the whole of both sets", () => {
    const count = (as: string) => rows().filter((r) => r.expected.as === as).length;
    expect([rows().length, count("alone"), count("ready"), count("held")]).toEqual([
      120, 34, 11, 75,
    ]);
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

  it("takes every paid answer as well formed, but the one that is not", () => {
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
    // Its "next" is the word "null" and no object. It is asked again; the mail is held either way.
    expect(broken).toEqual(["m451"]);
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
        expect((await run(row, { last: null })).kind).toBe("held");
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

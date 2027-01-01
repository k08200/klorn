import { describe, expect, it } from "vitest";
import {
  companyOf,
  type JudgedMail,
  kindOf,
  type Lesson,
  type Level,
  learnedFor,
  learnedReason,
  packSigns,
  parseLearnedReason,
  type Signs,
  type Stop,
  signsOf,
  toAsk,
  unpackSigns,
} from "../mail-state/learning.js";
import { learnedLine, questionFor } from "../mail-state/learning-words.js";
import { whyLine } from "../mail-state/why.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 1);
const none: Signs = { asks: false, money: false, day: false, knows: false };
const lesson = (over: Partial<Lesson> = {}): Lesson => ({
  at: NOW - DAY,
  address: "news@shop.example",
  kind: "s79",
  signs: none,
  state: "see",
  ...over,
});
const mail = (over: Partial<JudgedMail> = {}): JudgedMail => ({
  address: "news@shop.example",
  kind: "s79",
  state: "mine",
  signs: none,
  senderCheck: "pass",
  ring: false,
  open: false,
  guarded: false,
  ...over,
});
const to = (over: Partial<JudgedMail>, lessons: Lesson[]) =>
  learnedFor(mail(over), lessons, NOW)?.state ?? null;

describe("what the user's own moves teach", () => {
  it("one move at a sender, two at a company, three companies for everybody", () => {
    expect(to({}, [lesson()])).toBe("see");
    const other = { address: "a@shop.example" };
    expect(to(other, [lesson()])).toBeNull();
    expect(to(other, [lesson(), lesson({ address: "b@shop.example" })])).toBe("see");
    const far = ["a@one.example", "a@two.example", "a@three.example"].map((address) =>
      lesson({ address }),
    );
    expect(to({}, far.slice(0, 2))).toBeNull();
    expect(learnedFor(mail(), far, NOW)).toEqual({ state: "see", level: "everybody", sign: null });
  });

  it("people at a shared host are not one company", () => {
    expect(companyOf("a@gmail.com")).toBe("a@gmail.com");
    const lessons = ["a", "b"].map((name) => lesson({ address: `${name}@naver.com` }));
    expect(to({ address: "c@naver.com" }, lessons)).toBeNull();
  });

  it("the last word at the sender holds over the company", () => {
    const lessons = [lesson({ address: "a@shop.example" }), lesson({ address: "b@shop.example" })];
    expect(to({ state: "see" }, [...lessons, lesson({ state: "mine" })])).toBe("mine");
    expect(to({}, [...lessons, lesson({ state: "mine" })])).toBeNull();
  });

  it("a wrong one makes two rules of one", () => {
    const money = { ...none, money: true };
    const lessons = [
      lesson({ at: NOW - 3 * DAY }),
      lesson({ at: NOW - 2 * DAY }),
      lesson({ state: "mine", signs: money }),
    ];
    expect(learnedFor(mail(), lessons, NOW)).toEqual({
      state: "see",
      level: "address",
      sign: "money",
    });
    expect(to({ signs: money, state: "see" }, lessons)).toBe("mine");
  });

  it("no sign parts them: put away again only after two in a row", () => {
    const back = [lesson({ at: NOW - 3 * DAY, state: "mine" }), lesson({ at: NOW - 2 * DAY })];
    expect(to({}, back)).toBeNull();
    expect(to({}, [...back, lesson()])).toBe("see");
  });

  it("a mail that asks, or names money or a day, is not put away for one that did not", () => {
    for (const sign of ["asks", "money", "day"] as const) {
      const signs = { ...none, [sign]: true };
      expect(to({ signs }, [lesson()])).toBeNull();
      expect(to({ signs }, [lesson({ signs })])).toBe("see");
    }
  });

  it("nothing moves what warns, rings, waits, is open, or is about safety and money", () => {
    expect(to({ senderCheck: "fail" }, [lesson()])).toBeNull();
    expect(to({ ring: true }, [lesson()])).toBeNull();
    expect(to({ state: "waiting" }, [lesson()])).toBeNull();
    expect(to({ open: true }, [lesson()])).toBeNull();
    for (const kind of ["s3", "s21", "s37", "s47", "s48", "s82", "caution", "still", "rule"]) {
      expect(to({ kind }, [lesson({ kind }), lesson({ kind })]), kind).toBeNull();
    }
  });

  it("closing what was theirs to do does not say that it was nothing to do", () => {
    expect(to({}, [lesson({ state: "done" }), lesson({ state: "done" })])).toBeNull();
    const twice = [lesson({ state: "done" }), lesson({ state: "done" })];
    expect(to({ state: "see" }, twice)).toBe("done");
    expect(to({ state: "see", senderCheck: "none" }, twice)).toBeNull();
    expect(to({ state: "see" }, [lesson({ state: "waiting" })])).toBeNull();
  });

  it("done takes twice as much as any other place, at every point", () => {
    const done = (n: number, address = (i: number) => `${i}@shop.example`) =>
      Array.from({ length: n }, (_, i) => lesson({ state: "done", address: address(i) }));
    const see = { state: "see" } as const;
    expect(
      to(
        see,
        done(1, () => "news@shop.example"),
      ),
    ).toBeNull();
    expect(to(see, done(3))).toBeNull();
    expect(to(see, done(4))).toBe("done");
    expect(
      to(
        see,
        done(5, (i) => `a@shop${i}.example`),
      ),
    ).toBeNull();
    expect(
      to(
        see,
        done(6, (i) => `a@shop${i}.example`),
      ),
    ).toBe("done");
  });

  it("codes, changed accounts and look-alike addresses are never put aside", () => {
    expect(to({ guarded: true }, [lesson(), lesson()])).toBeNull();
    expect(to({ guarded: true, state: "see" }, [lesson({ state: "mine" })])).toBe("mine");
  });

  it("after a no a lesson never starts by itself again", () => {
    const ended = (level: Level, over = {}): Stop => ({
      level,
      address: "news@shop.example",
      kind: "s79",
      state: "see",
      ...over,
    });
    const find = (stop: Stop, lessons: Lesson[], over: Partial<JudgedMail> = {}) =>
      learnedFor(mail(over), lessons, NOW, [stop])?.state ?? null;
    const many = Array.from({ length: 9 }, () => lesson());
    expect(find(ended("address"), many)).toBeNull();
    // Nor by way of the company or of everybody, while others keep what they have.
    const others = ["a", "b", "c"].map((name) => lesson({ address: `x@${name}.example` }));
    expect(find(ended("address"), others)).toBeNull();
    expect(find(ended("address"), others, { address: "y@new.example" })).toBe("see");
    expect(find(ended("everybody"), others, { address: "y@new.example" })).toBeNull();
    expect(find(ended("everybody"), others, { address: "x@a.example" })).toBe("see");
    expect(find(ended("company"), [lesson({ address: "b@shop.example" }), ...many])).toBe("see");
    // Another kind, and another place, are other lessons.
    expect(find(ended("address", { kind: "s31" }), many)).toBe("see");
    const back = [lesson({ state: "mine" })];
    expect(find(ended("address"), back, { state: "see" })).toBe("mine");
  });

  it("an undecided mail: after two answers, and for that address only", () => {
    const answer = lesson({ kind: "unsure" });
    expect(to({ kind: "unsure" }, [answer])).toBeNull();
    expect(to({ kind: "unsure" }, [answer, answer])).toBe("see");
    expect(to({ kind: "unsure", address: "b@shop.example" }, [answer, answer])).toBeNull();
  });

  it("what was said long ago fades", () => {
    expect(to({}, [lesson({ at: NOW - 300 * DAY })])).toBe("see");
    expect(to({}, [lesson({ at: NOW - 400 * DAY })])).toBeNull();
  });
});

describe("what is kept and said", () => {
  it("the signs of a lesson come back whole", () => {
    for (let bits = 0; bits < 16; bits += 1) expect(packSigns(unpackSigns(bits))).toBe(bits);
  });

  it("a learned reason keeps the kind and says why in three languages", () => {
    for (const level of ["address", "company", "everybody"] as const) {
      for (const sign of [null, "asks", "money", "day", "knows"] as const) {
        const reason = learnedReason({ state: "see", level, sign }, "unsure");
        expect(reason.length).toBeLessThanOrEqual(24);
        expect(parseLearnedReason(reason)).toEqual({ level, sign, kind: "unsure" });
        expect(kindOf(reason)).toBe("unsure");
        const lines = ["ko", "en", "zh"].map((lang) => whyLine(reason, lang));
        expect(new Set(lines).size).toBe(3);
        expect(lines.every(Boolean)).toBe(true);
      }
    }
    expect(learnedLine("s79", "ko")).toBeNull();
    expect(kindOf("s79")).toBe("s79");
  });

  it("reads the signs in Korean, English and Chinese", () => {
    for (const body of [
      "3만 원을 8월 3일까지 내 주세요",
      "Please pay $30 by Friday",
      "请在明天之前支付30元",
    ]) {
      expect(signsOf("", body, false), body).toEqual({
        asks: true,
        money: true,
        day: true,
        knows: false,
      });
    }
    expect(signsOf("소식", "새 글이 올라왔습니다", true)).toEqual({ ...none, knows: true });
  });

  it("asks once per sender, the one with most first, and a few a day", () => {
    const mails = ["a", "b", "b", "c", "d"].map((name, id) => ({
      address: `${name}@x.example`,
      id,
    }));
    expect(toAsk(mails, 0).map(({ id }) => id)).toEqual([1, 0, 3]);
    expect(toAsk(mails, 2)).toHaveLength(1);
    expect(toAsk(mails, 5)).toHaveLength(0);
    for (const lang of ["ko", "en", "zh"]) {
      expect(questionFor("x.example", lang).answers.map(({ state }) => state)).toEqual([
        "mine",
        "see",
        "done",
      ]);
    }
  });
});

/** Made-up people with a taste of their own, 1,800 mails in a year; six in ten errors are put right. */
describe("a year of made-up mail", () => {
  const KINDS = [
    ["s9", "see"],
    ["s31", "see"],
    ["s33", "mine"],
    ["s42", "see"],
    ["s55", "mine"],
    ["s68", "see"],
  ] as const;
  type Case = { house: number; kind: string; signs: Signs; month: number };
  const people: Array<[string, (one: Case) => "mine" | "see" | null]> = [
    ["as the standard", () => null],
    ["offers are theirs to do", ({ kind }) => (kind === "s31" ? "mine" : null)],
    ["two senders are theirs to do", ({ house }) => (house < 2 ? "mine" : null)],
    [
      "only when it asks something",
      ({ kind, signs }) => (["s9", "s33"].includes(kind) ? (signs.asks ? "mine" : "see") : null),
    ],
    [
      "changes their mind in July",
      ({ kind, month }) =>
        month < 6 ? null : kind === "s42" ? "mine" : kind === "s55" ? "see" : null,
    ],
  ];

  function lastQuarter(wants: (one: Case) => "mine" | "see" | null, seed: number): number {
    let s = seed;
    const next = () => {
      s = (s * 1_664_525 + 1_013_904_223) % 2 ** 32;
      return s / 2 ** 32;
    };
    const lessons: Lesson[] = [];
    let wrong = 0;
    for (let i = 0; i < 1_800; i += 1) {
      const now = NOW + (i / 1_800) * 365 * DAY;
      const house = Math.floor(next() * 15);
      const [kind, state] = KINDS[Math.floor(next() * KINDS.length)] ?? KINDS[0];
      const signs = {
        asks: next() < 0.3,
        money: next() < 0.3,
        day: next() < 0.3,
        knows: false,
      };
      const right = wants({ house, kind, signs, month: Math.floor(i / 150) }) ?? state;
      const address = `news@house${house}.example`;
      const got = learnedFor(mail({ address, kind, state, signs }), lessons, now)?.state ?? state;
      if (got === right) continue;
      if (i >= 1_350) wrong += 1;
      if (next() < 0.6) lessons.push({ at: now, address, kind, signs, state: right });
    }
    return wrong / 450;
  }

  it.each(people)("%s: at most 1 in 100 wrong in the last three months", (_name, wants) => {
    const years = Array.from({ length: 20 }, (_, i) => lastQuarter(wants, i + 1));
    const mean = years.reduce((sum, one) => sum + one, 0) / years.length;
    expect(mean).toBeLessThanOrEqual(0.01);
  });
});

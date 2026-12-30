// The mail D-n chip and the reader's deadline line (DUE_HORIZON, deadline plan
// stage SD) — the pure words in packages/web/src/components/mail/due-chip-model.ts,
// and source pins that keep both behind MAIL_V3 and DUE_HORIZON.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type DueFields,
  dueChipFor,
  dueLineFor,
  dueWhen,
} from "../../../web/src/components/mail/due-chip-model";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

type Catalogue = Record<string, string>;
const translator =
  (catalogue: Catalogue) =>
  (key: string, params: Record<string, string> = {}): string => {
    const text = catalogue[key];
    if (text === undefined) throw new Error(`missing key ${key}`);
    return text.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? `{${name}}`);
  };
const tEn = translator(en as Catalogue);
const tKo = translator(ko as Catalogue);
const tZh = translator(zh as Catalogue);

// ICU puts a narrow no-break space before AM / PM: compare words, not spaces.
const flat = (text: string | null | undefined) => text?.replace(/\s/g, " ");

const block = (over: Partial<DueFields>): DueFields => ({
  due: "2026-12-18T09:00:00.000Z",
  dueBucket: "thisWeek",
  dueDays: 2,
  dueEvidence: null,
  dueSource: null,
  ...over,
});

describe("dueChipFor", () => {
  it("draws nothing without a bucket (DUE_HORIZON off sends none), or with a bad one", () => {
    expect(dueChipFor(null, tEn, "en")).toBeNull();
    expect(dueChipFor(undefined, tEn, "en")).toBeNull();
    expect(dueChipFor({ due: "2026-12-18T09:00:00.000Z" }, tEn, "en")).toBeNull();
    expect(dueChipFor(block({ dueBucket: null }), tEn, "en")).toBeNull();
    expect(dueChipFor(block({ dueBucket: "soon" as never }), tEn, "en")).toBeNull();
    expect(dueChipFor(block({ due: "not a date" }), tEn, "en")).toBeNull();
    expect(dueChipFor(block({ due: null }), tEn, "en")).toBeNull();
  });

  it("words every bucket in Korean as the plan writes them", () => {
    const zone = "Asia/Seoul";
    expect(dueChipFor(block({ dueBucket: "today", dueDays: 0 }), tKo, "ko", zone)?.label).toBe(
      "오늘 마감",
    );
    expect(dueChipFor(block({ dueBucket: "within24h", dueDays: 1 }), tKo, "ko", zone)?.label).toBe(
      "D-1",
    );
    // 2026-12-18 09:00Z is Friday 18:00 in Seoul.
    expect(dueChipFor(block({ dueBucket: "thisWeek", dueDays: 2 }), tKo, "ko", zone)?.label).toBe(
      "D-2 · 금",
    );
    // 2026-12-22 is a Tuesday.
    expect(
      dueChipFor(
        block({ dueBucket: "nextWeek", dueDays: 6, due: "2026-12-22T03:00:00.000Z" }),
        tKo,
        "ko",
        zone,
      )?.label,
    ).toBe("다음 주 화");
    expect(
      dueChipFor(
        block({ dueBucket: "later", dueDays: 14, due: "2026-12-30T03:00:00.000Z" }),
        tKo,
        "ko",
        zone,
      )?.label,
    ).toBe("12/30");
    expect(dueChipFor(block({ dueBucket: "overdue", dueDays: -2 }), tKo, "ko", zone)?.label).toBe(
      "마감 지남 · 2일",
    );
    expect(dueChipFor(block({ dueBucket: "overdue", dueDays: 0 }), tKo, "ko", zone)?.label).toBe(
      "마감 지남",
    );
  });

  it("words the buckets in English and Chinese too", () => {
    expect(dueChipFor(block({ dueBucket: "overdue", dueDays: -3 }), tEn, "en")?.label).toBe(
      "Overdue · 3d",
    );
    expect(dueChipFor(block({ dueBucket: "today", dueDays: 0 }), tEn, "en")?.label).toBe(
      "Due today",
    );
    expect(
      dueChipFor(block({ dueBucket: "thisWeek", dueDays: 2 }), tEn, "en-US", "UTC")?.label,
    ).toBe("D-2 · Fri");
    expect(
      dueChipFor(
        block({ dueBucket: "nextWeek", due: "2026-12-22T03:00:00.000Z" }),
        tZh,
        "zh-CN",
        "UTC",
      )?.label,
    ).toBe("下周二");
    expect(dueChipFor(block({ dueBucket: "today", dueDays: 0 }), tZh, "zh", "UTC")?.label).toBe(
      "今天截止",
    );
  });

  it("tones: overdue danger, today and D-1 warn, the rest neutral (never colour alone)", () => {
    const tone = (over: Partial<DueFields>) => dueChipFor(block(over), tEn, "en")?.tone;
    expect(tone({ dueBucket: "overdue", dueDays: -1 })).toBe("danger");
    expect(tone({ dueBucket: "today", dueDays: 0 })).toBe("warn");
    expect(tone({ dueBucket: "within24h", dueDays: 1 })).toBe("warn");
    expect(tone({ dueBucket: "thisWeek" })).toBe("neutral");
    expect(tone({ dueBucket: "nextWeek" })).toBe("neutral");
    expect(tone({ dueBucket: "later" })).toBe("neutral");
  });

  it("names the chip for assistive tech: the word Deadline, the label and the full date", () => {
    const chip = dueChipFor(block({ dueBucket: "within24h", dueDays: 1 }), tEn, "en-US", "UTC");
    expect(flat(chip?.aria)).toBe("Deadline: D-1, Friday, December 18 at 9:00 AM");
    const ko = dueChipFor(block({ dueBucket: "within24h", dueDays: 1 }), tKo, "ko", "Asia/Seoul");
    expect(ko?.aria.startsWith("마감: D-1, ")).toBe(true);
    expect(ko?.aria).toContain("18");
  });

  it("guards odd day counts: a missing count, a fraction, D-0 inside a later bucket", () => {
    expect(dueChipFor(block({ dueBucket: "within24h", dueDays: null }), tEn, "en")?.label).toBe(
      "D-1",
    );
    expect(
      dueChipFor(block({ dueBucket: "thisWeek", dueDays: 3.7 }), tEn, "en", "UTC")?.label,
    ).toBe("D-3 · Fri");
    expect(dueChipFor(block({ dueBucket: "overdue", dueDays: 4 }), tEn, "en")?.label).toBe(
      "Overdue",
    );
  });

  it("falls back to the browser zone when the zone is unknown, instead of throwing", () => {
    expect(() => dueChipFor(block({}), tEn, "en", "Mars/Olympus")).not.toThrow();
    expect(flat(dueWhen(new Date("2026-12-18T09:00:00.000Z"), "en-US", "UTC"))).toBe(
      "Friday, December 18 at 9:00 AM",
    );
  });
});

describe("dueLineFor", () => {
  it("states when, the chip, the source and the quote on one line", () => {
    const line = dueLineFor(
      block({
        dueBucket: "within24h",
        dueDays: 1,
        dueEvidence: "  please send it\n by Friday  ",
        dueSource: "ask",
      }),
      tEn,
      "en-US",
      "UTC",
    );
    expect(line?.chip.label).toBe("D-1");
    expect(line?.chip.tone).toBe("warn");
    expect(flat(line?.chip.aria)).toBe("Deadline: D-1, Friday, December 18 at 9:00 AM");
    expect(flat(line?.when)).toBe("Friday, December 18 at 9:00 AM");
    expect(line?.iso).toBe("2026-12-18T09:00:00.000Z");
    expect(line?.source).toBe("asked in this mail");
    expect(line?.evidence).toBe("please send it by Friday");
  });

  it("shows the day and no hour when the mail gives none", () => {
    const day = (dueTimeKnown?: boolean) =>
      dueLineFor(block({ dueTimeKnown }), tEn, "en-US", "UTC");
    expect(flat(day(false)?.when)).toBe("Friday, December 18");
    expect(flat(day(false)?.chip.aria)).toBe("Deadline: D-2 · Fri, Friday, December 18");
    // An older server does not say: as before.
    expect(flat(day()?.when)).toBe("Friday, December 18 at 9:00 AM");
    const ko = dueLineFor(block({ dueTimeKnown: false }), tKo, "ko", "Asia/Seoul");
    expect(ko?.when).toBe("12월 18일 금요일");
  });

  it("names each source and leaves an empty quote out", () => {
    const source = (dueSource: DueFields["dueSource"]) =>
      dueLineFor(block({ dueSource, dueEvidence: "   " }), tKo, "ko", "Asia/Seoul");
    expect(source("decision")?.source).toBe("Klorn이 이 메일에서 읽은 마감");
    expect(source("ask")?.source).toBe("이 메일의 요청");
    expect(source("commitment")?.source).toBe("이 스레드의 열린 약속");
    expect(source(null)?.source).toBeNull();
    expect(source("ask")?.evidence).toBeNull();
  });

  it("is null without a deadline", () => {
    expect(dueLineFor(block({ dueBucket: null, due: null }), tEn, "en")).toBeNull();
  });
});

describe("DUE_HORIZON stage SD wiring (source pins)", () => {
  const web = join(dirname(fileURLToPath(import.meta.url)), "../../../web/src");
  const read = (path: string) => readFileSync(join(web, path), "utf8");

  it("the list shows the chip only for MAIL_V3 rows and only with user.dueHorizon", () => {
    const list = read("app/email/_v2/mail-list.tsx");
    expect(list).toContain(
      "const dueChip = props.v3?.due ? dueChipFor(email.v3, t, time.locale, time.timeZone) : null;",
    );
    const page = read("app/email/_v2/mail-v2.tsx");
    expect(page).toContain("due: authUser?.dueHorizon === true,");
    // The v3 object itself exists only with MAIL_V3 on.
    expect(page).toMatch(/v3=\{\s*v3\s*\?/);
  });

  it("the reader shows the line only under MAIL_V3 with user.dueHorizon", () => {
    const reader = read("app/email/[id]/_v2/reader-v2.tsx");
    expect(reader).toContain(
      "const dueLine = props.v3?.due ? dueLineFor(reader.context?.v3, t, locale, timeZone) : null;",
    );
    const detail = read("app/email/[id]/email-detail-page.tsx");
    expect(detail).toContain("due: authUser?.dueHorizon === true,");
  });

  it("the rows draw nothing new when no chip is given", () => {
    for (const path of ["components/mail/mail-row-v3.tsx", "components/ui/mail-row.tsx"]) {
      const source = read(path);
      expect(source).toContain("{props.due}");
      expect(source).toContain("due?: ReactNode;");
    }
  });

  it("every chip and line key exists in en, ko and zh", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("mailV3.due."));
    expect(keys.length).toBe(13);
    for (const catalogue of [ko, zh] as Catalogue[]) {
      for (const key of keys) expect(catalogue[key], key).toBeTruthy();
    }
  });
});

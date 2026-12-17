/**
 * Today's "Due soon" group (DUE_DIGEST) — the pure words of a row in
 * packages/web/src/app/today/due-soon-model.ts: the D-n chip and who the item
 * is owed to, in every locale; and every key it uses exists in en, ko and zh.
 */

import type { DueSoonItem } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { dueChip, dueOriginLine, type Translate } from "../../../web/src/app/today/due-soon-model";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

function translator(dict: Record<string, string>): Translate {
  return (key, params = {}) => {
    const text = dict[key];
    if (text === undefined) throw new Error(`missing key ${key}`);
    return text.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? `{${name}}`);
  };
}

const KO = translator(ko as Record<string, string>);
const EN = translator(en as Record<string, string>);

type Chip = Pick<DueSoonItem, "dueBucket" | "dueDays">;
type Origin = Pick<DueSoonItem, "origin" | "counterpartyName" | "counterpartyEmail">;

describe("dueChip", () => {
  it.each<[Chip, string, "danger" | "warn"]>([
    [{ dueBucket: "overdue", dueDays: -3 }, "마감 지남 · 3일", "danger"],
    [{ dueBucket: "overdue", dueDays: 0 }, "마감 지남", "danger"],
    [{ dueBucket: "today", dueDays: 0 }, "오늘 마감", "warn"],
    [{ dueBucket: "within24h", dueDays: 1 }, "D-1", "warn"],
    [{ dueBucket: "within24h", dueDays: 0 }, "D-1", "warn"],
  ])("%o → %s", (item, label, tone) => {
    expect(dueChip(item, KO)).toEqual({ label, tone });
  });
});

describe("dueOriginLine", () => {
  it.each<[Origin, string | null]>([
    [
      { origin: "ask", counterpartyName: "Sarah", counterpartyEmail: "s@a.example" },
      "Sarah 님의 요청",
    ],
    [
      { origin: "ask", counterpartyName: null, counterpartyEmail: "s@a.example" },
      "s@a.example 님의 요청",
    ],
    [{ origin: "ask", counterpartyName: null, counterpartyEmail: null }, "메일 속 요청"],
    [{ origin: "promise", counterpartyName: "Sarah", counterpartyEmail: null }, "내가 한 약속"],
    [{ origin: "ledger", counterpartyName: "Sarah", counterpartyEmail: null }, "Sarah 님께 할 일"],
    [{ origin: "ledger", counterpartyName: null, counterpartyEmail: null }, null],
  ])("%o → %s", (item, line) => {
    expect(dueOriginLine(item, KO)).toBe(line);
  });

  it("reads in English too", () => {
    expect(dueChip({ dueBucket: "today", dueDays: 0 }, EN).label).toMatch(/today/i);
    expect(
      dueOriginLine({ origin: "promise", counterpartyName: null, counterpartyEmail: null }, EN),
    ).toBeTruthy();
  });
});

describe("locales", () => {
  it("every today.dueSoon key is in en, ko and zh, with the same placeholders", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("today.dueSoon."));
    expect(keys.length).toBeGreaterThanOrEqual(19);
    const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of keys) {
      for (const dict of [ko, zh] as Record<string, string>[]) {
        expect(dict[key], key).toBeTypeOf("string");
        expect(holes(dict[key]), key).toEqual(holes((en as Record<string, string>)[key]));
      }
    }
  });
});

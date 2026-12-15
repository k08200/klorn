import type { EmailListItem } from "@klorn/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEventWire } from "../../api/wire";

// In-memory Preferences + Keychain for the sealed recent-search store.
const prefs = vi.hoisted(() => new Map<string, string>());
const secrets = vi.hoisted(() => new Map<string, string>());
vi.mock("../../platform/kv", () => ({
  kv: {
    getItem: async (k: string) => prefs.get(k) ?? null,
    setItem: async (k: string, v: string) => void prefs.set(k, v),
    removeItem: async (k: string) => void prefs.delete(k),
  },
}));
vi.mock("../../platform/secure-store", () => ({
  readSecret: async (k: string) => secrets.get(k) ?? null,
  writeSecret: async (k: string, v: string) => void secrets.set(k, v),
  removeSecret: async (k: string) => void secrets.delete(k),
}));

const recent = await import("./recent-searches");
const { eventsMatching, peopleOf, searchable, searchWindow } = await import("./model");
const { nextCollapsed } = await import("../mail/MailList");
const handoff = await import("../mail/search-request");

beforeEach(() => {
  prefs.clear();
  secrets.clear();
  recent.resetRecentForTest();
});

const mail = (from: string, senderEmail: string | null = null) =>
  ({ id: from, from, senderEmail, subject: "s", date: "2026-12-15T09:00:00Z" }) as EmailListItem;

const event = (title: string, start: string, extra: Partial<CalendarEventWire> = {}) =>
  ({
    id: title,
    title,
    startTime: start,
    endTime: new Date(Date.parse(start) + 3_600_000).toISOString(),
    location: null,
    allDay: false,
    ...extra,
  }) as CalendarEventWire;

describe("recent searches", () => {
  it("newest first, no case-insensitive duplicates, at most 8, short queries ignored", () => {
    let list: string[] = [];
    for (const q of ["계약서", "Mark", "mark ", "a", "  김  하은 "])
      list = recent.nextRecent(list, q);
    expect(list).toEqual(["김 하은", "mark", "계약서"]);
    for (let i = 0; i < 12; i++) list = recent.nextRecent(list, `q${i}`);
    expect(list).toHaveLength(recent.MAX_RECENT);
    expect(list[0]).toBe("q11");
  });

  it("are sealed on the device, restored, and gone after clear", async () => {
    recent.rememberSearch("계약서 수정본");
    await vi.waitFor(() => expect(prefs.has("klorn-recent-searches-v1")).toBe(true));
    expect(prefs.get("klorn-recent-searches-v1")).not.toContain("계약서");
    recent.resetRecentForTest();
    expect(recent.recentSearches()).toEqual([]);
    await recent.loadRecent();
    expect(recent.recentSearches()).toEqual(["계약서 수정본"]);
    await recent.clearRecent();
    expect(prefs.has("klorn-recent-searches-v1")).toBe(false);
  });
});

describe("unified search model", () => {
  it("needs two characters", () => {
    expect(searchable(" a ")).toBe(false);
    expect(searchable("ab")).toBe(true);
  });

  it("people come from matching senders, one per address, most frequent first", () => {
    const rows = [
      mail("박서연 · 한빛파트너스 <seoyeon@hanbit.example>"),
      mail("Mark Chen <mark@acme.example>"),
      mail("박서연 · 한빛파트너스 <seoyeon@hanbit.example>"),
      mail("Newsletter <news@shop.example>"),
    ];
    expect(peopleOf(rows, "서연")).toEqual([{ name: "박서연", address: "seoyeon@hanbit.example" }]);
    expect(peopleOf(rows, "example").map((p) => p.address)[0]).toBe("seoyeon@hanbit.example");
    expect(peopleOf(rows, "x")).toEqual([]);
  });

  it("events: upcoming soonest first, then past most recent first", () => {
    const now = new Date("2026-12-15T09:00:00Z");
    const events = [
      event("투자자 미팅", "2026-12-01T05:00:00Z"),
      event("투자자 미팅 2차", "2026-12-20T05:00:00Z"),
      event("디자인 리뷰", "2026-12-16T05:00:00Z", { location: "투자자 라운지" }),
      event("점심", "2026-12-10T03:00:00Z"),
    ];
    expect(eventsMatching(events, "투자자", now).map((e) => e.title)).toEqual([
      "디자인 리뷰",
      "투자자 미팅 2차",
      "투자자 미팅",
    ]);
  });

  it("reads a whole-day window, 60 days back and 180 ahead", () => {
    const { start, end } = searchWindow(new Date(2026, 11, 15, 13, 7));
    expect(start).toEqual(new Date(2026, 9, 16));
    expect(end).toEqual(new Date(2027, 5, 13));
  });
});

describe("mail list header", () => {
  it("collapses past 32px only when the list really scrolls, expands near the top", () => {
    expect(nextCollapsed(false, { scrollTop: 40, scrollable: 600 }, false)).toBe(true);
    expect(nextCollapsed(false, { scrollTop: 40, scrollable: 60 }, false)).toBe(false);
    expect(nextCollapsed(true, { scrollTop: 20, scrollable: 600 }, false)).toBe(true);
    expect(nextCollapsed(true, { scrollTop: 4, scrollable: 600 }, false)).toBe(false);
    // Typing a search keeps the field in view.
    expect(nextCollapsed(true, { scrollTop: 400, scrollable: 600 }, true)).toBe(false);
  });
});

describe("mail search handoff", () => {
  it("is taken once", () => {
    const seen: string[] = [];
    const off = handoff.onMailSearchRequest(() => seen.push("asked"));
    handoff.requestMailSearch("  seoyeon@hanbit.example ");
    expect(seen).toEqual(["asked"]);
    expect(handoff.takeMailSearch()).toBe("seoyeon@hanbit.example");
    expect(handoff.takeMailSearch()).toBeNull();
    off();
  });
});

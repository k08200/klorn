// Wave 3 W3-web-keys (docs/design/redesign-2026-12/mail.md §12 W5–W7,
// chat-assistant.md §12 B4, platform-design-system.md §5 / §6.2): the mail
// action registry (packages/web/src/lib/actions), the search model
// (components/mail/search-model.ts), the palette's mail-search source, and
// source guards on the wiring — every new surface is behind MAIL_V3 (and the
// Assistant entry behind SHELL_V3 + CHAT_PANEL_V2). Run from the api suite
// because the web package has no unit-test runner (see web-hotkeys.test.ts).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  mailSearchHref,
  moveSuggestion,
  operatorSearchPath,
  parseRecent,
  pushRecent,
  quoteValue,
  RECENT_SEARCHES_MAX,
  SEARCH_LANES,
  searchChips,
  searchedState,
  searchSuggestions,
  searchTokens,
  setFlag,
  setOperator,
  setSearchedState,
  tokenOperator,
} from "../../../web/src/components/mail/search-model";
import {
  askContextForEvent,
  askContextForMails,
  mailLink,
} from "../../../web/src/lib/actions/ask-about";
import {
  ACTION_SECTION_ORDER,
  type ActionAvailability,
  actionShortcut,
  actionState,
  actionsFor,
  actionTitle,
  laneShortcut,
  MAIL_ACTIONS,
} from "../../../web/src/lib/actions/mail-actions";
import {
  decodeMailDrag,
  dragIds,
  encodeMailDrag,
  isMailDrag,
  laneDropMoves,
  MAIL_DRAG_TYPE,
  MAX_DRAG_IDS,
} from "../../../web/src/lib/actions/mail-drag";
import {
  type MailMenuHandlers,
  mailMenuSections,
  readTarget,
  selectionHeading,
} from "../../../web/src/lib/actions/mail-menu";
import {
  createHotkeyMatcher,
  HOTKEYS,
  type HotkeyContext,
  type HotkeyDef,
  type HotkeyScope,
  hotkeyBlockReason,
  hotkeyCaps,
  type KeyEventLike,
} from "../../../web/src/lib/hotkeys";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { MAIL_STATES, STATE_NAME_KEY } from "../../../web/src/lib/mail-state";
import { paletteEntries } from "../../../web/src/lib/palette";
import { mailSearchEntries } from "../../../web/src/lib/palette/sources/mail-search";
import type { PaletteContext } from "../../../web/src/lib/palette/types";
import { translateIn } from "../../../web/src/lib/translate";
import { parseMailQuery } from "../mail/mail-local-search";

const ROOT = resolve(__dirname, "../../..");
// Normalised to LF so a Windows (core.autocrlf) checkout reads the same source.
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8").replace(/\r\n/g, "\n");
/** Source without comments, so a contract is met by code, not by its doc. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const WEB = "web/src";

const t = (key: string, vars?: Record<string, string>) =>
  vars
    ? `${key}(${Object.entries(vars)
        .map(([k, v]) => `${k}=${v}`)
        .join(",")})`
    : key;

const OPEN: ActionAvailability = {
  readOnly: false,
  busy: false,
  cleanup: true,
  spam: true,
  ask: true,
};
const mail = (id: string, tier: string | null = "QUEUE", isRead = false) => ({
  id,
  tier,
  isRead,
});

describe("W5 — the action registry", () => {
  it("ids are unique and every label is an English string", () => {
    const ids = MAIL_ACTIONS.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);
    const strings = en as Record<string, string>;
    for (const def of MAIL_ACTIONS) expect(strings[def.labelKey], def.id).toBeTruthy();
  });

  it("every shortcut is read from the HOTKEYS table, never restated", () => {
    for (const def of MAIL_ACTIONS) {
      if (!def.hotkeyId) continue;
      const entry = HOTKEYS.find((hotkey) => hotkey.id === def.hotkeyId);
      expect(entry, def.id).toBeDefined();
      expect(actionShortcut(def.id)).toBe(entry?.keys[0]);
    }
    // The keys platform §6.2 gives these actions.
    expect(actionShortcut("done")).toBe("e");
    expect(actionShortcut("later")).toBe("h");
    expect(actionShortcut("reply")).toBe("r");
    expect(actionShortcut("toggleRead")).toBe("u");
    expect(actionShortcut("delete")).toBe("#");
    expect(actionShortcut("spam")).toBe("!");
    // Ask about this has no key of its own (palette and menus only).
    expect(actionShortcut("askAbout")).toBeUndefined();
    expect(actionShortcut("copyLink")).toBeUndefined();
    expect(
      ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"].map((lane) => laneShortcut(lane as never)),
    ).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("follows the context-menu order of platform §5, destructive actions last", () => {
    const order = MAIL_ACTIONS.map((def) => ACTION_SECTION_ORDER.indexOf(def.section));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const firstDestructive = MAIL_ACTIONS.findIndex((def) => def.destructive);
    expect(MAIL_ACTIONS.slice(firstDestructive).every((def) => def.destructive)).toBe(true);
    expect(MAIL_ACTIONS.map((def) => def.id)).toEqual([
      "open",
      "reply",
      "forward",
      "done",
      "later",
      "moveLane",
      "toggleRead",
      "copyLink",
      "askAbout",
      "delete",
      "spam",
    ]);
  });

  it("hides what its flag does not offer, and refuses demo / busy with a reason", () => {
    const one = [mail("a")];
    expect(actionState("delete", one, { ...OPEN, cleanup: false }).kind).toBe("hidden");
    expect(actionState("spam", one, { ...OPEN, spam: false }).kind).toBe("hidden");
    expect(actionState("askAbout", one, { ...OPEN, ask: false }).kind).toBe("hidden");
    expect(actionState("done", one, { ...OPEN, readOnly: true })).toEqual({
      kind: "disabled",
      reasonKey: "keys.reason.demo",
    });
    expect(actionState("done", one, { ...OPEN, busy: true })).toEqual({
      kind: "disabled",
      reasonKey: "keys.reason.busy",
    });
    // Forward shows only where the server offers it for the mail.
    expect(actionState("forward", one, OPEN).kind).toBe("hidden");
    expect(actionState("forward", one, { ...OPEN, forward: true }).kind).toBe("enabled");
    // Reading and asking never change the mail: demo data may still do them.
    expect(actionState("open", one, { ...OPEN, readOnly: true }).kind).toBe("enabled");
    expect(actionState("askAbout", one, { ...OPEN, readOnly: true }).kind).toBe("enabled");
    // An unsorted mail has no lane to move from.
    expect(actionState("moveLane", [mail("a", null)], OPEN)).toEqual({
      kind: "disabled",
      reasonKey: "keys.reason.notClassified",
    });
    expect(actionState("done", [], OPEN).kind).toBe("hidden");
  });

  it("a selection offers only the actions that make sense for several mails", () => {
    const several = [mail("a"), mail("b")];
    const ids = actionsFor("context", several, OPEN).map(({ def }) => def.id);
    expect(ids).not.toContain("open");
    expect(ids).not.toContain("reply");
    expect(ids).not.toContain("copyLink");
    expect(ids).toEqual(["done", "later", "moveLane", "toggleRead", "askAbout", "delete", "spam"]);
  });

  it("tooltips name the key per OS (⌘ on a Mac, Ctrl elsewhere)", () => {
    expect(actionTitle("Done", "e", (k) => hotkeyCaps(k, false))).toBe("Done (E)");
    expect(actionTitle("Search", "mod+f", (k) => hotkeyCaps(k, true))).toBe("Search (⌘+F)");
    expect(actionTitle("Search", "mod+f", (k) => hotkeyCaps(k, false))).toBe("Search (Ctrl+F)");
    expect(actionTitle("Ask", undefined, (k) => [k])).toBe("Ask");
  });
});

describe("W5/W6 — the menu drawn from the registry", () => {
  const calls: string[] = [];
  const handlers: MailMenuHandlers = {
    open: () => calls.push("open"),
    reply: () => calls.push("reply"),
    done: () => calls.push("done"),
    later: (key) => calls.push(`later:${key}`),
    moveLane: (lane) => calls.push(`lane:${lane}`),
    setRead: (isRead) => calls.push(`read:${isRead}`),
    copyLink: () => calls.push("copy"),
    askAbout: () => calls.push("ask"),
    delete: () => calls.push("delete"),
    spam: () => calls.push("spam"),
  };
  const reminders = [
    { key: "later-today", labelKey: "r.today" },
    { key: "tomorrow", labelKey: "r.tomorrow" },
  ];
  const menu = (mails: ReturnType<typeof mail>[], avail = OPEN, exclude?: never[]) =>
    mailMenuSections({
      mails,
      avail,
      t,
      handlers,
      reminders,
      laneName: (lane) => lane,
      exclude,
    });

  it("sections come in platform §5 order and items carry the registry keys", () => {
    const sections = menu([mail("a", "QUEUE")]);
    expect(sections.map((s) => s.id)).toEqual([
      "open",
      "triage",
      "later",
      "lane",
      "more",
      "assistant",
      "cleanup",
    ]);
    const item = (id: string) =>
      sections.flatMap((s) => s.items).find((candidate) => candidate.id === id);
    expect(item("done")?.shortcut).toBe("e");
    expect(item("reply")?.shortcut).toBe("r");
    expect(item("delete")?.destructive).toBe(true);
    // Only the quick Later choice has `h`.
    expect(item("later.later-today")?.shortcut).toBe("h");
    expect(item("later.tomorrow")?.shortcut).toBeUndefined();
    // Lanes are radios with 1–5; the current lane is checked.
    expect(item("lane.QUEUE")).toMatchObject({ kind: "radio", checked: true, shortcut: "3" });
    expect(item("lane.PUSH")).toMatchObject({ kind: "radio", checked: false, shortcut: "1" });
  });

  it("each item runs its own handler", () => {
    calls.length = 0;
    for (const section of menu([mail("a", "QUEUE", false)])) {
      for (const item of section.items) item.onSelect?.();
    }
    expect(calls).toEqual([
      "open",
      "reply",
      "done",
      "later:later-today",
      "later:tomorrow",
      "lane:PUSH",
      "lane:MEETING",
      "lane:QUEUE",
      "lane:INFO",
      "lane:SILENT",
      "read:true",
      "copy",
      "ask",
      "delete",
      "spam",
    ]);
  });

  it("the read item says what it will do, for one mail and a selection", () => {
    expect(readTarget([mail("a", "QUEUE", true)])).toBe(false);
    expect(readTarget([mail("a", "QUEUE", true), mail("b", "QUEUE", false)])).toBe(true);
    const label = (mails: ReturnType<typeof mail>[]) =>
      menu(mails)
        .flatMap((s) => s.items)
        .find((item) => item.id === "toggleRead")?.label;
    expect(label([mail("a", "QUEUE", true)])).toBe("mailV2.row.markUnread");
    expect(label([mail("a", "QUEUE", false)])).toBe("mailV2.row.markRead");
  });

  it("a refused action is shown disabled with its reason, not hidden", () => {
    const done = menu([mail("a")], { ...OPEN, readOnly: true })
      .flatMap((s) => s.items)
      .find((item) => item.id === "done");
    expect(done).toMatchObject({ disabled: true, hint: "keys.reason.demo" });
  });

  it("a surface can leave actions out (the reader has no Open)", () => {
    const ids = menu([mail("a")], OPEN, ["open"] as never[]).flatMap((s) =>
      s.items.map((i) => i.id),
    );
    expect(ids).not.toContain("open");
    expect(ids).toContain("reply");
  });

  it("a selection's menu says how many", () => {
    expect(selectionHeading(1, t)).toBeUndefined();
    expect(selectionHeading(3, t)).toBe("mailV3.action.selected(count=3)");
  });
});

describe("W5 — the new keys in the HOTKEYS table", () => {
  const ctx = (scopes: HotkeyScope[], triage = true): HotkeyContext => ({
    triage,
    scopes: new Set<HotkeyScope>(["global", ...scopes]),
  });
  const key = (k: string, extra: Partial<KeyEventLike> = {}): KeyEventLike => ({
    key: k,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...extra,
  });
  const match = (event: KeyEventLike, scopes: HotkeyScope[], triage = true) => {
    const c = ctx(scopes, triage);
    const result = createHotkeyMatcher().feed(event, null, (def: HotkeyDef) => def.enabled(c), 0);
    return result.kind === "match" ? result.def.id : result.kind;
  };

  it("h u # Delete ! answer in the list and the reader", () => {
    for (const scope of ["mail-list", "mail-detail"] as HotkeyScope[]) {
      expect(match(key("h"), [scope])).toBe("mail.later");
      expect(match(key("u"), [scope])).toBe("mail.toggleRead");
      expect(match(key("#", { shiftKey: true }), [scope])).toBe("mail.delete");
      expect(match(key("Delete"), [scope])).toBe("mail.delete");
      expect(match(key("!", { shiftKey: true }), [scope])).toBe("mail.spam");
    }
    // Shift+3 is #, never lane 3.
    expect(match(key("3", { shiftKey: true }), ["mail-list"])).toBe("none");
  });

  it("[ and ] move the lane filter in the list only", () => {
    expect(match(key("["), ["mail-list"])).toBe("lane.filter.prev");
    expect(match(key("]"), ["mail-list"])).toBe("lane.filter.next");
    // Navigation, not a lane move: the "lane" group stays the five moves 1–5.
    for (const id of ["lane.filter.prev", "lane.filter.next"]) {
      expect(HOTKEYS.find((def) => def.id === id)?.group).toBe("navigate");
    }
    expect(match(key("]"), ["mail-detail"])).toBe("none");
  });

  it("Ctrl/⌘+F focuses mail search; inside a text field it stays the browser's find", () => {
    expect(match(key("f", { ctrlKey: true }), ["mail-list"])).toBe("mail.search");
    expect(match(key("f", { metaKey: true }), ["mail-list"])).toBe("mail.search");
    expect(match(key("/"), ["mail-list"])).toBe("mail.search");
    // Plain f is not search (Forward territory in §6.2, not a web key yet).
    expect(match(key("f"), ["mail-list"])).toBe("none");
    expect(hotkeyBlockReason(key("f", { ctrlKey: true }), { tagName: "INPUT" }, false)).toBe(
      "typing",
    );
    // Outside Mail the browser keeps Ctrl/⌘+F.
    expect(match(key("f", { ctrlKey: true }), [])).toBe("none");
  });

  it("every new single key needs KEYBOARD_TRIAGE (WCAG 2.1.4)", () => {
    for (const k of ["h", "u", "#", "!", "[", "]"]) {
      expect(match(key(k), ["mail-list"], false)).toBe("none");
    }
  });

  it("Ask about this is a palette action with no key", () => {
    const def = HOTKEYS.find((entry) => entry.id === "assistant.askAbout");
    expect(def).toMatchObject({ keys: [], palette: true, group: "assistant" });
    for (const entry of ["mail.later", "mail.toggleRead", "mail.delete", "mail.spam"]) {
      expect(HOTKEYS.find((d) => d.id === entry)?.palette, entry).toBe(true);
    }
  });

  it("every label key exists in en, ko and zh", () => {
    for (const def of HOTKEYS) {
      for (const locale of [en, ko, zh] as Record<string, string>[]) {
        expect(locale[def.labelKey], def.labelKey).toBeTruthy();
      }
    }
    for (const locale of [en, ko, zh] as Record<string, string>[]) {
      expect(locale["keys.group.assistant"]).toBeTruthy();
    }
  });
});

describe("W6 — drag rows onto a lane", () => {
  const order = ["a", "b", "c", "d"];

  it("drags the grabbed row, or the whole selection when it is part of it", () => {
    expect(dragIds("b", new Set(), order)).toEqual(["b"]);
    expect(dragIds("b", new Set(["d"]), order)).toEqual(["b"]);
    expect(dragIds("b", new Set(["d", "b"]), order)).toEqual(["b", "d"]);
  });

  it("the payload round-trips and anything else decodes to nothing", () => {
    expect(decodeMailDrag(encodeMailDrag(["a", "b"]))).toEqual(["a", "b"]);
    expect(decodeMailDrag(JSON.stringify({ ids: ["a", "a", 3, "", "b"] }))).toEqual(["a", "b"]);
    for (const junk of [null, "", "nope", "[]", '{"ids":"a"}', "https://evil.example"]) {
      expect(decodeMailDrag(junk)).toEqual([]);
    }
    const many = Array.from({ length: MAX_DRAG_IDS + 50 }, (_, i) => `m${i}`);
    expect(decodeMailDrag(encodeMailDrag(many))).toHaveLength(MAX_DRAG_IDS);
  });

  it("a lane accepts only mail-row drags", () => {
    expect(isMailDrag([MAIL_DRAG_TYPE, "text/uri-list"])).toBe(true);
    expect(isMailDrag(["text/uri-list", "Files"])).toBe(false);
    expect(isMailDrag(null)).toBe(false);
  });

  it("a drop moves only sorted mail that is not already in the lane", () => {
    const rows = [
      { id: "a", tier: "QUEUE" },
      { id: "b", tier: "INFO" },
      { id: "c", tier: null },
      { id: "d", tier: "QUEUE" },
    ];
    expect(laneDropMoves(rows, ["a", "b", "c", "x"], "INFO").map((r) => r.id)).toEqual(["a"]);
  });
});

describe("B4 — Ask about this", () => {
  it("one mail is an email chip with its thread and its account", () => {
    expect(
      askContextForMails(
        [{ id: "m1", subject: " Quote ", threadId: "t1", linkedInboxAccountId: "acct" }],
        t,
      ),
    ).toEqual({ kind: "email", emailId: "m1", threadId: "t1", label: "Quote", account: "acct" });
    expect(askContextForMails([{ id: "m1", subject: "" }], t)).toMatchObject({
      label: "mailV2.noSubject",
      account: null,
      threadId: null,
    });
  });

  it("a selection is an emails chip, de-duplicated and capped at the server's 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}` }));
    const context = askContextForMails([...many, { id: "m0" }], t);
    expect(context?.kind).toBe("emails");
    if (context?.kind !== "emails") throw new Error("emails");
    expect(context.emailIds).toHaveLength(20);
    expect(context.label).toBe("mailV3.action.askSelection(count=20)");
    expect(askContextForMails([], t)).toBeNull();
  });

  it("an event is an event chip; a mail link is the reader route", () => {
    expect(askContextForEvent({ id: "e1", title: " Standup " })).toEqual({
      kind: "event",
      eventId: "e1",
      label: "Standup",
    });
    expect(mailLink("https://app.klorn.ai/", "a b")).toBe("https://app.klorn.ai/email/a%20b");
  });
});

describe("W7 — the search model", () => {
  it("tokenizes like the server, keeping quoted phrases whole", () => {
    expect(searchTokens('from:"anna lee" has:attachment "big deal" -spam')).toEqual([
      'from:"anna lee"',
      "has:attachment",
      '"big deal"',
      "-spam",
    ]);
    expect(tokenOperator('from:"anna lee"')).toEqual({ op: "from", value: "anna lee" });
    expect(tokenOperator("hello")).toEqual({ op: "", value: "hello" });
    expect(quoteValue("Work Mail")).toBe('"Work Mail"');
  });

  it("chips read the query; the last token of a kind wins", () => {
    expect(
      searchChips("invoice account:Work lane:info has:attachment is:unread newer_than:7d"),
    ).toEqual({
      account: "Work",
      lane: "info",
      hasAttachment: true,
      unread: true,
      date: "7d",
    });
    expect(searchChips("lane:push lane:queue is:unread is:read").lane).toBe("queue");
    expect(searchChips("is:unread is:read").unread).toBe(false);
    expect(searchChips("lane:auto").lane).toBeNull();
    expect(searchChips("after:2026/12/01").date).toBe("after:2026/12/01");
  });

  it("chips rewrite the query, two-way", () => {
    expect(setOperator("invoice lane:push", "lane", "info")).toBe("invoice lane:info");
    expect(setOperator("invoice lane:push", "lane", null)).toBe("invoice");
    expect(setOperator("x", "account", "Work Mail")).toBe('x account:"Work Mail"');
    // The Date chip owns the whole date family.
    expect(setOperator("x after:2026/01/01 older_than:1y", "newer_than", "7d")).toBe(
      "x newer_than:7d",
    );
    expect(setFlag("x", "has:attachment", true)).toBe("x has:attachment");
    expect(setFlag("x has:attachments", "has:attachment", false)).toBe("x");
    expect(setFlag("x is:read", "is:unread", true)).toBe("x is:unread");
    expect(setFlag("x is:unread", "is:unread", false)).toBe("x");
    // A chip round-trip reads back what it wrote.
    const q = setFlag(setOperator("report", "lane", "meeting"), "is:unread", true);
    expect(searchChips(q)).toMatchObject({ lane: "meeting", unread: true });
  });

  it("what the chips write, the API understands (same operators, nothing ignored)", () => {
    let q = "quarterly";
    q = setOperator(q, "account", "Work Mail");
    q = setOperator(q, "lane", "meeting");
    q = setFlag(q, "has:attachment", true);
    q = setFlag(q, "is:unread", true);
    q = setOperator(q, "newer_than", "1m");
    const parsed = parseMailQuery(q, new Date("2026-12-16T00:00:00Z"), { listOperators: true });
    expect(parsed.ignored).toEqual([]);
    expect(parsed.accounts).toEqual(["Work Mail"]);
    expect(parsed.lanes).toEqual(["MEETING"]);
    expect(parsed.hasAttachment).toBe(true);
    expect(parsed.unread).toBe(true);
    expect(parsed.after).toBeInstanceOf(Date);
    expect(parsed.text).toEqual(["quarterly"]);
    // Every lane the chip offers is one the server knows.
    for (const lane of SEARCH_LANES) {
      expect(parseMailQuery(`lane:${lane}`, new Date(), { listOperators: true }).ignored).toEqual(
        [],
      );
    }
  });

  it("suggests operators, then their values, and recent searches on an empty field", () => {
    const sources = { accounts: ["Work", "me@icloud.com", "Side Gig"], recent: ["from:anna"] };
    const empty = searchSuggestions("", sources);
    expect(empty[0]).toMatchObject({ kind: "recent", label: "from:anna", submit: true });
    expect(empty.some((s) => s.label === "from:")).toBe(true);
    // A recent query that contains the text comes first, then the matching operator.
    expect(searchSuggestions("fr", sources).map((s) => s.label)).toEqual(["from:anna", "from:"]);
    expect(searchSuggestions("invoice fr", sources)[0]).toMatchObject({
      label: "from:",
      next: "invoice from:",
      submit: false,
    });
    expect(searchSuggestions("ha", sources)[0]).toMatchObject({
      label: "has:attachment",
      next: "has:attachment ",
    });
    expect(searchSuggestions("lane:", sources).map((s) => s.label)).toEqual(
      SEARCH_LANES.map((lane) => `lane:${lane}`),
    );
    expect(searchSuggestions("x lane:me", sources)[0].next).toBe("x lane:meeting ");
    expect(searchSuggestions("account:s", sources).map((s) => s.label)).toEqual([
      'account:"Side Gig"',
    ]);
    expect(searchSuggestions("is:", sources).map((s) => s.label)).toEqual(["is:unread", "is:read"]);
    expect(searchSuggestions("", sources, 3)).toHaveLength(3);
  });

  it("with the four states it offers and reads their words, and the API takes each", () => {
    for (const locale of ["ko", "en", "zh"] as const) {
      const names = Object.fromEntries(
        MAIL_STATES.map((state) => [state, translateIn(locale, STATE_NAME_KEY[state])]),
      ) as Record<(typeof MAIL_STATES)[number], string>;
      const own = { accounts: [], recent: [], stateNames: names };
      const offered = searchSuggestions("state:", own);
      expect(offered).toHaveLength(4);
      expect(searchSuggestions("sta", own)[0].label).toBe("state:");
      expect(searchSuggestions("lane:", own)).toEqual([]);
      offered.forEach(({ next }, index) => {
        const state = MAIL_STATES[index];
        expect(searchedState(next, names)).toBe(state);
        expect(
          parseMailQuery(next, new Date(), { listOperators: true, states: true }),
        ).toMatchObject({ states: [state], ignored: [], text: [] });
      });
      const set = setSearchedState("invoice lane:push", names.mine);
      expect(searchedState(set, names)).toBe("mine");
      expect(set).not.toContain("lane:");
      expect(setSearchedState(set, null)).toBe("invoice");
    }
    expect(searchSuggestions("state:", { accounts: [], recent: [] })).toEqual([]);
  });

  it("↓/↑ move through the suggestions and back to the typed text", () => {
    expect(moveSuggestion(-1, 1, 3)).toBe(0);
    expect(moveSuggestion(2, 1, 3)).toBe(-1);
    expect(moveSuggestion(-1, -1, 3)).toBe(2);
    expect(moveSuggestion(0, -1, 3)).toBe(-1);
    expect(moveSuggestion(0, 1, 0)).toBe(-1);
  });

  it("recent searches: newest first, de-duplicated, capped, robust to junk", () => {
    expect(pushRecent(["a", "b"], " b ")).toEqual(["b", "a"]);
    expect(pushRecent([], "  ")).toEqual([]);
    const many = Array.from({ length: 9 }, (_, i) => `q${i}`).reduce<string[]>(
      (list, q) => pushRecent(list, q),
      [],
    );
    expect(many).toHaveLength(RECENT_SEARCHES_MAX);
    expect(many[0]).toBe("q8");
    expect(parseRecent('["a",1,"b"]')).toEqual(["a", "b"]);
    expect(parseRecent("{")).toEqual([]);
    expect(parseRecent(null)).toEqual([]);
  });

  it("the list request is q (+ the account facet), never a param the API refuses next to it", () => {
    const path = operatorSearchPath(
      { search: " from:anna lane:info ", account: "acct1", filter: "unread" },
      2,
    );
    expect(path).toBe("/api/email?q=from%3Aanna+lane%3Ainfo&page=2&inbox=acct1");
    const params = new URL(`https://x${path}`).searchParams;
    for (const refused of ["tier", "window", "threads", "hideHandled", "search", "filter"]) {
      expect(params.has(refused), refused).toBe(false);
    }
    expect(operatorSearchPath({ search: "x", account: "all", filter: "none" }, 1)).toBe(
      "/api/email?q=x&page=1",
    );
    expect(operatorSearchPath({ search: "  ", account: "all", filter: "none" }, 1)).toBeNull();
    // The legacy Threads filter keeps its own endpoint.
    expect(operatorSearchPath({ search: "x", account: "all", filter: "threads" }, 1)).toBeNull();
    expect(mailSearchHref(" from:anna ")).toBe("/email?q=from%3Aanna");
    expect(mailSearchHref("")).toBe("/email");
  });
});

describe("W7 — the palette's “Search mail for …”", () => {
  const ctx = (query: string, user: PaletteContext["user"]): PaletteContext => ({
    query,
    t,
    user,
    actions: [],
  });

  it("is a shareable /email?q= route, only with MAIL_V3 (v2 + v3)", () => {
    expect(mailSearchEntries(ctx("from:anna", { mailV2: true, mailV3: true }))).toEqual([
      {
        id: "search.mail",
        group: "search",
        label: "mailV3.search.palette(query=from:anna)",
        echo: true,
        target: { kind: "route", href: "/email?q=from%3Aanna" },
      },
    ]);
    expect(mailSearchEntries(ctx("from:anna", { mailV2: true }))).toEqual([]);
    expect(mailSearchEntries(ctx("from:anna", { mailV3: true }))).toEqual([]);
    expect(mailSearchEntries(ctx("   ", { mailV2: true, mailV3: true }))).toEqual([]);
    expect(mailSearchEntries(ctx("x", null))).toEqual([]);
  });

  it("is one of the palette's sources", () => {
    const ids = paletteEntries(ctx("invoice", { mailV2: true, mailV3: true })).map((e) => e.id);
    expect(ids).toContain("search.mail");
  });
});

describe("wiring: every new surface is gated, and the old paths are unchanged", () => {
  it("the list mounts the new keys, the row menu, drag and search only under MAIL_V3", () => {
    const list = code(read(`${WEB}/app/email/_v2/mail-v2.tsx`));
    expect(list).toMatch(/extra: v3\s*\?\s*\{/);
    expect(list).toMatch(/const askAbout = v3 \? ask : null;/);
    expect(list).toMatch(/useRowDrag\(\{ enabled: v3 && finePointer && !isDemo,/);
    expect(list).toMatch(/const urlQuery = v3 \? \(searchParams\?\.get\("q"\) \?\? null\) : null;/);
    expect(list).toMatch(/\{v3 && search && filter !== "threads" && \(\s*<SearchChipRow/);
    // Delete and spam keys exist only under their clean-up flags.
    expect(list).toMatch(/deleteMail: flags\.cleanup \?/);
    expect(list).toMatch(/spam:\s*flags\.cleanup && flags\.spam\s*\?/);
  });

  it("a row gets its menu and drag only through the v3 props", () => {
    const rows = code(read(`${WEB}/app/email/_v2/mail-list.tsx`));
    expect(rows).toMatch(/const menu = props\.v3\?\.contextMenu\?\.\(email\) \?\? null;/);
    expect(rows).toMatch(
      /const drag = props\.readOnly \? null : \(props\.v3\?\.drag\?\.\(email\) \?\? null\);/,
    );
  });

  it("the header keeps its plain search field unless v3 passes one", () => {
    const header = code(read(`${WEB}/app/email/_v2/mail-header.tsx`));
    expect(header).toMatch(/\{props\.v3\?\.search \? \(/);
    expect(header).toMatch(/onSubmit=\{submitSearch\}/);
  });

  it("the search field is an ARIA combobox and never sends from the Ask row", () => {
    const bar = code(read(`${WEB}/components/mail/search-bar.tsx`));
    expect(bar).toMatch(/role="combobox"/);
    expect(bar).toMatch(/aria-activedescendant=/);
    expect(bar).toMatch(/role="listbox"/);
    expect(bar).toMatch(/aria-pressed=\{chips\.hasAttachment\}/);
    expect(bar).not.toMatch(/apiFetch/);
  });

  it("the lane switcher accepts only mail-row drops, and only with onDropMail", () => {
    const lanes = code(read(`${WEB}/components/mail/lane-switcher.tsx`));
    expect(lanes).toMatch(/if \(!onDropMail \|\| lane === "ALL" \|\| disabled\) return \{\};/);
    expect(lanes).toMatch(/if \(!isMailDrag\(event\.dataTransfer\.types\)\) return;/);
  });

  it("Ask about this needs the SHELL_V3 panel and CHAT_PANEL_V2", () => {
    const hook = code(read(`${WEB}/lib/actions/use-ask-about.ts`));
    expect(hook).toMatch(/return panel && features\.panelV2 === true \? ask : null;/);
    const reader = code(read(`${WEB}/app/email/[id]/email-detail-page.tsx`));
    expect(reader).toMatch(/const askAbout = mailV3 \? ask : null;/);
    const calendar = code(read(`${WEB}/components/calendar/calendar-v2.tsx`));
    expect(calendar).toMatch(/contextMenu=\{\s*askAbout\s*\?/);
  });

  it("the reader's menu is v3 only and sits on the header, not the mail body", () => {
    const reader = code(read(`${WEB}/app/email/[id]/_v2/reader-v2.tsx`));
    expect(reader).toMatch(/<ReaderMenu\s+enabled=\{Boolean\(props\.v3\) && !states\}/);
    expect(reader).toMatch(/if \(!props\.enabled\) return <>\{props\.children\}<\/>;/);
    expect(reader).toMatch(/exclude: \["open"\]/);
  });

  it("the shortcut sheet draws keys with Kbd and skips key-less actions", () => {
    const sheet = code(read(`${WEB}/components/shortcut-sheet.tsx`));
    expect(sheet).toMatch(/<Kbd keys=\{keys\} \/>/);
    expect(sheet).toMatch(/def\.keys\.length === 0/);
    const palette = code(read(`${WEB}/components/shell-v3/command-palette-v3.tsx`));
    expect(palette).toMatch(/sublabel: def\.keys\[0\] \? hotkeyCaps\(def\.keys\[0\], isMac\)/);
  });
});

describe("i18n: the new strings in en, ko and zh", () => {
  const NEW =
    /^(keys\.(later|toggleRead|delete|spam|laneFilter\.|askAbout|group\.assistant)|actions\.|mailV3\.(action|drag|search)\.)/;
  const keysOf = (locale: Record<string, string>) =>
    Object.keys(locale)
      .filter((key) => NEW.test(key))
      .sort();

  it("the three locales hold the same keys, none empty", () => {
    const enKeys = keysOf(en as Record<string, string>);
    expect(enKeys.length).toBeGreaterThan(40);
    expect(keysOf(ko as Record<string, string>)).toEqual(enKeys);
    expect(keysOf(zh as Record<string, string>)).toEqual(enKeys);
    for (const locale of [en, ko, zh] as Record<string, string>[]) {
      for (const key of enKeys) expect(locale[key]?.trim(), key).toBeTruthy();
    }
  });

  it("every key the new sources use exists", () => {
    const strings = en as Record<string, string>;
    for (const path of [
      `${WEB}/components/mail/search-bar.tsx`,
      `${WEB}/components/mail/search-model.ts`,
      `${WEB}/app/email/_v2/row-context-menu.tsx`,
      `${WEB}/app/email/_v2/mail-v2.tsx`,
      `${WEB}/app/email/[id]/_v2/reader-v2.tsx`,
      `${WEB}/components/calendar/calendar-v2.tsx`,
      `${WEB}/lib/actions/ask-about.ts`,
      `${WEB}/lib/actions/mail-actions.ts`,
      `${WEB}/lib/palette/sources/mail-search.ts`,
    ]) {
      for (const [, key] of read(path).matchAll(
        /["'`]((?:mailV3|keys|actions)\.[A-Za-z.]+)["'`]/g,
      )) {
        expect(strings[key], `${path}: ${key}`).toBeTruthy();
      }
    }
  });

  it("no retired lane name reaches the new copy", () => {
    for (const locale of [en, ko, zh] as Record<string, string>[]) {
      for (const key of keysOf(locale)) expect(locale[key]).not.toMatch(/\b(AUTO|CALL)\b/);
    }
  });
});

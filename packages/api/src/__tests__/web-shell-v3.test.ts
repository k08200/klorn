// Pins the SHELL_V3 web shell (docs/design/redesign-2026-12/shell-ia.md §3,
// §5.1, §8, §11): the pure model in packages/web/src/lib/shell-v3.ts, the
// command palette frame in lib/palette/**, the SplitPane end anchor the
// Assistant panel uses, and source guards on the shell wiring (the flag gate,
// the one mod+J handler, the device classes). Run from the api suite because
// the web package has no unit-test runner (see web-hotkeys.test.ts).

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { InboxOption } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { splitKeyFor, splitSizeAt } from "../../../web/src/components/ui/primitive-logic";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import {
  flattenSections,
  moveActive,
  type PaletteContext,
  type PaletteEntry,
  paletteEntries,
  paletteScore,
  paletteSections,
  rankPalette,
} from "../../../web/src/lib/palette";
import { ASK_MAX_CHARS, askEntries } from "../../../web/src/lib/palette/sources/ask";
import { goEntries } from "../../../web/src/lib/palette/sources/go";
import { settingsEntries } from "../../../web/src/lib/palette/sources/settings";
import {
  ASSISTANT_PANEL,
  accountChipModel,
  accountName,
  BELL_TABS,
  bellTabForKey,
  isNavItemActive,
  NEEDS_YOU_ACTION_KEY,
  needsYouBadgeText,
  panelModeFor,
  seededComposerInput,
  shellV3Nav,
  shellV3On,
  shellV3Tabs,
  titleWithNeedsYou,
} from "../../../web/src/lib/shell-v3";

const WEB = resolve(__dirname, "../../../web/src");
const read = (path: string) => readFileSync(resolve(WEB, path), "utf8");

describe("shellV3On", () => {
  it("is on only for an explicit shellV3 on top of UNIFIED_HOME", () => {
    expect(shellV3On({ shellV3: true, unifiedHome: true })).toBe(true);
    expect(shellV3On({ shellV3: true, unifiedHome: false })).toBe(false);
    expect(shellV3On({ shellV3: true })).toBe(false);
    expect(shellV3On({ shellV3: false, unifiedHome: true })).toBe(false);
    expect(shellV3On({ unifiedHome: true })).toBe(false);
    expect(shellV3On(null)).toBe(false);
    expect(shellV3On(undefined)).toBe(false);
  });
});

describe("the one number badge", () => {
  it("shows nothing at zero or unknown, the number to 99, then 99+", () => {
    expect(needsYouBadgeText(0)).toBe("");
    expect(needsYouBadgeText(-3)).toBe("");
    expect(needsYouBadgeText(null)).toBe("");
    expect(needsYouBadgeText(undefined)).toBe("");
    expect(needsYouBadgeText(Number.NaN)).toBe("");
    expect(needsYouBadgeText(1)).toBe("1");
    expect(needsYouBadgeText(99)).toBe("99");
    expect(needsYouBadgeText(100)).toBe("99+");
  });

  it("puts the count in front of the tab title, idempotently", () => {
    expect(titleWithNeedsYou("Today — Klorn", 4)).toBe("(4) Today — Klorn");
    expect(titleWithNeedsYou("(4) Today — Klorn", 5)).toBe("(5) Today — Klorn");
    expect(titleWithNeedsYou("(99+) Mail — Klorn", 2)).toBe("(2) Mail — Klorn");
    expect(titleWithNeedsYou("(4) Today — Klorn", 0)).toBe("Today — Klorn");
    expect(titleWithNeedsYou("Today — Klorn", null)).toBe("Today — Klorn");
    expect(titleWithNeedsYou("Today — Klorn", 250)).toBe("(99+) Today — Klorn");
    // A title that merely contains parentheses is left alone.
    expect(titleWithNeedsYou("Plan (Pro) — Klorn", 0)).toBe("Plan (Pro) — Klorn");
  });
});

describe("the Assistant panel", () => {
  it("pushes from 1200px, overlays from 600px, and is a page below", () => {
    expect(panelModeFor(1600)).toBe("push");
    expect(panelModeFor(1200)).toBe("push");
    expect(panelModeFor(1199)).toBe("overlay");
    expect(panelModeFor(600)).toBe("overlay");
    expect(panelModeFor(599)).toBe("page");
    expect(panelModeFor(320)).toBe("page");
  });

  it("is 360px by default inside sane bounds", () => {
    expect(ASSISTANT_PANEL.defaultSize).toBe(360);
    expect(ASSISTANT_PANEL.min).toBeLessThanOrEqual(ASSISTANT_PANEL.defaultSize);
    expect(ASSISTANT_PANEL.max).toBeGreaterThanOrEqual(ASSISTANT_PANEL.defaultSize);
    expect(ASSISTANT_PANEL.storageKey).toBe("assistant");
  });
});

describe("nav destinations", () => {
  const unified = { shellV3: true, unifiedHome: true };

  it("is Today · Mail · Calendar, with the badge on Today only", () => {
    const nav = shellV3Nav(unified);
    expect(nav.map((item) => item.href)).toEqual(["/today", "/email", "/calendar"]);
    expect(nav.filter((item) => item.needsYou).map((item) => item.href)).toEqual(["/today"]);
    // No Assistant, Approvals, Briefing or Activity destination on a wide screen.
    for (const item of nav) expect(item.href.startsWith("/assistant")).toBe(false);
  });

  it("adds Files once a drive source exists", () => {
    expect(shellV3Nav({ ...unified, files: true }).map((item) => item.href)).toEqual([
      "/today",
      "/email",
      "/calendar",
      "/files",
    ]);
  });

  it("gives the phone an Assistant tab last, opening the chat page", () => {
    const tabs = shellV3Tabs(unified);
    expect(tabs.map((tab) => tab.labelKey)).toEqual([
      "nav.v2.today",
      "nav.mail",
      "nav.calendar",
      "nav.assistant",
    ]);
    expect(tabs.at(-1)?.href).toBe("/assistant/chat");
    expect(shellV3Tabs({ ...unified, files: true })).toHaveLength(5);
    expect(shellV3Tabs({ ...unified, files: true }).at(-1)?.labelKey).toBe("nav.assistant");
  });

  it("lights an item on its route and below it, not on a lookalike", () => {
    const [today, mail] = shellV3Nav(unified);
    expect(isNavItemActive("/today", today)).toBe(true);
    expect(isNavItemActive("/email/abc", mail)).toBe(true);
    expect(isNavItemActive("/emailx", mail)).toBe(false);
    const assistant = shellV3Tabs(unified).at(-1);
    if (!assistant) throw new Error("no assistant tab");
    expect(isNavItemActive("/assistant/approvals", assistant)).toBe(true);
    expect(isNavItemActive("/chat", assistant)).toBe(true);
  });
});

describe("the bell's tabs", () => {
  it("are For you then Activity, moved by arrows with wrap, Home and End", () => {
    expect(BELL_TABS).toEqual(["forYou", "activity"]);
    expect(bellTabForKey("forYou", "ArrowRight")).toBe("activity");
    expect(bellTabForKey("activity", "ArrowRight")).toBe("forYou");
    expect(bellTabForKey("forYou", "ArrowLeft")).toBe("activity");
    expect(bellTabForKey("activity", "Home")).toBe("forYou");
    expect(bellTabForKey("forYou", "End")).toBe("activity");
    expect(bellTabForKey("forYou", "Enter")).toBeNull();
  });
});

describe("the account chip", () => {
  const inbox = (row: Partial<InboxOption>): InboxOption => ({
    id: null,
    email: "me@gmail.com",
    kind: "primary",
    needsReconnect: false,
    provider: "GOOGLE",
    purpose: null,
    ...row,
  });

  it("names an account by its own label, else the address, else the provider", () => {
    expect(accountName(inbox({ label: "Work" }))).toBe("Work");
    expect(accountName(inbox({ label: "   " }))).toBe("me@gmail.com");
    expect(accountName(inbox({ label: null, email: null, provider: "NAVER" }))).toBe("NAVER");
  });

  it("counts accounts and names the first one that needs sign-in", () => {
    const model = accountChipModel([
      inbox({ label: "Personal" }),
      inbox({ id: "a", kind: "linked", email: "a@work.com", label: "Work", needsReconnect: true }),
      inbox({ id: "b", kind: "linked", email: "b@naver.com", needsReconnect: true }),
    ]);
    expect(model.count).toBe(3);
    expect(model.problem).toBe("Work");
    expect(model.names).toEqual(["Personal", "Work", "b@naver.com"]);
    expect(accountChipModel([inbox({})]).problem).toBeNull();
    expect(accountChipModel([]).count).toBe(0);
  });

  it("stacks at most five names", () => {
    const many = Array.from({ length: 7 }, (_, i) => inbox({ id: `x${i}`, email: `${i}@x.com` }));
    expect(accountChipModel(many).names).toHaveLength(5);
    expect(accountChipModel(many).count).toBe(7);
  });
});

// ── Palette frame ────────────────────────────────────────────────────────

const t = (key: string, vars?: Record<string, string>) => {
  let text = (en as Record<string, string>)[key] ?? key;
  for (const [name, value] of Object.entries(vars ?? {})) text = text.replace(`{${name}}`, value);
  return text;
};

function ctx(partial: Partial<PaletteContext> = {}): PaletteContext {
  return {
    query: "",
    t,
    user: { unifiedHome: true, shellV3: true },
    actions: [],
    ...partial,
  };
}

const route = (id: string, label: string, extra: Partial<PaletteEntry> = {}): PaletteEntry => ({
  id,
  group: "go",
  label,
  target: { kind: "route", href: `/${id}` },
  ...extra,
});

describe("palette ranking", () => {
  it("scores prefix over word start over substring over hint-only", () => {
    const entry = route("settings", "Notification settings", {
      sublabel: "Alerts and quiet hours",
    });
    expect(paletteScore(entry, "")).toBe(1);
    expect(paletteScore(entry, "notif")).toBe(3);
    expect(paletteScore(entry, "sett")).toBe(2);
    expect(paletteScore(entry, "ation set")).toBe(1);
    expect(paletteScore(entry, "quiet")).toBe(0.5);
    expect(paletteScore(entry, "calendar")).toBe(0);
    // Every word must be found somewhere.
    expect(paletteScore(entry, "notif quiet")).toBeGreaterThan(0);
    expect(paletteScore(entry, "notif zebra")).toBe(0);
    // Case and width do not matter.
    expect(paletteScore(entry, "NOTIF")).toBe(3);
  });

  it("keeps group order, sorts by score inside a group, and ties keep source order", () => {
    const entries: PaletteEntry[] = [
      { ...route("ask", "Ask Klorn: cal"), group: "ask", echo: true },
      { ...route("s1", "Calendar settings"), group: "settings" },
      route("a", "Open the calendar"),
      route("b", "Calendar"),
      route("c", "Calendar sync"),
    ];
    const sections = rankPalette(entries, "cal");
    expect(sections.map((s) => s.group)).toEqual(["go", "settings", "ask"]);
    expect(sections[0].entries.map((e) => e.id)).toEqual(["b", "c", "a"]);
    expect(flattenSections(sections).map((e) => e.id)).toEqual(["b", "c", "a", "s1", "ask"]);
  });

  it("hides echo rows without a query and never filters them out with one", () => {
    const echo: PaletteEntry = { ...route("ask", "Ask Klorn"), group: "ask", echo: true };
    expect(rankPalette([echo, route("t", "Today")], "")).toEqual([
      { group: "go", entries: [route("t", "Today")] },
    ]);
    expect(rankPalette([echo, route("t", "Today")], "zzz")).toEqual([
      { group: "ask", entries: [echo] },
    ]);
  });

  it("moves the active row with arrows, clamped, and ignores other keys", () => {
    expect(moveActive(0, "ArrowDown", 3)).toBe(1);
    expect(moveActive(2, "ArrowDown", 3)).toBe(2);
    expect(moveActive(0, "ArrowUp", 3)).toBe(0);
    expect(moveActive(1, "Home", 3)).toBe(0);
    expect(moveActive(0, "End", 3)).toBe(2);
    expect(moveActive(0, "ArrowDown", 0)).toBeNull();
    expect(moveActive(0, "a", 3)).toBeNull();
  });
});

describe("palette sources", () => {
  it("go: Today · Mail · Calendar first, then the routes that left the nav", () => {
    const ids = goEntries(ctx()).map((entry) => entry.id);
    expect(ids.slice(0, 3)).toEqual(["go.today", "go.mail", "go.calendar"]);
    expect(ids).toEqual(
      expect.arrayContaining(["go.approvals", "go.activity", "go.brief", "go.settings", "go.plan"]),
    );
    expect(ids).not.toContain("go.admin");
    expect(ids).not.toContain("go.files");
    const hrefs = Object.fromEntries(
      goEntries(ctx()).map((entry) => [
        entry.id,
        entry.target.kind === "route" ? entry.target.href : null,
      ]),
    );
    expect(hrefs["go.approvals"]).toBe("/assistant/approvals");
    expect(hrefs["go.plan"]).toBe("/billing");
  });

  it("go: Admin only for an ADMIN, Files and Subscriptions only when available", () => {
    const admin = goEntries(ctx({ user: { unifiedHome: true, shellV3: true, role: "ADMIN" } }));
    expect(admin.map((e) => e.id)).toContain("go.admin");
    const files = goEntries(ctx({ user: { unifiedHome: true, shellV3: true, files: true } }));
    expect(files.map((e) => e.id)).toContain("go.files");
    expect(goEntries(ctx({ subscriptionsAvailable: true })).map((e) => e.id)).toContain(
      "go.subscriptions",
    );
  });

  it("settings: one row per Settings section, landing on its route", () => {
    const rows = settingsEntries(ctx());
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      expect(row.group).toBe("settings");
      expect(row.target.kind === "route" && row.target.href.startsWith("/settings/")).toBe(true);
      expect(row.label).not.toMatch(/^settings\.nav\./);
    }
  });

  it("ask: echoes the trimmed query, capped, and nothing for a blank one", () => {
    expect(askEntries(ctx({ query: "   " }))).toEqual([]);
    const [row] = askEntries(ctx({ query: "  when is my next meeting?  " }));
    expect(row.label).toBe("Ask Klorn: when is my next meeting?");
    expect(row.echo).toBe(true);
    expect(row.target).toEqual({ kind: "ask", text: "when is my next meeting?" });
    const [long] = askEntries(ctx({ query: "x".repeat(ASK_MAX_CHARS + 50) }));
    expect(long.target.kind === "ask" && long.target.text.length).toBe(ASK_MAX_CHARS);
  });

  it("actions: the screen's live hotkey actions become runnable rows", () => {
    let ran = 0;
    const sections = paletteSections(
      ctx({
        query: "reply",
        actions: [{ id: "mail.reply", label: "Reply", sublabel: "r", run: () => ran++ }],
      }),
    );
    const action = flattenSections(sections).find((entry) => entry.id === "action.mail.reply");
    expect(action?.group).toBe("actions");
    if (action?.target.kind !== "run") throw new Error("not runnable");
    action.target.run();
    expect(ran).toBe(1);
  });

  it("a source that throws is skipped, never the palette", () => {
    const entries = paletteEntries(ctx(), [
      {
        id: "broken",
        entries: () => {
          throw new Error("boom");
        },
      },
      { id: "fine", entries: () => [route("ok", "Fine")] },
    ]);
    expect(entries.map((entry) => entry.id)).toEqual(["ok"]);
  });

  it("every entry id is unique", () => {
    const ids = paletteEntries(
      ctx({
        query: "x",
        user: { unifiedHome: true, shellV3: true, files: true, role: "ADMIN" },
        subscriptionsAvailable: true,
      }),
    ).map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("SplitPane end anchor (the Assistant panel)", () => {
  it("sizes the end pane from the right edge, clamped", () => {
    const box = { left: 100, right: 1300 };
    expect(splitSizeAt(940, box, "end", 320, 560)).toBe(360);
    expect(splitSizeAt(1250, box, "end", 320, 560)).toBe(320);
    expect(splitSizeAt(200, box, "end", 320, 560)).toBe(560);
    // The default start anchor is unchanged.
    expect(splitSizeAt(500, box, "start", 100, 800)).toBe(400);
  });

  it("swaps ← and → only for the end anchor", () => {
    expect(splitKeyFor("ArrowLeft", "end")).toBe("ArrowRight");
    expect(splitKeyFor("ArrowRight", "end")).toBe("ArrowLeft");
    expect(splitKeyFor("Home", "end")).toBe("Home");
    expect(splitKeyFor("ArrowLeft", "start")).toBe("ArrowLeft");
  });
});

// ── i18n ─────────────────────────────────────────────────────────────────

describe("shell v3 strings", () => {
  const SOURCES = [
    "lib/shell-v3.ts",
    "lib/palette/sources/go.ts",
    "lib/palette/sources/ask.ts",
    "components/shell-v3/account-chip.tsx",
    "components/shell-v3/assistant-slot-content.tsx",
    "components/shell-v3/assistant-toggle.tsx",
    "components/shell-v3/command-palette-v3.tsx",
    "components/shell-v3/needs-you-badge.tsx",
    "components/shell-v3/right-panel.tsx",
    "components/shell-v3/sidebar-v3.tsx",
    "components/notification-center/needs-you-list.tsx",
    "components/notification-bell.tsx",
  ];
  const used = new Set(
    SOURCES.flatMap((file) =>
      [...read(file).matchAll(/"(shellV3\.[A-Za-z0-9.]+)"/g)].map((m) => m[1]),
    ),
  );

  it("every shellV3 key the shell uses exists in en, ko and zh", () => {
    expect(used.size).toBeGreaterThan(20);
    for (const key of used) {
      for (const [name, table] of [
        ["en", en],
        ["ko", ko],
        ["zh", zh],
      ] as const) {
        expect((table as Record<string, string>)[key], `${name}: ${key}`).toBeTruthy();
      }
    }
  });

  it("every needs-you action has a label", () => {
    for (const key of Object.values(NEEDS_YOU_ACTION_KEY)) {
      expect((en as Record<string, string>)[key], key).toBeTruthy();
    }
  });

  it("keeps placeholders identical across languages", () => {
    const vars = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en).filter((k) => k.startsWith("shellV3."))) {
      const base = vars((en as Record<string, string>)[key]);
      expect(vars((ko as Record<string, string>)[key]), `ko ${key}`).toEqual(base);
      expect(vars((zh as Record<string, string>)[key]), `zh ${key}`).toEqual(base);
    }
  });

  it("names no retired lane and invents no sixth one", () => {
    for (const key of Object.keys(en).filter((k) => k.startsWith("shellV3."))) {
      for (const table of [en, ko, zh]) {
        const text = (table as Record<string, string>)[key];
        expect(text).not.toMatch(/\b(AUTO|CALL)\b/);
      }
    }
  });
});

// ── Source guards: the wiring ────────────────────────────────────────────

describe("shell wiring", () => {
  const APP_SHELL = read("components/app-shell.tsx");
  const SHELL = read("components/shell-v3/shell-v3.tsx");
  const PANEL = read("components/shell-v3/right-panel.tsx");
  const KEYS = read("components/keyboard-shortcuts.tsx");
  const PALETTE = read("components/command-palette.tsx");
  const SIDEBAR = read("components/shell-v3/sidebar-v3.tsx");
  const RAIL = read("components/shell-v3/nav-rail-v3.tsx");
  const TABS = read("components/shell-v3/bottom-tabs-v3.tsx");
  const BELL = read("components/notification-bell.tsx");

  it("renders the v3 shell only behind shellV3On, leaving the legacy shell as it was", () => {
    expect(APP_SHELL).toMatch(/if \(shellV3On\(user\)\) \{\s*return <ShellV3/);
    // The legacy pieces are still rendered on the flag-off path.
    for (const piece of ["<NavRail />", "<Sidebar />", "<BottomTabs />", "<AssistantDock"]) {
      expect(APP_SHELL).toContain(piece);
    }
    expect(PALETTE).toMatch(
      /shellV3On\(user\) \? <CommandPaletteV3 \/> : <LegacyCommandPalette \/>/,
    );
  });

  it("has exactly one mod+J handler: the right panel under v3, the chat route otherwise", () => {
    expect(PANEL).toMatch(/useHotkeys\("global", \{ "assistant\.toggle": \{ run: toggle \} \}/);
    expect(KEYS).toMatch(
      /\.\.\.\(shellV3 \? \{\} : \{ "assistant\.toggle": \{ run: \(\) => router\.push\(assistantChatHref\) \} \}\)/,
    );
  });

  it("retires the floating dock and mounts the panel slot", () => {
    expect(SHELL).not.toContain("AssistantDock");
    expect(SHELL).toContain("<RightPanelSlot>");
    expect(SHELL).toContain("<RightPanelProvider>");
    // The push layout is the SplitPane primitive sized from the right edge.
    expect(PANEL).toMatch(/<SplitPane[\s\S]*anchor="end"/);
    // The dock's events now open the panel.
    expect(PANEL).toContain("ASSISTANT_ASK_EVENT");
    expect(PANEL).toContain("ASSISTANT_OPEN_EVENT");
  });

  it("keeps the device classes: sidebar from 840px, rail from 600px, tabs below", () => {
    expect(SIDEBAR).toContain("hidden shell-wide:block");
    expect(RAIL).toContain("rail:flex shell-wide:hidden");
    expect(TABS).toContain("rail:hidden");
  });

  it("puts the one number on Today and the bell, never a reply-needed total", () => {
    for (const source of [SIDEBAR, RAIL, TABS]) {
      expect(source).toContain("NeedsYouBadge");
      expect(source).not.toContain("reply-needed");
    }
    expect(BELL).toContain("needsYouBadgeText(needsYouCount)");
    expect(BELL).toMatch(/role="tablist"/);
    expect(BELL).toMatch(/role="tab"/);
    expect(BELL).toMatch(/role="tabpanel"/);
    expect(BELL).toMatch(/role: "tabpanel"/);
  });
});

// ── The real Assistant panel in the slot (#1961 mount contract) ──────────

describe("assistant panel slot", () => {
  const SLOT = read("components/shell-v3/assistant-slot-content.tsx");
  const PANEL = read("components/shell-v3/right-panel.tsx");

  it("mounts AssistantPanel from the public surface, only when panelV2 is on", () => {
    expect(SLOT).toMatch(
      /import \{ type AssistantContext, AssistantPanel, useChatFeatures \} from "\.\.\/assistant";/,
    );
    expect(SLOT).toContain("const panelV2 = features.panelV2 === true;");
    expect(SLOT).toMatch(/if \(panelV2\) \{[\s\S]*<AssistantPanel/);
    // Flag off: the placeholder that links to the chat page stays.
    expect(SLOT).toContain("<AssistantPlaceholder");
    expect(SLOT).toContain("href={ASSISTANT_PAGE}");
    // Undecided flags render nothing rather than flash the wrong surface.
    expect(SLOT).toContain("if (!open || loading) return null;");
  });

  it("passes open, onClose and context, and nothing that would take over the shell's job", () => {
    const mount = SLOT.match(/<AssistantPanel[\s\S]*?\/>/)?.[0] ?? "";
    expect(mount).toContain("open={open}");
    expect(mount).toContain("onClose={onClose}");
    expect(mount).toContain("context={context}");
    // The page variant is for routes; the slot is the panel variant (default).
    expect(mount).not.toContain('variant="page"');
    // aria-controls on the toggles still points at the slot.
    expect(SLOT).toMatch(/<div id=\{panelId\}[^>]*>\s*<AssistantPanel/);
  });

  it("keeps the open state, mod+J, focus return and context in the shell", () => {
    expect(PANEL).toContain("const [open, setOpen] = useState(false);");
    expect(PANEL).toContain("returnFocusRef");
    expect(PANEL).toContain("target.focus()");
    expect(PANEL).toContain(
      "const [context, setContext] = useState<AssistantContext | null>(null);",
    );
    expect(PANEL).toContain("context={panel.context}");
    // The panel itself never registers the toggle chord.
    expect(read("components/assistant/AssistantPanel.tsx")).not.toContain("assistant.toggle");
  });

  it("a handed-over question seeds the composer but never overwrites a draft", () => {
    expect(seededComposerInput("", "What's due Friday?")).toBe("What's due Friday?");
    expect(seededComposerInput("   ", "  trim me  ")).toBe("trim me");
    expect(seededComposerInput("my draft", "What's due Friday?")).toBe("my draft");
    expect(seededComposerInput("", "   ")).toBe("");
    expect(SLOT).toContain("seededComposerInput(prev.input, text)");
  });
});

// ── Founder review 2026-12-18 ─────────────────────────────────────────────

describe("founder review fixes (2026-12-18)", () => {
  it("names the Assistant in the sidebar as a row that toggles the panel", () => {
    const sidebar = read("components/shell-v3/sidebar-v3.tsx");
    const toggle = read("components/shell-v3/assistant-toggle.tsx");
    expect(sidebar).toContain("<AssistantNavItem />");
    expect(toggle).toMatch(/export function AssistantNavItem[\s\S]*onClick=\{panel\.toggle\}/);
    expect(toggle).toMatch(/AssistantNavItem[\s\S]*aria-expanded=\{panel\.open\}/);
  });

  it("raises a mail row above the rows after it while its menu is open", () => {
    const row = read("components/mail/mail-row-v3.tsx");
    expect(row).toContain("has-[[aria-expanded=true]]:z-30");
    expect(row).toContain("focus-within:z-20");
  });

  it("keeps the selected lane readable: a wash, not lane ink on solid accent", () => {
    const lanes = read("components/mail/lane-switcher.tsx");
    expect(lanes).not.toContain("bg-selected-strong font-semibold ${ink}");
  });

  it("frames the work area on a tinted shell and sizes the week to fit a day", () => {
    expect(read("app/globals.css")).toMatch(/--surface-shell: #eef1f5;/);
    expect(read("components/shell-v3/shell-v3.tsx")).toContain("shell-wide:bg-surface-shell");
    const grid = read("components/calendar/time-grid/time-grid.tsx");
    expect(grid).toContain("export const PX_PER_MINUTE = 0.8;");
    expect(grid).toContain("new ResizeObserver(place)");
  });
});

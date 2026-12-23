// Pins the SHELL_V3 sidebar v2 (2026-12-21; shell-ia.md §5.1): the pure model
// in packages/web/src/lib/sidebar-v3.ts — the Me / Team switch,
// today's agenda, the connected accounts, the team's members and the
// profile line — and source guards on the components that draw it. Run from
// the api suite because the web package has no unit-test runner.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { InboxOption } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  knownMeetingProvider,
  meetingProviderName,
} from "../../../web/src/app/calendar/agenda-model";
import {
  accountsSummary,
  durationParts,
  effectiveScope,
  initialsOf,
  orderMembers,
  profileSubtitle,
  SIDEBAR_AGENDA_MAX,
  type SidebarEventInput,
  type SidebarMemberInput,
  scopeForKey,
  sidebarAccounts,
  sidebarAgenda,
} from "../../../web/src/lib/sidebar-v3";

const WEB = resolve(__dirname, "../../../web/src");
const read = (path: string) => readFileSync(resolve(WEB, path), "utf8");

describe("Me / Team", () => {
  it("shows Team only when there is a team to show, and remembers the choice", () => {
    expect(effectiveScope("team", true)).toBe("team");
    expect(effectiveScope("team", false)).toBe("me");
    expect(effectiveScope("me", true)).toBe("me");
    expect(effectiveScope(null, true)).toBe("me");
    expect(effectiveScope("garbage", true)).toBe("me");
  });

  it("moves with the arrows, Home and End, and ignores other keys", () => {
    expect(scopeForKey("me", "ArrowRight")).toBe("team");
    expect(scopeForKey("team", "ArrowRight")).toBe("me");
    expect(scopeForKey("me", "ArrowLeft")).toBe("team");
    expect(scopeForKey("team", "Home")).toBe("me");
    expect(scopeForKey("me", "End")).toBe("team");
    expect(scopeForKey("me", "Enter")).toBeNull();
  });
});

describe("today's agenda", () => {
  const now = new Date("2026-12-21T05:00:00Z"); // 14:00 in Seoul
  const event = (row: Partial<SidebarEventInput> & { id: string }): SidebarEventInput => ({
    title: row.id,
    startTime: "2026-12-21T06:00:00Z",
    endTime: "2026-12-21T06:30:00Z",
    allDay: false,
    ...row,
  });

  it("keeps what has not ended, soonest first, the running one marked now", () => {
    const agenda = sidebarAgenda(
      [
        event({ id: "later", startTime: "2026-12-21T08:00:00Z", endTime: "2026-12-21T09:00:00Z" }),
        event({ id: "past", startTime: "2026-12-21T01:00:00Z", endTime: "2026-12-21T02:00:00Z" }),
        event({
          id: "running",
          startTime: "2026-12-21T04:30:00Z",
          endTime: "2026-12-21T05:30:00Z",
        }),
        event({ id: "next" }),
        event({ id: "holiday", allDay: true }),
      ],
      now,
    );
    expect(agenda.rows.map((row) => row.id)).toEqual(["running", "next", "later"]);
    expect(agenda.rows.map((row) => row.now)).toEqual([true, false, false]);
    expect(agenda.rows.map((row) => row.minutes)).toEqual([60, 30, 60]);
    expect(agenda.timedToday).toBe(4);
    expect(agenda.allDay).toBe(1);
    expect(agenda.more).toBe(0);
  });

  it("shows at most three rows and counts the rest", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      event({
        id: `e${i}`,
        startTime: `2026-12-21T${String(6 + i).padStart(2, "0")}:00:00Z`,
        endTime: `2026-12-21T${String(6 + i).padStart(2, "0")}:30:00Z`,
      }),
    );
    const agenda = sidebarAgenda(many, now);
    expect(SIDEBAR_AGENDA_MAX).toBe(3);
    expect(agenda.rows).toHaveLength(3);
    expect(agenda.more).toBe(2);
  });

  it("tells a finished day from an empty one", () => {
    const done = sidebarAgenda(
      [event({ id: "past", startTime: "2026-12-21T01:00:00Z", endTime: "2026-12-21T02:00:00Z" })],
      now,
    );
    expect(done.rows).toHaveLength(0);
    expect(done.timedToday).toBe(1);
    expect(sidebarAgenda([], now).timedToday).toBe(0);
  });

  it("offers Join only on a known meeting service over a safe https link", () => {
    const rows = sidebarAgenda(
      [
        event({ id: "zoom", meetingLink: "https://acme.zoom.us/j/123" }),
        event({ id: "meet", meetingLink: "https://meet.google.com/abc-defg-hij" }),
        event({ id: "unknown", meetingLink: "https://example.com/room" }),
        event({ id: "scheme", meetingLink: "zoommtg://zoom.us/join?confno=1" }),
        event({ id: "script", meetingLink: "javascript:alert(1)" }),
        event({ id: "userinfo", meetingLink: "https://evil@meet.google.com/x" }),
      ],
      now,
      10,
    ).rows;
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    expect(byId.zoom.provider).toBe("Zoom");
    expect(byId.zoom.joinHref).toBe("https://acme.zoom.us/j/123");
    expect(byId.meet.provider).toBe("Google Meet");
    for (const id of ["unknown", "scheme", "script", "userinfo"]) {
      expect(byId[id].provider, id).toBeNull();
      expect(byId[id].joinHref, id).toBeNull();
    }
  });

  it("shows Join while the meeting runs or starts within ten minutes, not before", () => {
    const link = "https://meet.google.com/abc";
    const rows = sidebarAgenda(
      [
        event({ id: "running", startTime: "2026-12-21T04:50:00Z", meetingLink: link }),
        event({ id: "soon", startTime: "2026-12-21T05:10:00Z", meetingLink: link }),
        event({ id: "later", startTime: "2026-12-21T05:11:00Z", meetingLink: link }),
        event({ id: "nolink", startTime: "2026-12-21T05:05:00Z" }),
      ],
      now,
      4,
    ).rows;
    const joinable = Object.fromEntries(rows.map((row) => [row.id, row.joinable]));
    expect(joinable).toEqual({ running: true, soon: true, later: false, nolink: false });
    expect(read("components/shell-v3/sidebar-agenda.tsx")).toContain(
      "{row.joinable && row.joinHref && row.provider && (",
    );
  });

  it("paints only a hex calendar colour", () => {
    const rows = sidebarAgenda(
      [
        event({ id: "hex", color: "#33b679" }),
        event({ id: "css", color: "red;background:url(x)" }),
        event({ id: "none", color: null }),
      ],
      now,
    ).rows;
    expect(rows.map((row) => row.color)).toEqual(["#33b679", null, null]);
  });

  it("skips a row with no usable start and treats a bad end as zero length", () => {
    const agenda = sidebarAgenda(
      [
        event({ id: "bad", startTime: "not a date" }),
        event({ id: "noend", startTime: "2026-12-21T07:00:00Z", endTime: "nope" }),
      ],
      now,
    );
    expect(agenda.rows.map((row) => row.id)).toEqual(["noend"]);
    expect(agenda.rows[0].minutes).toBe(0);
  });

  it("says a length in minutes under an hour, then hours and minutes", () => {
    expect(durationParts(30)).toEqual({ kind: "minutes", minutes: 30 });
    expect(durationParts(60)).toEqual({ kind: "hours", hours: 1, minutes: 0 });
    expect(durationParts(95)).toEqual({ kind: "hours", hours: 1, minutes: 35 });
    expect(durationParts(0)).toBeNull();
    expect(durationParts(Number.NaN)).toBeNull();
  });

  it("names only known services, while the calendar keeps the bare host", () => {
    expect(knownMeetingProvider("https://teams.microsoft.com/l/x")).toBe("Microsoft Teams");
    expect(knownMeetingProvider("https://example.com/x")).toBeNull();
    expect(knownMeetingProvider(null)).toBeNull();
    expect(meetingProviderName("https://www.example.com/x")).toBe("example.com");
    expect(meetingProviderName("https://zoom.us/j/1")).toBe("Zoom");
  });
});

describe("accounts", () => {
  const inbox = (row: Partial<InboxOption>): InboxOption => ({
    id: null,
    email: "me@gmail.com",
    kind: "primary",
    needsReconnect: false,
    provider: "GOOGLE",
    purpose: null,
    ...row,
  });
  const state = { googleConnected: true, primarySyncing: false };

  it("names each account as the user does and states its health", () => {
    const rows = sidebarAccounts(
      [
        inbox({ label: "Personal" }),
        inbox({
          id: "a",
          kind: "linked",
          email: "a@work.com",
          label: "Work",
          needsReconnect: true,
        }),
        inbox({ id: "b", kind: "linked", email: "b@naver.com", provider: "NAVER" }),
      ],
      state,
    );
    expect(rows.map((row) => row.name)).toEqual(["Personal", "Work", "b@naver.com"]);
    expect(rows.map((row) => row.health)).toEqual(["synced", "reconnect", "synced"]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(3);
  });

  it("drops a primary without a Google grant and marks the first sync", () => {
    const inboxes = [inbox({}), inbox({ id: "a", kind: "linked", email: "a@x.com" })];
    expect(
      sidebarAccounts(inboxes, { googleConnected: false, primarySyncing: false }).map(
        (row) => row.key,
      ),
    ).toEqual(["a"]);
    expect(
      sidebarAccounts(inboxes, { googleConnected: true, primarySyncing: true })[0].health,
    ).toBe("syncing");
  });

  it("does not call an account that has synced before syncing on a page load", () => {
    const loading = { googleConnected: true, primarySyncing: true };
    const synced = inbox({ lastSyncedAt: "2026-12-22T00:00:00.000Z" });
    expect(sidebarAccounts([synced], loading)[0].health).toBe("synced");
    expect(sidebarAccounts([inbox({ lastSyncedAt: null })], loading)[0].health).toBe("syncing");
  });

  it("gives a truncated account name its full text as a tooltip", () => {
    expect(read("components/shell-v3/sidebar-accounts-v3.tsx")).toContain("title={account.name}");
  });

  it("closes to one row: a count, or the one account that needs sign-in", () => {
    const row = (key: string, health: "synced" | "syncing" | "reconnect") => ({
      key,
      name: key,
      provider: "GOOGLE",
      health,
    });
    const ok = ["a", "b", "c", "d"].map((key) => row(key, "synced"));
    expect(accountsSummary([])).toBeNull();
    expect(accountsSummary(ok)).toMatchObject({ health: "synced", name: null });
    expect(accountsSummary(ok)?.marks).toHaveLength(1);
    const services = ["GOOGLE", "NAVER", "GOOGLE", "DAUM", "KAKAO"].map((provider, i) => ({
      ...row(`s${i}`, "synced"),
      provider,
    }));
    expect(accountsSummary(services)?.marks.map((a) => a.provider)).toEqual([
      "GOOGLE",
      "NAVER",
      "DAUM",
    ]);
    expect(accountsSummary([ok[0]])?.name).toBe("a");
    expect(accountsSummary([row("n", "syncing"), ...ok])?.health).toBe("syncing");
    const broken = accountsSummary([row("n", "syncing"), ...ok, row("z", "reconnect")]);
    expect(broken).toMatchObject({ health: "reconnect", name: "z" });
    expect(broken?.marks.map((a) => a.key)).toEqual(["z"]);
    const two = accountsSummary([row("y", "reconnect"), ...ok, row("z", "reconnect")]);
    expect(two).toMatchObject({ health: "reconnect", name: null });
  });

  it("names each service's mark, and keeps marks and icons at 3:1 in both themes", () => {
    const mark = read("components/ui/provider-mark.tsx");
    expect(mark).toContain('role="img" aria-label={sourceGlyph(provider).name}');
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5]
        .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const [light, dark] = ["#eef5ff", "#121e36"];
    const tiles = [...mark.matchAll(/bg-\[(#[0-9a-f]{6})\] text-(white|\[(#[0-9a-f]{6})\])/g)];
    expect(tiles).toHaveLength(9);
    // The letter carries the mark, so it is what must stand out from its tile.
    for (const [, tile, , ink] of tiles) {
      expect(contrast(tile, ink ?? "#ffffff"), tile).toBeGreaterThanOrEqual(3);
    }
    const edge = /ring-\[(#[0-9a-f]{6})\]/.exec(mark)?.[1] ?? "";
    expect(contrast(edge, light)).toBeGreaterThanOrEqual(3);
    expect(contrast("#03c75a", dark)).toBeGreaterThanOrEqual(3);
    const css = read("app/globals.css");
    for (const tone of ["today", "mail", "calendar", "assistant"]) {
      const [onLight, onDark] = [...css.matchAll(new RegExp(`--nav-${tone}: (#[0-9a-f]{6})`, "g"))];
      expect(contrast(onLight[1], light), tone).toBeGreaterThanOrEqual(3);
      expect(contrast(onDark[1], dark), tone).toBeGreaterThanOrEqual(3);
    }
  });

  it("is closed until opened, says so, and remembers the choice", () => {
    const source = read("components/shell-v3/sidebar-accounts-v3.tsx");
    expect(source).toContain("aria-expanded={open}");
    expect(source).toContain("useState(false)");
    expect(source).toContain('getItem(SIDEBAR_ACCOUNTS_STORAGE_KEY) === "open"');
  });
});

describe("team", () => {
  const member = (row: Partial<SidebarMemberInput> & { membershipId: string }) => ({
    name: null,
    email: `${row.membershipId}@acme.com`,
    role: "MEMBER" as const,
    sharesFreeBusy: false,
    isYou: false,
    ...row,
  });

  it("puts you first, then the owner, then by name", () => {
    const ordered = orderMembers([
      member({ membershipId: "z", name: "Zoe" }),
      member({ membershipId: "o", name: "Olga", role: "OWNER" }),
      member({ membershipId: "a", name: "Abe" }),
      member({ membershipId: "y", name: "Yuna", isYou: true }),
    ]);
    expect(ordered.map((m) => m.membershipId)).toEqual(["y", "o", "a", "z"]);
  });

  it("takes initials from a name, else from the address", () => {
    expect(initialsOf("Kim Yuna", "x@y.com")).toBe("KY");
    expect(initialsOf("  ", "jon.wells@acme.com")).toBe("JW");
    expect(initialsOf(null, "nora@acme.com")).toBe("NA");
  });
});

describe("profile line", () => {
  it("is the role in the organization when there is one, else the plan", () => {
    expect(profileSubtitle({ plan: "PRO" }, { name: "Acme", role: "OWNER" })).toEqual({
      kind: "org",
      role: "OWNER",
      orgName: "Acme",
    });
    expect(profileSubtitle({ plan: "FREE", effectiveTier: "TEAM" }, null)).toEqual({
      kind: "plan",
      tier: "TEAM",
    });
    expect(profileSubtitle({ plan: "pro" }, null)).toEqual({ kind: "plan", tier: "PRO" });
    expect(profileSubtitle({ plan: "LEGACY_GOLD" }, null)).toEqual({ kind: "plan", tier: "FREE" });
  });
});

// ── Source guards ────────────────────────────────────────────────────────

describe("sidebar sources", () => {
  it("has no lanes block: lanes are picked in Mail", () => {
    expect(SIDEBAR).not.toMatch(/SidebarLanes|sidebar\.lanes/);
  });

  it("calls the /today screen Home, while the calendar keeps its Today button", () => {
    const names = { en: ["Home", "Today"], ko: ["홈", "오늘"], zh: ["首页", "今天"] };
    for (const [locale, [home, today]] of Object.entries(names)) {
      const table = read(`lib/locales/${locale}.ts`);
      expect(table).toContain(`"nav.v2.today": "${home}"`);
      expect(table).toContain(`"calendar.v2.today": "${today}"`);
    }
    for (const file of [
      "app/calendar/page.tsx",
      "app/calendar/phone-agenda.tsx",
      "components/calendar/compact-month.tsx",
    ]) {
      expect(read(file), file).not.toContain("nav.v2.today");
    }
  });

  it("tints each destination icon from a token defined for light and dark", () => {
    const tones = [...read("components/shell-v3/nav-tone.ts").matchAll(/"text-(nav-[a-z]+)"/g)];
    expect(tones.map((m) => m[1])).toEqual([
      "nav-today",
      "nav-mail",
      "nav-calendar",
      "nav-assistant",
    ]);
    const css = read("app/globals.css");
    for (const [, tone] of tones) {
      expect(css.match(new RegExp(`  --${tone}: #`, "g")), tone).toHaveLength(2);
      expect(css).toContain(`--color-${tone}: var(--${tone});`);
    }
    for (const file of ["sidebar-v3", "nav-rail-v3", "bottom-tabs-v3"]) {
      expect(read(`components/shell-v3/${file}.tsx`), file).toMatch(/navTone\((item|tab)\.icon\)/);
    }
  });

  const SIDEBAR = read("components/shell-v3/sidebar-v3.tsx");
  const SECTIONS = [
    "components/shell-v3/sidebar-agenda.tsx",
    "components/shell-v3/sidebar-accounts-v3.tsx",
    "components/shell-v3/sidebar-team.tsx",
    "components/shell-v3/sidebar-profile.tsx",
  ].map((path) => [path, read(path)] as const);

  it("keeps needs-you the one number badge: no section draws a filled count pill", () => {
    expect(SIDEBAR).toContain("<NeedsYouBadge count={needsYouCount} />");
    for (const [path, source] of SECTIONS) {
      expect(source, path).not.toContain("NeedsYouBadge");
      expect(source, path).not.toMatch(/bg-accent-solid[^"]*tabular-nums/);
      expect(source, path).not.toContain("reply-needed");
    }
  });

  it("shows Team only to a member of an organization, behind the Teams flag", () => {
    expect(SIDEBAR).toContain("useOrg(user?.teams === true)");
    expect(SIDEBAR).toContain("effectiveScope(storedScope, org.view !== null)");
    expect(SIDEBAR).toMatch(/\{org\.view && \(\s*<SidebarScopeTabs/);
    const tabs = read("components/shell-v3/sidebar-scope-tabs.tsx");
    expect(tabs).toContain('role="tablist"');
    expect(tabs).toContain('role="tab"');
    expect(tabs).toContain("aria-selected={selected}");
    expect(SIDEBAR).toContain('role: "tabpanel"');
  });

  it("never reads a member's mail or calendar for the team view", () => {
    const team = read("components/shell-v3/sidebar-team.tsx");
    const hook = read("components/shell-v3/use-org.ts");
    for (const source of [team, hook]) {
      expect(source).not.toMatch(/\/api\/(email|calendar|inbox|chat)/);
      expect(source).not.toContain("/availability");
    }
    expect(hook).toContain('"/api/orgs/current"');
    expect(hook).toContain('"/api/orgs/current/members"');
  });

  it("opens a meeting link only through safeMeetingHref, in a new tab without opener", () => {
    const agenda = read("components/shell-v3/sidebar-agenda.tsx");
    expect(agenda).toContain("href={row.joinHref}");
    expect(agenda).toContain('rel="noopener noreferrer"');
    expect(read("lib/sidebar-v3.ts")).toContain("safeMeetingHref(event.meetingLink)");
  });

  it("keeps the account menu's entries and puts the address in it", () => {
    const profile = read("components/shell-v3/sidebar-profile.tsx");
    for (const piece of [
      'href="/settings"',
      "href={PLAN_USAGE_HREF}",
      'user.role === "ADMIN"',
      "logout()",
      "{user.email}",
    ]) {
      expect(profile).toContain(piece);
    }
  });
});

import type { InboxOption } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { initialsOf } from "../screens/today/model";
import {
  accountName,
  accountsSummary,
  durationParts,
  effectiveScope,
  orderMembers,
  orgCaption,
  profileSubtitle,
  type SidebarEventInput,
  type SidebarMemberInput,
  safeColor,
  scopeForKey,
  sidebarAccounts,
  sidebarAgenda,
  sidebarMembers,
  teammateStack,
} from "./sidebar-model";

const NOW = new Date("2026-12-21T01:00:00Z"); // 10:00 KST
const at = (minutesFromNow: number) =>
  new Date(NOW.getTime() + minutesFromNow * 60_000).toISOString();

function event(id: string, from: number, to: number, extra: Partial<SidebarEventInput> = {}) {
  return {
    id,
    title: id,
    startTime: at(from),
    endTime: at(to),
    allDay: false,
    color: null,
    meetingLink: null,
    ...extra,
  } satisfies SidebarEventInput;
}

describe("Me / Team scope", () => {
  it("is Team only when stored and a team exists", () => {
    expect(effectiveScope("team", true)).toBe("team");
    expect(effectiveScope("team", false)).toBe("me");
    expect(effectiveScope("me", true)).toBe("me");
    expect(effectiveScope(null, true)).toBe("me");
    expect(effectiveScope("anything", true)).toBe("me");
  });

  it("moves with the arrow keys, Home and End", () => {
    expect(scopeForKey("me", "ArrowRight")).toBe("team");
    expect(scopeForKey("team", "ArrowLeft")).toBe("me");
    expect(scopeForKey("team", "Home")).toBe("me");
    expect(scopeForKey("me", "End")).toBe("team");
    expect(scopeForKey("me", "Enter")).toBeNull();
  });
});

describe("today's agenda", () => {
  const meet = "https://meet.google.com/abc-defg-hij";

  it("keeps the next three timed events still to come, soonest first", () => {
    const agenda = sidebarAgenda(
      [
        event("done", -120, -60),
        event("later", 180, 210),
        event("running", -10, 20),
        event("soon", 30, 60),
        event("evening", 400, 460),
        { ...event("holiday", 0, 0), allDay: true },
      ],
      NOW,
    );
    expect(agenda.rows.map((r) => r.id)).toEqual(["running", "soon", "later"]);
    expect(agenda.more).toBe(1);
    expect(agenda.timedToday).toBe(5);
    expect(agenda.allDay).toBe(1);
    expect(agenda.rows[0]?.now).toBe(true);
    expect(agenda.rows[1]?.now).toBe(false);
    expect(agenda.rows[1]?.minutes).toBe(30);
  });

  it("offers Join only while running or within 10 minutes of the start", () => {
    const agenda = sidebarAgenda(
      [
        event("running", -5, 25, { meetingLink: meet }),
        event("in10", 10, 40, { meetingLink: meet }),
        event("in11", 11, 41, { meetingLink: "https://acme.zoom.us/j/1" }),
      ],
      NOW,
      5,
    );
    expect(agenda.rows.map((r) => [r.id, r.joinable])).toEqual([
      ["running", true],
      ["in10", true],
      ["in11", false],
    ]);
    // A later meeting still names its service.
    expect(agenda.rows[2]?.provider).toBe("Zoom");
    expect(agenda.rows[0]?.provider).toBe("Google Meet");
    expect(agenda.rows[0]?.joinHref).toBe(meet);
  });

  it("never offers an unsafe or unknown link", () => {
    const agenda = sidebarAgenda(
      [
        event("userinfo", 0, 30, { meetingLink: "https://meet.google.com@evil.example/x" }),
        event("http", 1, 30, { meetingLink: "http://meet.google.com/abc" }),
        event("app", 2, 30, { meetingLink: "zoommtg://zoom.us/join?confno=1" }),
        event("unknown", 3, 30, { meetingLink: "https://example.com/call" }),
      ],
      NOW,
      5,
    );
    for (const row of agenda.rows) {
      expect(row.joinable).toBe(false);
      expect(row.joinHref).toBeNull();
      expect(row.provider).toBeNull();
    }
  });

  it("paints only a hex colour", () => {
    expect(safeColor("#1a73e8")).toBe("#1a73e8");
    expect(safeColor("red;background:url(x)")).toBeNull();
    expect(safeColor(null)).toBeNull();
  });

  it("states a length in minutes, or hours and minutes", () => {
    expect(durationParts(30)).toEqual({ kind: "minutes", minutes: 30 });
    expect(durationParts(60)).toEqual({ kind: "hours", hours: 1, minutes: 0 });
    expect(durationParts(95)).toEqual({ kind: "hours", hours: 1, minutes: 35 });
    expect(durationParts(0)).toBeNull();
    expect(durationParts(Number.NaN)).toBeNull();
  });
});

describe("accounts", () => {
  const inbox = (over: Partial<InboxOption>): InboxOption => ({
    id: "x",
    email: "x@example.com",
    kind: "linked",
    needsReconnect: false,
    provider: "GOOGLE",
    purpose: null,
    ...over,
  });

  it("closes to one row: a count, or the one account that needs sign-in", () => {
    const state = { googleConnected: true, primarySyncing: false };
    const five = [
      inbox({ id: null, kind: "primary", email: "me@gmail.example" }),
      inbox({ id: "a", email: "a@example.com" }),
      inbox({ id: "b", email: "b@daum.example", provider: "DAUM" }),
      inbox({ id: "c", email: "c@kakao.example", provider: "KAKAO" }),
      inbox({ id: "d", email: "d@naver.example", provider: "NAVER" }),
    ];
    const healthy = accountsSummary(sidebarAccounts(five, state));
    expect(healthy).toMatchObject({ health: "synced", name: null });
    // One mark per service, at most three.
    expect(healthy?.marks.map((a) => a.key)).toEqual(["primary-0", "b", "c"]);
    const broken = five.map((i) => (i.id === "d" ? { ...i, needsReconnect: true } : i));
    const summary = accountsSummary(sidebarAccounts(broken, state));
    expect(summary).toMatchObject({ health: "reconnect", name: "d@naver.example" });
    expect(summary?.marks.map((a) => a.key)).toEqual(["d"]);
    expect(accountsSummary(sidebarAccounts(five, { ...state, primarySyncing: true }))?.health).toBe(
      "syncing",
    );
    expect(accountsSummary([])).toBeNull();
  });

  it("drops the primary row without a Google grant and marks a syncing primary", () => {
    const inboxes = [inbox({ id: null, kind: "primary" }), inbox({ id: "a" })];
    expect(
      sidebarAccounts(inboxes, { googleConnected: false, primarySyncing: false }).map((r) => r.key),
    ).toEqual(["a"]);
    expect(
      sidebarAccounts(inboxes, { googleConnected: true, primarySyncing: true }).map(
        (r) => r.health,
      ),
    ).toEqual(["syncing", "synced"]);
  });

  it("names an account by its label, else its address, else its provider", () => {
    expect(accountName({ label: " Work ", email: "w@x.com", provider: "GOOGLE" })).toBe("Work");
    expect(accountName({ label: null, email: "w@x.com", provider: "GOOGLE" })).toBe("w@x.com");
    expect(accountName({ email: null, provider: "NAVER" })).toBe("NAVER");
  });
});

describe("team members", () => {
  const member = (over: Partial<SidebarMemberInput>): SidebarMemberInput => ({
    membershipId: over.email ?? "m",
    name: null,
    email: "m@acme.example",
    role: "MEMBER",
    sharesFreeBusy: true,
    isYou: false,
    ...over,
  });
  const team = [
    member({ name: "Zoe Park", email: "zoe@acme.example" }),
    member({ name: "Owen Lee", email: "owen@acme.example", role: "OWNER" }),
    member({ name: null, email: "amy@acme.example", sharesFreeBusy: false }),
    member({ name: "신지수", email: "jisu@acme.example", isYou: true }),
    member({ name: "Ben Cho", email: "ben@acme.example" }),
    member({ name: "Cara Lim", email: "cara@acme.example" }),
    member({ name: "Dan Yu", email: "dan@acme.example" }),
  ];

  it("orders you, then the owner, then by name", () => {
    expect(orderMembers(team).map((m) => m.email)).toEqual([
      "jisu@acme.example",
      "owen@acme.example",
      "amy@acme.example",
      "ben@acme.example",
      "cara@acme.example",
      "dan@acme.example",
      "zoe@acme.example",
    ]);
  });

  it("shows at most five and counts the rest", () => {
    const { rows, more } = sidebarMembers(team);
    expect(rows).toHaveLength(5);
    expect(more).toBe(2);
  });

  it("stacks up to three teammates, never you", () => {
    const stack = teammateStack(team);
    expect(stack.shown.map((m) => m.email)).toEqual([
      "owen@acme.example",
      "amy@acme.example",
      "ben@acme.example",
    ]);
    expect(stack.total).toBe(6);
    expect(teammateStack(null).shown).toEqual([]);
  });

  it("initials come from the name, else the address", () => {
    expect(initialsOf("Owen Lee", "owen@acme.example")).toBe("OL");
    expect(initialsOf("신지수", "jisu@acme.example")).toBe("지수");
    expect(initialsOf(null, "amy@acme.example")).toBe("A");
  });

  it("captions the org by seats when paid, else by head count", () => {
    expect(orgCaption({ purchased: 10, used: 7 }, 7)).toEqual({
      kind: "seats",
      used: 7,
      total: 10,
    });
    expect(orgCaption({ purchased: 0, used: 0 }, 3)).toEqual({ kind: "members", count: 3 });
    expect(orgCaption({ purchased: 0, used: 0 }, null)).toBeNull();
  });
});

describe("profile subtitle", () => {
  it("is the org role when in an org, else the plan", () => {
    expect(profileSubtitle({ plan: "PRO" }, { name: "Acme", role: "OWNER" })).toEqual({
      kind: "org",
      role: "OWNER",
      orgName: "Acme",
    });
    expect(profileSubtitle({ plan: "pro" }, null)).toEqual({ kind: "plan", tier: "PRO" });
    expect(profileSubtitle({ plan: "FREE", effectiveTier: "TEAM" }, null)).toEqual({
      kind: "plan",
      tier: "TEAM",
    });
    expect(profileSubtitle({ plan: "LEGACY_GOLD" }, null)).toEqual({ kind: "plan", tier: "FREE" });
    expect(profileSubtitle({}, null)).toEqual({ kind: "plan", tier: "FREE" });
  });
});

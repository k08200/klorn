// SHELL_V3 settings and first run (shell-ia.md §11 S5/S6). The web package has
// no unit-test runner, so its pure pieces are pinned here — the same
// arrangement as web-settings-sections.test.ts.
import type { InboxOption } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { nextStep, STEPS, stepsFor } from "../../../web/src/app/onboarding/v2/model";
import {
  ACCOUNT_LABEL_MAX,
  accountLabelRows,
  checkAccountLabel,
  fallbackAccountName,
  labelChanges,
  labelsUnavailable,
} from "../../../web/src/app/settings/_sections/v3/account-labels-model";
import {
  DENSITY_CHOICES,
  densityChoiceFromStored,
  QUICK_ASK_HOTKEY,
  quickAskEnabledFromStored,
  shortcutGroups,
  storedDensityFor,
  storedQuickAskFor,
} from "../../../web/src/app/settings/_sections/v3/app-prefs";
import {
  ALL_SETTINGS_SECTIONS,
  isSettingsSectionId,
  legacyAnchorSection,
  matchSettingsSections,
  planRouteTarget,
  SETTINGS_SECTIONS,
  SETTINGS_V3_GROUPS,
  sectionLabelKey,
  sectionRedirect,
  settingsIndexTarget,
  settingsSectionsFor,
  withQueryAndFragment,
} from "../../../web/src/app/settings/sections";
import { shellV3Enabled } from "../../../web/src/app/settings/shell-v3";
import { HOTKEYS } from "../../../web/src/lib/hotkeys";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { DENSITIES } from "../../../web/src/lib/platform-stamp";
import { CORE_TIERS } from "../../../web/src/lib/tiers";

describe("shellV3Enabled", () => {
  it("is on only when the server sends exactly true", () => {
    expect(shellV3Enabled({ shellV3: true })).toBe(true);
    for (const user of [
      null,
      undefined,
      {},
      { shellV3: false },
      { shellV3: "true" },
      { shellV3: 1 },
      "user",
    ]) {
      expect(shellV3Enabled(user)).toBe(false);
    }
  });
});

describe("settings sections, both modes", () => {
  it("keeps the legacy nav exactly as it was with the flag off", () => {
    expect(settingsSectionsFor(false)).toEqual([
      "accounts",
      "lanes",
      "assistant",
      "notifications",
      "team",
      "integrations",
      "appearance",
      "account-billing",
      "data",
    ]);
  });

  it("groups the SHELL_V3 nav as You · Mail & AI · Workspace (shell-ia.md §6.1)", () => {
    expect(SETTINGS_V3_GROUPS.map((group) => [group.id, group.sections])).toEqual([
      ["you", ["profile", "appearance", "notifications"]],
      ["mailAi", ["accounts", "lanes", "assistant", "app"]],
      ["workspace", ["plan", "team", "integrations", "data"]],
    ]);
    // Account & billing is gone from the V3 nav; every other legacy section stays.
    const v3 = settingsSectionsFor(true);
    expect(v3).not.toContain("account-billing");
    for (const { id } of SETTINGS_SECTIONS) {
      if (id !== "account-billing") expect(v3).toContain(id);
    }
  });

  it("serves every id of both modes as a route", () => {
    const ids = ALL_SETTINGS_SECTIONS.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of [...settingsSectionsFor(true), ...settingsSectionsFor(false)]) {
      expect(isSettingsSectionId(id)).toBe(true);
    }
    expect(isSettingsSectionId("billing")).toBe(false);
  });

  it("redirects a section that does not exist in the current mode, and only those", () => {
    expect(sectionRedirect("account-billing", true)).toBe("profile");
    expect(sectionRedirect("profile", false)).toBe("account-billing");
    expect(sectionRedirect("plan", false)).toBe("account-billing");
    expect(sectionRedirect("app", false)).toBe("notifications");
    for (const id of settingsSectionsFor(true)) expect(sectionRedirect(id, true)).toBeNull();
    for (const id of settingsSectionsFor(false)) expect(sectionRedirect(id, false)).toBeNull();
  });

  it("never redirects to a section that would redirect again", () => {
    for (const v3 of [true, false]) {
      for (const { id } of ALL_SETTINGS_SECTIONS) {
        const target = sectionRedirect(id, v3);
        if (target) expect(sectionRedirect(target, v3)).toBeNull();
      }
    }
  });

  it("maps legacy anchors to the section that holds them in each mode", () => {
    expect(legacyAnchorSection("current-pw")).toBe("account-billing");
    expect(legacyAnchorSection("current-pw", true)).toBe("profile");
    expect(legacyAnchorSection("profile-name", true)).toBe("profile");
    expect(legacyAnchorSection("account-billing", true)).toBe("profile");
    expect(legacyAnchorSection("briefing-time", true)).toBe("notifications");
    expect(legacyAnchorSection("constructor", true)).toBeNull();
    expect(legacyAnchorSection("usage", true)).toBeNull();
  });

  it("still forwards /settings with its query and fragment", () => {
    expect(settingsIndexTarget("?google=ok", "#data")).toBe("/settings/accounts?google=ok#data");
    expect(withQueryAndFragment("/settings/plan", "bad", "bad")).toBe("/settings/plan");
  });
});

describe("planRouteTarget (/billing and /usage under SHELL_V3)", () => {
  it("keeps a checkout return's query whole", () => {
    expect(planRouteTarget("billing", "?checkout=done", "")).toBe("/settings/plan?checkout=done");
    expect(planRouteTarget("billing", "?_ptxn=txn_01", "")).toBe("/settings/plan?_ptxn=txn_01");
    expect(planRouteTarget("billing", "?success=1&canceled=", "")).toBe(
      "/settings/plan?success=1&canceled=",
    );
  });

  it("lands /usage on the usage block unless it carries a fragment of its own", () => {
    expect(planRouteTarget("usage", "", "")).toBe("/settings/plan#usage");
    expect(planRouteTarget("usage", "?period=week", "#top")).toBe("/settings/plan?period=week#top");
    expect(planRouteTarget("billing", "", "")).toBe("/settings/plan");
  });
});

describe("matchSettingsSections", () => {
  const sections = [
    { id: "profile" as const, label: "Profile & sign-in", keywords: "name, password, sign in" },
    { id: "plan" as const, label: "Plan & usage", keywords: "billing, subscription, invoice" },
    { id: "appearance" as const, label: "Appearance & language", keywords: "theme, density" },
  ];

  it("matches the label or keywords, every word, ignoring case", () => {
    expect(matchSettingsSections("BILLING", sections)).toEqual(["plan"]);
    expect(matchSettingsSections("pass", sections)).toEqual(["profile"]);
    expect(matchSettingsSections("plan sub", sections)).toEqual(["plan"]);
    expect(matchSettingsSections("plan theme", sections)).toEqual([]);
  });

  it("returns every section for an empty or blank query", () => {
    expect(matchSettingsSections("", sections)).toEqual(["profile", "plan", "appearance"]);
    expect(matchSettingsSections("   ", sections)).toEqual(["profile", "plan", "appearance"]);
  });

  it("ignores accents and matches Korean as typed", () => {
    expect(matchSettingsSections("theme", [{ ...sections[2], keywords: "thème" }])).toEqual([
      "appearance",
    ]);
    const ko = [{ id: "plan" as const, label: "플랜 및 사용량", keywords: "결제, 구독" }];
    expect(matchSettingsSections("결제", ko)).toEqual(["plan"]);
    expect(matchSettingsSections("구", ko)).toEqual(["plan"]);
  });
});

describe("account labels", () => {
  const inbox = (overrides: Partial<InboxOption>): InboxOption => ({
    id: null,
    email: "ada@gmail.com",
    kind: "primary",
    needsReconnect: false,
    provider: "GOOGLE",
    purpose: null,
    ...overrides,
  });

  it("names an unlabelled account after the Gmail local part or the provider", () => {
    expect(fallbackAccountName("GOOGLE", "ada.lovelace@gmail.com")).toBe("ada.lovelace");
    expect(fallbackAccountName("GOOGLE", null)).toBe("Gmail");
    expect(fallbackAccountName("NAVER", "kim@naver.com")).toBe("Naver");
    expect(fallbackAccountName("OUTLOOK", "me@outlook.com")).toBe("Outlook");
    expect(fallbackAccountName("GOOGLE", `${"x".repeat(40)}@gmail.com`)).toHaveLength(
      ACCOUNT_LABEL_MAX,
    );
  });

  it("lists primary as 'primary' and linked inboxes by id, with the saved label", () => {
    const rows = accountLabelRows([
      inbox({ label: "Work" }),
      inbox({ id: "li_1", kind: "linked", email: "kim@naver.com", provider: "NAVER" }),
      // A linked row without an id cannot be addressed by the PATCH: dropped.
      inbox({ id: null, kind: "linked", email: "x@y.z", provider: "IMAP" }),
    ]);
    expect(rows).toEqual([
      {
        inbox: "primary",
        email: "ada@gmail.com",
        provider: "GOOGLE",
        label: "Work",
        fallback: "ada",
      },
      { inbox: "li_1", email: "kim@naver.com", provider: "NAVER", label: null, fallback: "Naver" },
    ]);
  });

  it("leaves out a sign-in address that is no connected mailbox", () => {
    const naver = inbox({
      id: "li_1",
      kind: "linked",
      email: "kim@naver.com",
      provider: "NAVER",
      canSend: false,
    });
    expect(accountLabelRows([inbox({ canSend: false }), naver]).map((row) => row.inbox)).toEqual([
      "li_1",
    ]);
    // An older server sends no canSend: the primary stays.
    expect(accountLabelRows([inbox({}), naver]).map((row) => row.inbox)).toEqual([
      "primary",
      "li_1",
    ]);
  });

  it("trims, drops control characters, clears on empty and refuses over 24 characters", () => {
    expect(checkAccountLabel("  Work  ")).toEqual({ ok: true, label: "Work" });
    expect(checkAccountLabel("Wo\u0007rk\n")).toEqual({ ok: true, label: "Work" });
    expect(checkAccountLabel("   ")).toEqual({ ok: true, label: null });
    expect(checkAccountLabel("회".repeat(24))).toEqual({ ok: true, label: "회".repeat(24) });
    expect(checkAccountLabel("x".repeat(25))).toEqual({ ok: false, reason: "tooLong" });
    // Characters, not UTF-16 units: 24 emoji fit.
    expect(checkAccountLabel("📮".repeat(24)).ok).toBe(true);
  });

  it("sends only the fields that changed and are valid", () => {
    const rows = accountLabelRows([
      inbox({ label: "Work" }),
      inbox({ id: "li_1", kind: "linked", email: "kim@naver.com", provider: "NAVER" }),
      inbox({ id: "li_2", kind: "linked", email: "me@icloud.com", provider: "ICLOUD" }),
    ]);
    expect(labelChanges(rows, {})).toEqual([]);
    expect(
      labelChanges(rows, {
        primary: " Work ", // same once trimmed
        li_1: "Naver",
        li_2: "y".repeat(30), // invalid: left to the form's error
      }),
    ).toEqual([{ inbox: "li_1", label: "Naver" }]);
    expect(labelChanges(rows, { primary: "" })).toEqual([{ inbox: "primary", label: null }]);
  });

  it("reads a 404 from the label endpoint as 'not available yet'", () => {
    expect(labelsUnavailable(new Error("API 404: Not Found"))).toBe(true);
    expect(labelsUnavailable(new Error("API 400: bad"))).toBe(false);
    expect(labelsUnavailable("API 404")).toBe(false);
  });
});

describe("density and Quick Ask preferences", () => {
  it("reads a stored density as a row choice and writes it back", () => {
    expect(densityChoiceFromStored(null)).toBe("auto");
    expect(densityChoiceFromStored("default")).toBe("auto");
    expect(densityChoiceFromStored("junk")).toBe("auto");
    expect(densityChoiceFromStored("compact")).toBe("compact");
    expect(densityChoiceFromStored("comfortable")).toBe("comfortable");
    for (const choice of DENSITY_CHOICES) {
      expect(densityChoiceFromStored(storedDensityFor(choice))).toBe(choice);
    }
    expect(storedDensityFor("auto")).toBeNull();
  });

  it("keeps Quick Ask ON unless turned off", () => {
    expect(quickAskEnabledFromStored(null)).toBe(true);
    expect(quickAskEnabledFromStored("1")).toBe(true);
    expect(quickAskEnabledFromStored("garbage")).toBe(true);
    expect(quickAskEnabledFromStored("0")).toBe(false);
    for (const enabled of [true, false]) {
      expect(quickAskEnabledFromStored(storedQuickAskFor(enabled))).toBe(enabled);
    }
  });

  it("uses Ctrl+Alt+K / ⌥⌘K and no key the app already binds", () => {
    expect(QUICK_ASK_HOTKEY).toBe("mod+alt+k");
    expect(HOTKEYS.some((def) => def.keys.includes(QUICK_ASK_HOTKEY))).toBe(false);
  });
});

describe("shortcutGroups", () => {
  it("lists only the always-on chords while keyboard triage is off", () => {
    const groups = shortcutGroups({ triage: false, unifiedHome: false, forward: false });
    const keys = groups.flatMap((group) => group.rows.flatMap((row) => row.keys));
    expect(keys.sort()).toEqual(["mod+/", "mod+j", "mod+k"]);
    expect(groups.map((group) => group.group)).toEqual(["general"]);
  });

  it("lists every live key once, grouped, with triage on", () => {
    const groups = shortcutGroups({ triage: true, unifiedHome: true, forward: true });
    expect(groups.map((group) => group.group)).toEqual([
      "general",
      "navigate",
      "triage",
      "lane",
      "select",
      "go",
    ]);
    const labels = groups.flatMap((group) => group.rows.map((row) => row.labelKey));
    expect(new Set(labels).size).toBe(labels.length);
    // Help: `?` and ⌘/ share a label and merge into one row.
    const help = groups[0]?.rows.find((row) => row.labelKey === "keys.help");
    expect(help?.keys.sort()).toEqual(["?", "mod+/"]);
    // Lanes 1–5, one per live lane, never a sixth.
    expect(groups.find((group) => group.group === "lane")?.rows).toHaveLength(CORE_TIERS.length);
  });

  it("lists Forward only while its button can show", () => {
    const labels = (forward: boolean) =>
      shortcutGroups({ triage: true, unifiedHome: true, forward }).flatMap((group) =>
        group.rows.map((row) => row.labelKey),
      );
    expect(labels(true)).toContain("keys.forward");
    expect(labels(false)).not.toContain("keys.forward");
    expect(labels(false)).toHaveLength(labels(true).length - 1);
  });

  it("follows UNIFIED_HOME for the g destinations", () => {
    const go = (unifiedHome: boolean) =>
      shortcutGroups({ triage: true, unifiedHome, forward: true })
        .find((group) => group.group === "go")
        ?.rows.map((row) => row.labelKey) ?? [];
    expect(go(true)).toContain("keys.go.today");
    expect(go(false)).not.toContain("keys.go.today");
  });
});

describe("first run with SHELL_V3", () => {
  it("adds the name step right after connect, and only with the flag", () => {
    expect(stepsFor(false)).toEqual(STEPS);
    expect(stepsFor(true)).toEqual(["connect", "name", "sync", "review", "finish"]);
    expect(nextStep("connect", true)).toBe("name");
    expect(nextStep("name", true)).toBe("sync");
    expect(nextStep("connect", false)).toBe("sync");
    expect(nextStep("finish", true)).toBeNull();
    expect(nextStep("name", false)).toBeNull();
  });
});

describe("strings", () => {
  const tables = { en, ko, zh };

  it("has a name, a search keyword list and copy for everything the screens render", () => {
    const keys = [
      ...ALL_SETTINGS_SECTIONS.flatMap(({ id }) => [
        sectionLabelKey(id),
        `settings.search.keywords.${id}`,
      ]),
      ...SETTINGS_V3_GROUPS.map((group) => group.labelKey),
      ...DENSITY_CHOICES.map((choice) => `settings.density.${choice}`),
      ...DENSITIES.map((density) => `settings.density.now.${density}`),
      ...CORE_TIERS.map((lane) => `firstRun.lanes.${lane}`),
      ...shortcutGroups({ triage: true, unifiedHome: true, forward: true }).flatMap((group) => [
        `keys.group.${group.group}`,
        ...group.rows.map((row) => row.labelKey),
      ]),
      "firstRun.steps.name",
    ];
    for (const [locale, table] of Object.entries(tables)) {
      for (const key of keys) {
        expect(table[key], `${locale}: ${key}`).toBeTruthy();
      }
    }
  });

  it("never names a retired lane in the first-run lane note", () => {
    for (const table of Object.values(tables)) {
      const note = Object.entries(table)
        .filter(([key]) => key.startsWith("firstRun.lanes."))
        .map(([key, value]) => `${key} ${value}`)
        .join(" ");
      expect(note).not.toMatch(/\bAUTO\b|\bCALL\b/);
    }
  });
});

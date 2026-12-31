/**
 * Today v3 (shell-ia.md §4, §11 S2; SHELL_V3) — the pure rules in
 * packages/web/src/app/today/needs-you-model.ts: the flag, what a row's one
 * action does (an approval is reviewed, never approved from the row), the
 * neutral rail for non-lane items, the account label, the 7-row cap, the
 * block's state (first-run sorting vs a true zero), the header's count, the
 * Brief's link and the old Briefing route's redirect.
 */

import type { NeedsYouItem, NeedsYouResponse } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  ALL_APPROVALS_HREF,
  actionLabelKey,
  approvalIds,
  BRIEFING_SETTINGS_HREF,
  briefingRedirect,
  briefLink,
  FULL_BRIEF_HREF,
  kindLabelKey,
  NEEDS_YOU_VISIBLE_ROWS,
  needsYouState,
  needYouPhrase,
  railClass,
  rowAccountLabel,
  rowIntent,
  safeHref,
  todayShellV3,
  visibleRows,
} from "../../../web/src/app/today/needs-you-model";

function item(fields: Partial<NeedsYouItem>): NeedsYouItem {
  return {
    id: "pushMail:m1",
    kind: "pushMail",
    sourceId: "m1",
    title: "Contract",
    why: "Asks for a signature today",
    inboxAccountId: null,
    inboxLabel: "me@example.com",
    primaryAction: "reply",
    href: "/email/m1",
    at: "2026-12-15T01:00:00.000Z",
    overdue: false,
    ...fields,
  };
}

function response(fields: Partial<NeedsYouResponse>): NeedsYouResponse {
  return {
    items: [],
    needsYouCount: 0,
    incomplete: [],
    generatedAt: "2026-12-15T01:00:00.000Z",
    ...fields,
  };
}

describe("todayShellV3", () => {
  it("is on only with SHELL_V3 on top of UNIFIED_HOME", () => {
    expect(todayShellV3({ unifiedHome: true, shellV3: true })).toBe(true);
    expect(todayShellV3({ unifiedHome: true, shellV3: false })).toBe(false);
    expect(todayShellV3({ unifiedHome: true })).toBe(false);
    expect(todayShellV3({ unifiedHome: false, shellV3: true })).toBe(false);
  });

  it("is off for anything that is not a flagged user (default OFF)", () => {
    expect(todayShellV3(null)).toBe(false);
    expect(todayShellV3(undefined)).toBe(false);
    expect(todayShellV3("on")).toBe(false);
    expect(todayShellV3({ unifiedHome: "true", shellV3: "true" })).toBe(false);
  });
});

describe("rowIntent", () => {
  it("opens a review for an approval and never links straight to approving it", () => {
    const intent = rowIntent(
      item({ kind: "approval", sourceId: "pa_1", primaryAction: "review", href: "/x" }),
    );
    expect(intent).toEqual({ kind: "review", actionId: "pa_1" });
  });

  it("follows the server's in-app link for everything else", () => {
    expect(rowIntent(item({}))).toEqual({ kind: "link", href: "/email/m1" });
    expect(
      rowIntent(item({ kind: "account", sourceId: "primary", href: "/settings/accounts" })),
    ).toEqual({ kind: "link", href: "/settings/accounts" });
  });

  it("never follows a link that leaves the app", () => {
    expect(rowIntent(item({ href: "https://evil.example/" }))).toEqual({
      kind: "link",
      href: "/today",
    });
    expect(safeHref("//evil.example/path")).toBe("/today");
    expect(safeHref("javascript:alert(1)")).toBe("/today");
    expect(safeHref("/\\evil.example")).toBe("/today");
    expect(safeHref("/email/a%2Fb")).toBe("/email/a%2Fb");
  });
});

describe("row look", () => {
  it("keeps lane colour for PUSH and MEETING mail and a neutral bar for the rest", () => {
    expect(railClass("pushMail")).toContain("bg-tier-push-ink");
    expect(railClass("meeting")).toContain("bg-tier-meeting-ink");
    for (const kind of ["replyDeadline", "queueMail", "approval", "account"] as const) {
      expect(railClass(kind)).toContain("bg-ink-3");
      expect(railClass(kind)).not.toContain("tier-");
    }
  });

  it("maps every kind and action to its own key", () => {
    expect(kindLabelKey("replyDeadline")).toBe("today.needsYou.kind.replyDeadline");
    expect(actionLabelKey("setDeadline")).toBe("today.needsYou.action.setDeadline");
  });

  it("shows the account label only when there are several accounts", () => {
    expect(rowAccountLabel(item({ inboxLabel: "Work" }), 1)).toBeNull();
    expect(rowAccountLabel(item({ inboxLabel: "Work" }), 2)).toBe("Work");
    expect(rowAccountLabel(item({ inboxLabel: "  " }), 3)).toBeNull();
    expect(rowAccountLabel(item({ inboxLabel: null }), 3)).toBeNull();
  });
});

describe("visibleRows", () => {
  const rows = Array.from({ length: 10 }, (_, i) => i);

  it("caps the list at 7 rows with the rest behind 'N more'", () => {
    expect(NEEDS_YOU_VISIBLE_ROWS).toBe(7);
    const { shown, more } = visibleRows(rows, false);
    expect(shown).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(more).toBe(3);
  });

  it("expands in place, and needs no 'more' at or under the cap", () => {
    expect(visibleRows(rows, true)).toEqual({ shown: rows, more: 0 });
    expect(visibleRows(rows.slice(0, 7), false)).toEqual({ shown: rows.slice(0, 7), more: 0 });
  });
});

describe("needsYouState", () => {
  const list = response({ items: [item({})], needsYouCount: 1 });
  const empty = response({});

  it("shows rows whenever there are rows, even while syncing or refetching", () => {
    expect(needsYouState({ loading: false, failed: false, syncing: true, data: list })).toBe(
      "list",
    );
    expect(needsYouState({ loading: true, failed: true, syncing: false, data: list })).toBe("list");
  });

  it("is loading, then failed with no answer", () => {
    expect(needsYouState({ loading: true, failed: false, syncing: false, data: null })).toBe(
      "loading",
    );
    expect(needsYouState({ loading: false, failed: true, syncing: false, data: null })).toBe(
      "failed",
    );
  });

  it("says Klorn is sorting during the first sync instead of a false zero", () => {
    expect(needsYouState({ loading: false, failed: false, syncing: true, data: empty })).toBe(
      "sorting",
    );
    expect(needsYouState({ loading: false, failed: false, syncing: false, data: empty })).toBe(
      "empty",
    );
  });
});

describe("needYouPhrase", () => {
  it("uses the server's count, never a recount", () => {
    expect(needYouPhrase(response({ items: [], needsYouCount: 4, incomplete: [] }))).toEqual({
      key: "today.v3.header.needYouMany",
      count: "4",
    });
    expect(needYouPhrase(response({ needsYouCount: 1 }))).toEqual({
      key: "today.v3.header.needYouOne",
      count: "1",
    });
  });

  it("says 'nothing' only for a complete zero, and a lower bound when a source failed", () => {
    expect(needYouPhrase(response({ needsYouCount: 0 }))?.key).toBe("today.v3.header.nothing");
    expect(needYouPhrase(response({ needsYouCount: 0, incomplete: ["approval"] }))).toEqual({
      key: "today.v3.header.needYouAtLeast",
      count: "0",
    });
    expect(needYouPhrase(null)).toBeNull();
  });
});

describe("approvalIds", () => {
  it("lists only approval rows", () => {
    expect(
      approvalIds([
        item({}),
        item({ kind: "approval", sourceId: "pa_1" }),
        item({ kind: "account", sourceId: "acc" }),
      ]),
    ).toEqual(["pa_1"]);
  });
});

describe("the Brief and the Full brief route", () => {
  it("links to the Full brief once a briefing exists or is scheduled", () => {
    expect(FULL_BRIEF_HREF).toBe("/today/brief");
    expect(briefLink({ hasPreview: true, scheduled: false }).href).toBe(FULL_BRIEF_HREF);
    expect(briefLink({ hasPreview: false, scheduled: true }).href).toBe(FULL_BRIEF_HREF);
    expect(briefLink({ hasPreview: false, scheduled: false })).toEqual({
      href: BRIEFING_SETTINGS_HREF,
      labelKey: "today.briefing.setUp",
    });
  });

  it("redirects the old Briefing page only when SHELL_V3 is on, keeping query and hash", () => {
    expect(briefingRedirect(false, "?a=1", "#x")).toBeNull();
    expect(briefingRedirect(true, "", "")).toBe("/today/brief");
    expect(briefingRedirect(true, "?from=push", "#prep")).toBe("/today/brief?from=push#prep");
    expect(briefingRedirect(true, "from=push", "prep")).toBe("/today/brief?from=push#prep");
    expect(briefingRedirect(true, "?", "#")).toBe("/today/brief");
  });

  it("keeps All approvals as a route", () => {
    expect(ALL_APPROVALS_HREF).toBe("/assistant/approvals");
  });
});

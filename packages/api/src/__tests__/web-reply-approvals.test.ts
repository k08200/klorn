/**
 * Settings → Assistant → Replies, "Who Klorn may answer for you" (epic #1844,
 * PR2): the pure rules in
 * packages/web/src/app/settings/_sections/reply-approvals-model.ts. What the
 * screen says about consent must be exactly what the server will honour, so an
 * answer it cannot read is an error, never an empty list.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type ApprovalsView,
  approvalFailureKey,
  inactiveReason,
  isMissingApproval,
  parseApprovals,
  readyInboxes,
  sendNotice,
  withoutGrant,
} from "../../../web/src/app/settings/_sections/reply-approvals-model";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

const webSrc = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "web", "src");
const read = (path: string) => readFileSync(join(webSrc, path), "utf8");

const GRANT = {
  id: "g-1",
  inbox: "primary",
  inboxAddress: "me@mine.test",
  address: "jane@example.com",
  grantedAt: "2026-11-29T00:00:00.000Z",
  grantedVia: "SETTINGS",
  expiresAt: null,
  inEffect: true,
};
const RAW = {
  grants: [GRANT],
  suggestions: [{ inbox: "primary", address: "bob@example.com", sends: 3, authored: 1 }],
  inboxes: [
    { inbox: "primary", address: "me@mine.test", status: "ready" },
    { inbox: "lia-1", address: "work@corp.test", status: "reconnect" },
  ],
  autoSend: "on",
};
const view = (over: Record<string, unknown> = {}): ApprovalsView => {
  const parsed = parseApprovals({ ...RAW, ...over });
  if (!parsed) throw new Error("fixture did not parse");
  return parsed;
};

describe("parseApprovals", () => {
  it("reads what the API sends", () => {
    expect(view()).toEqual({
      grants: [
        {
          id: "g-1",
          inbox: "primary",
          inboxAddress: "me@mine.test",
          address: "jane@example.com",
          grantedAt: "2026-11-29T00:00:00.000Z",
          expiresAt: null,
          inEffect: true,
        },
      ],
      suggestions: [{ inbox: "primary", address: "bob@example.com", sends: 3 }],
      inboxes: RAW.inboxes,
      autoSend: "on",
    });
  });

  it("is an error, never an empty list, for an answer it cannot read", () => {
    const { inboxes: _i, ...olderApi } = RAW;
    const { inEffect: _e, ...olderGrant } = GRANT;
    for (const raw of [
      null,
      undefined,
      "nope",
      {},
      olderApi,
      { ...RAW, autoSend: "maybe" },
      { ...RAW, grants: [olderGrant] },
      { ...RAW, grants: "none" },
      { ...RAW, suggestions: [{ inbox: "primary" }] },
      { ...RAW, inboxes: [{ inbox: "primary", address: 1, status: "ready" }] },
      { ...RAW, inboxes: [{ inbox: "primary", address: null, status: "new-status" }] },
    ]) {
      expect(parseApprovals(raw), JSON.stringify(raw)).toBeNull();
    }
  });
});

describe("readyInboxes", () => {
  it("offers only inboxes an approval takes effect on", () => {
    expect(readyInboxes(view()).map((i) => i.inbox)).toEqual(["primary"]);
    const pending = [{ inbox: "primary", address: null, status: "pending" }];
    expect(readyInboxes(view({ inboxes: pending }))).toEqual([]);
  });
});

describe("inactiveReason", () => {
  const reasonFor = (grant: Record<string, unknown>, inboxes: unknown = RAW.inboxes) => {
    const v = view({ grants: [{ ...GRANT, inEffect: false, ...grant }], inboxes });
    return inactiveReason(v.grants[0] as ApprovalsView["grants"][number], v.inboxes);
  };

  it("is nothing for an approval in effect", () => {
    const v = view();
    expect(inactiveReason(v.grants[0] as ApprovalsView["grants"][number], v.inboxes)).toBeNull();
  });

  it("says the account changed when the inbox is another account now, or gone", () => {
    expect(reasonFor({ inboxAddress: "previous@mine.test" })).toBe("changed");
    expect(reasonFor({ inbox: "lia-gone" })).toBe("changed");
  });

  it("says the inbox is unavailable while it needs reconnecting or its address is unread", () => {
    expect(reasonFor({ inbox: "lia-1", inboxAddress: "work@corp.test" })).toBe("unavailable");
    for (const status of ["reconnect", "pending"]) {
      expect(reasonFor({}, [{ inbox: "primary", address: null, status }])).toBe("unavailable");
    }
  });
});

describe("sendNotice", () => {
  const none = { grants: [{ ...GRANT, inEffect: false }] };

  it("warns in auto mode that nothing is sent until someone's approval is in effect", () => {
    expect(sendNotice(view({ grants: [] }), "AUTO")).toBe("nobody");
    expect(sendNotice(view(none), "AUTO")).toBe("nobody");
    expect(sendNotice(view(), "AUTO")).toBeNull();
  });

  it("says nothing about auto mode to someone who does not use it", () => {
    expect(sendNotice(view({ grants: [] }), "BASIC")).toBeNull();
    expect(sendNotice(view({ autoSend: "paused" }), "BASIC")).toBeNull();
  });

  it("says in either mode when the organization turned automatic replies off", () => {
    expect(sendNotice(view({ autoSend: "org" }), "AUTO")).toBe("org");
    expect(sendNotice(view({ autoSend: "org" }), "BASIC")).toBe("org");
  });

  it("says nothing about auto mode while the mode is unknown (not loaded, or failed)", () => {
    expect(sendNotice(view({ grants: [] }), null)).toBeNull();
    expect(sendNotice(view({ autoSend: "paused" }), null)).toBeNull();
    expect(sendNotice(view({ autoSend: "plan" }), null)).toBe("plan");
    expect(sendNotice(view({ autoSend: "org" }), null)).toBe("org");
  });

  it("says when auto mode's sending is paused, before anything about approvals", () => {
    expect(sendNotice(view({ grants: [], autoSend: "paused" }), "AUTO")).toBe("paused");
  });

  it("says in either mode when the plan has no automatic replies (rules need it too)", () => {
    expect(sendNotice(view({ autoSend: "plan" }), "AUTO")).toBe("plan");
    expect(sendNotice(view({ autoSend: "plan" }), "BASIC")).toBe("plan");
  });
});

describe("withoutGrant", () => {
  it("drops only the removed approval, without changing the original", () => {
    const before = view({ grants: [GRANT, { ...GRANT, id: "g-2" }] });
    expect(withoutGrant(before, "g-1").grants.map((g) => g.id)).toEqual(["g-2"]);
    expect(before.grants).toHaveLength(2);
  });
});

describe("failures", () => {
  it("maps the API's fixed codes to translated copy, and anything else to the generic one", () => {
    const api = (body: unknown) => new Error(`API 400: ${JSON.stringify(body)}`);
    expect(approvalFailureKey(api({ code: "INVALID_ADDRESS", error: "x" }))).toBe(
      "settings.approvals.error.invalidAddress",
    );
    expect(approvalFailureKey(api({ code: "INBOX_UNAVAILABLE", error: "x" }))).toBe(
      "settings.approvals.error.inboxUnavailable",
    );
    expect(approvalFailureKey(api({ code: "NEVER_ANSWERED", error: "x" }))).toBe(
      "settings.approvals.error.neverAnswered",
    );
    for (const err of [api({ code: "toString" }), new Error("API 500: {"), "offline", null]) {
      expect(approvalFailureKey(err)).toBe("settings.approvals.error.save");
    }
  });

  it("reads only the API's own NOT_FOUND as already removed, never a bare 404", () => {
    const answer = (status: number, body: string) => new Error(`API ${status}: ${body}`);
    expect(isMissingApproval(answer(404, '{"success":false,"code":"NOT_FOUND"}'))).toBe(true);
    // A proxy, a missing route or an older API: the approval may still be live.
    expect(isMissingApproval(answer(404, "{}"))).toBe(false);
    expect(isMissingApproval(answer(404, "<html>Not Found</html>"))).toBe(false);
    expect(isMissingApproval(answer(500, '{"code":"NOT_FOUND"}'))).toBe(false);
    expect(isMissingApproval("API 404")).toBe(false);
  });
});

describe("the screen", () => {
  const component = read("app/settings/_sections/reply-approvals.tsx");

  it("approves one person per click: no approve-all (founder decision 4)", () => {
    expect(component.match(/"\/api\/autonomy\/contacts"/g)?.length).toBe(2); // one read, one approve
    expect(component).not.toMatch(/Promise\.all|allowAll|approveAll/);
  });

  it("is part of the replies panel, next to the mode", () => {
    expect(read("app/settings/_sections/replies-panel.tsx")).toContain(
      "<ReplyApprovals mode={config ? attentionMode : null} />",
    );
  });

  it("no longer says sending is not switched on yet: it is, by default", () => {
    for (const [name, table] of Object.entries({ en, ko, zh })) {
      expect(Object.keys(table), name).not.toContain("settings.autoMode.flagNote");
    }
    expect(read("app/settings/_sections/replies-panel.tsx")).not.toContain("flagNote");
  });

  it("has every string it uses in en, ko and zh, each with the same placeholders", () => {
    const keys = Object.keys(en).filter((key) => key.startsWith("settings.approvals."));
    expect(keys.length).toBeGreaterThan(15);
    const slots = (text: string | undefined) => (text?.match(/\{\w+\}/g) ?? []).sort();
    for (const key of keys) {
      for (const [name, table] of Object.entries({ ko, zh })) {
        expect(table[key], `${name} ${key}`).toBeTruthy();
        expect(slots(table[key]), `${name} ${key}`).toEqual(slots(en[key]));
      }
    }
    for (const notice of ["plan", "org", "paused", "nobody"]) {
      expect(keys).toContain(`settings.approvals.notice.${notice}`);
    }
    for (const used of component.matchAll(/t\(\s*"(settings\.approvals\.[\w.]+)"/g)) {
      expect(keys, used[1]).toContain(used[1]);
    }
  });
});

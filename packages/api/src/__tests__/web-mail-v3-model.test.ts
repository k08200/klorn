// Mail v3 (redesign 2026-12, docs/design/redesign-2026-12/mail.md §12 W1–W4,
// MAIL_V3) — the pure model in packages/web/src/components/mail/mail-v3-model.ts
// and the held-send store behind the undo-send toast.
import type { EmailLaneCounts, InboxOption } from "@klorn/contract";
import { describe, expect, it, vi } from "vitest";
import {
  clearHeldSend,
  currentHeldSend,
  holdSend,
  subscribeHeldSend,
} from "../../../web/src/components/mail/held-send-store";
import {
  ACCOUNT_LABEL_MAX,
  accountChips,
  accountMonogram,
  apiErrorStatus,
  cancelHeldSendPath,
  cancelOutcome,
  chipFor,
  cycleLane,
  defaultFrom,
  dialogFrom,
  firstNonEmptyLane,
  fromOptions,
  groupsConversations,
  isHeldSend,
  LANE_SWITCHER,
  laneCycleKey,
  laneSegmentCounts,
  mailV3On,
  nextNonEmptyLane,
  noSenderKey,
  paneRowDensity,
  parseBriefOpen,
  parseConversations,
  readerBrief,
  replyFromSuggestion,
  rowDensity,
  showsAccountChip,
  suggestedRepliesPath,
  suggestedReplyChips,
  undoSecondsLeft,
  withConversations,
} from "../../../web/src/components/mail/mail-v3-model";

function counts(totals: Partial<Record<keyof EmailLaneCounts, number>>): EmailLaneCounts {
  const lane = (total = 0) => ({ total, unread: Math.min(total, 1) });
  return {
    PUSH: lane(totals.PUSH),
    MEETING: lane(totals.MEETING),
    QUEUE: lane(totals.QUEUE),
    INFO: lane(totals.INFO),
    SILENT: lane(totals.SILENT),
  };
}

function inbox(partial: Partial<InboxOption>): InboxOption {
  return {
    id: null,
    email: null,
    kind: "primary",
    needsReconnect: false,
    provider: "GOOGLE",
    purpose: null,
    ...partial,
  };
}

describe("the MAIL_V3 flag gate", () => {
  it("is on only for an explicit true, on top of MAIL_V2", () => {
    expect(mailV3On({ mailV2: true, mailV3: true })).toBe(true);
    expect(mailV3On({ mailV2: true, mailV3: false })).toBe(false);
    expect(mailV3On({ mailV2: true })).toBe(false);
    expect(mailV3On({ mailV3: true })).toBe(false);
    expect(mailV3On({ mailV2: false, mailV3: true })).toBe(false);
    expect(mailV3On(null)).toBe(false);
    expect(mailV3On(undefined)).toBe(false);
  });
});

describe("W1 row density (F2)", () => {
  const base = {
    stamped: "default" as const,
    densityV3: false,
    shell: "web" as const,
    width: 1440,
    finePointer: true,
    coarsePointer: false,
  };

  it("is compact on a wide fine-pointer desktop, default below 1200px", () => {
    expect(rowDensity(base)).toBe("compact");
    expect(rowDensity({ ...base, width: 1199 })).toBe("default");
    expect(rowDensity({ ...base, width: 800 })).toBe("default");
  });

  it("is comfortable on touch and in the mobile shell, compact in the Windows shell", () => {
    expect(rowDensity({ ...base, coarsePointer: true, finePointer: false })).toBe("comfortable");
    expect(rowDensity({ ...base, shell: "capacitor" })).toBe("comfortable");
    expect(rowDensity({ ...base, shell: "tauri", width: 1024 })).toBe("compact");
  });

  it("follows the DENSITY_V3 stamp (the person's choice) when that flag is on", () => {
    expect(rowDensity({ ...base, densityV3: true, stamped: "default" })).toBe("default");
    expect(rowDensity({ ...base, densityV3: true, stamped: "comfortable" })).toBe("comfortable");
  });

  it("never gives a coarse pointer the 36px row (WCAG 2.5.8)", () => {
    expect(rowDensity({ ...base, densityV3: true, stamped: "compact", coarsePointer: true })).toBe(
      "comfortable",
    );
  });

  it("never puts the one-line row in a window under 600px, whatever was chosen", () => {
    const windows = { ...base, shell: "tauri" as const };
    const chosen = { ...base, densityV3: true, stamped: "compact" as const };
    for (const inputs of [windows, chosen]) {
      expect(rowDensity({ ...inputs, width: 599 })).toBe("default");
      expect(rowDensity({ ...inputs, width: 390 })).toBe("default");
      expect(rowDensity({ ...inputs, width: 600 })).toBe("compact");
    }
    expect(rowDensity({ ...chosen, width: 390, coarsePointer: true })).toBe("comfortable");
  });

  it("never puts the one-line row in the split view's narrow list column", () => {
    expect(paneRowDensity("compact", true)).toBe("default");
    expect(paneRowDensity("compact", false)).toBe("compact");
    expect(paneRowDensity("comfortable", true)).toBe("comfortable");
  });
});

describe("W1 account chips (MD-4)", () => {
  it("uses the user's label, else a Gmail local part, else the provider", () => {
    const chips = accountChips([
      inbox({ email: "k0820086@gmail.com" }),
      inbox({ id: "l1", kind: "linked", email: "me@naver.com", provider: "NAVER", label: "Naver" }),
      inbox({ id: "l2", kind: "linked", email: "x@icloud.com", provider: "ICLOUD" }),
    ]);
    expect(chips.map((chip) => chip.name)).toEqual(["k0820086", "Naver", "iCloud"]);
    expect(chips.map((chip) => chip.scope)).toEqual(["primary", "l1", "l2"]);
    expect(chips.map((chip) => chip.linkedId)).toEqual([null, "l1", "l2"]);
  });

  it("adds the local part when two non-Gmail accounts share a provider", () => {
    const chips = accountChips([
      inbox({ id: "a", kind: "linked", email: "one@corp.com", provider: "IMAP" }),
      inbox({ id: "b", kind: "linked", email: "two@corp.com", provider: "IMAP" }),
    ]);
    expect(chips[0].name).not.toBe(chips[1].name);
    expect(chips[0].name).toContain("one");
  });

  it("cuts the label to 10 characters and makes a 1–2 character monogram", () => {
    const [chip] = accountChips([inbox({ label: "Side project work" })]);
    expect(Array.from(chip.short).length).toBeLessThanOrEqual(ACCOUNT_LABEL_MAX);
    expect(chip.short.endsWith("…")).toBe(true);
    expect(chip.monogram).toBe("SP");
    expect(accountMonogram("work")).toBe("W");
    expect(accountMonogram("네이버")).toBe("네");
    expect(accountMonogram("")).toBe("@");
  });

  it("shows the chip only from the second account, and finds a row's account", () => {
    const chips = accountChips([inbox({}), inbox({ id: "l1", kind: "linked" })]);
    expect(showsAccountChip(chips.slice(0, 1))).toBe(false);
    expect(showsAccountChip(chips)).toBe(true);
    expect(chipFor(null, chips)?.scope).toBe("primary");
    expect(chipFor("l1", chips)?.scope).toBe("l1");
    expect(chipFor("gone", chips)).toBeNull();
  });
});

describe("W2 lanes (MD-1, F2)", () => {
  it("opens on the first non-empty lane, PUSH first, never SILENT", () => {
    expect(firstNonEmptyLane(counts({ PUSH: 2, QUEUE: 5 }))).toBe("PUSH");
    expect(firstNonEmptyLane(counts({ MEETING: 1, QUEUE: 5 }))).toBe("MEETING");
    expect(firstNonEmptyLane(counts({ INFO: 3 }))).toBe("INFO");
    expect(firstNonEmptyLane(counts({ SILENT: 9 }))).toBe("QUEUE");
    expect(firstNonEmptyLane(counts({}))).toBe("QUEUE");
    expect(firstNonEmptyLane(null)).toBe("QUEUE");
  });

  it("points an empty lane to the next one with mail, wrapping round", () => {
    expect(nextNonEmptyLane("PUSH", counts({ MEETING: 1 }))).toEqual({ lane: "MEETING", count: 1 });
    expect(nextNonEmptyLane("INFO", counts({ PUSH: 4 }))).toEqual({ lane: "PUSH", count: 4 });
    expect(nextNonEmptyLane("QUEUE", counts({ QUEUE: 3 }))).toBeNull();
    expect(nextNonEmptyLane("PUSH", null)).toBeNull();
  });

  it("offers all five lanes and All, and [ / ] cycle through them", () => {
    expect(LANE_SWITCHER).toEqual(["PUSH", "MEETING", "QUEUE", "INFO", "SILENT", "ALL"]);
    expect(cycleLane("PUSH", 1)).toBe("MEETING");
    expect(cycleLane("ALL", 1)).toBe("PUSH");
    expect(cycleLane("PUSH", -1)).toBe("ALL");
  });

  it("only takes a bare [ / ] outside a text field", () => {
    const key = (k: string, extra: Partial<Parameters<typeof laneCycleKey>[0]> = {}) =>
      laneCycleKey({
        key: k,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        target: { tagName: "DIV" },
        ...extra,
      });
    expect(key("]")).toBe(1);
    expect(key("[")).toBe(-1);
    expect(key("x")).toBeNull();
    expect(key("]", { metaKey: true })).toBeNull();
    expect(key("]", { target: { tagName: "INPUT" } })).toBeNull();
    expect(key("]", { target: { tagName: "div", isContentEditable: true } })).toBeNull();
  });

  it("counts a segment's unread and total, All summing every lane", () => {
    expect(laneSegmentCounts("PUSH", counts({ PUSH: 3 }))).toEqual({
      unread: 1,
      total: 3,
      empty: false,
    });
    expect(laneSegmentCounts("MEETING", counts({}))?.empty).toBe(true);
    expect(laneSegmentCounts("ALL", counts({ PUSH: 1, INFO: 2 }))).toEqual({
      unread: 2,
      total: 3,
      empty: false,
    });
    expect(laneSegmentCounts("PUSH", null)).toBeNull();
  });

  it("groups a lane page by thread unless a search or the thread filter is on", () => {
    const view = { lane: "QUEUE" as const, account: "all", filter: "none", search: "" };
    expect(groupsConversations(view, true)).toBe(true);
    expect(groupsConversations(view, false)).toBe(false);
    expect(groupsConversations({ ...view, search: "anna" }, true)).toBe(false);
    expect(groupsConversations({ ...view, filter: "threads" }, true)).toBe(false);
    expect(withConversations("/api/email?page=1&tier=QUEUE", view, true)).toBe(
      "/api/email?page=1&tier=QUEUE&threads=1",
    );
    expect(withConversations("/api/email?page=1&tier=QUEUE", view, false)).toBe(
      "/api/email?page=1&tier=QUEUE",
    );
    expect(withConversations("/api/email/threads?page=1", view, true)).toBe(
      "/api/email/threads?page=1",
    );
    expect(parseConversations(null)).toBe(true);
    expect(parseConversations("0")).toBe(false);
  });
});

describe("W3 reader Brief (MD-7)", () => {
  it("leaves the Brief out when there is neither a summary nor a reason", () => {
    expect(readerBrief({ summary: "  ", why: null, lane: "QUEUE" })).toBeNull();
    expect(
      readerBrief({ summary: null, why: { kind: "quote", text: " " }, lane: null }),
    ).toBeNull();
    expect(readerBrief({ summary: "Asks for Thursday.", why: null, lane: "MEETING" })).toEqual({
      summary: "Asks for Thursday.",
      why: null,
      lane: "MEETING",
    });
  });

  it("orders, trims, de-duplicates and caps the suggested replies at three", () => {
    expect(
      suggestedReplyChips({
        replies: [
          { tone: "info", text: "Can you share the deck?" },
          { tone: "accept", text: "  Thursday works.  " },
          { tone: "decline", text: "" },
          { tone: "decline", text: "thursday works." },
        ],
      }),
    ).toEqual([
      { tone: "accept", text: "Thursday works." },
      { tone: "info", text: "Can you share the deck?" },
    ]);
    expect(suggestedReplyChips(null)).toEqual([]);
    expect(suggestedReplyChips({ replies: "x" as never })).toEqual([]);
  });

  it("turns a suggestion into a reply draft — to the sender, Re: once", () => {
    expect(
      replyFromSuggestion({ from: "Anna <a@x.com>", senderEmail: "a@x.com", subject: "Q4" }, "Yes"),
    ).toEqual({ to: "a@x.com", subject: "Re: Q4", body: "Yes" });
    expect(replyFromSuggestion({ from: "b@y.com", subject: "RE: Q4" }, "No").subject).toBe(
      "RE: Q4",
    );
    // A website form's mail: the visitor's address, or none, never the form's own.
    const form = { from: "noreply@x.com", senderEmail: "noreply@x.com", subject: "New" };
    for (const replyTo of ["jo@y.com", null]) {
      expect(replyFromSuggestion({ ...form, websiteForm: { replyTo } }, "").to).toBe(replyTo ?? "");
    }
    expect(parseBriefOpen(null)).toBe(true);
    expect(parseBriefOpen("0")).toBe(false);
    expect(suggestedRepliesPath("e/1")).toBe("/api/email/e%2F1/suggested-replies");
  });
});

describe("W4 compose: From (MD-5) and undo send (MD-6)", () => {
  const options = fromOptions(
    accountChips([
      inbox({ email: "me@gmail.com" }),
      inbox({ id: "work", kind: "linked", email: "me@work.com", label: "Work" }),
      inbox({ id: "old", kind: "linked", email: "me@old.com", needsReconnect: true }),
    ]),
  );

  it("lists every account, a reconnect-needed one disabled", () => {
    expect(options.map((option) => [option.value, option.label, option.disabled])).toEqual([
      ["primary", "me@gmail.com", false],
      ["work", "Work", false],
      ["old", "me@old.com", true],
    ]);
  });

  it("defaults to the facet, then the last used, then the primary", () => {
    expect(defaultFrom(options, { facet: "work", lastUsed: null })).toBe("work");
    expect(defaultFrom(options, { facet: "all", lastUsed: "work" })).toBe("work");
    expect(defaultFrom(options, { facet: "old", lastUsed: null })).toBe("primary");
    expect(defaultFrom(options, { facet: null, lastUsed: "gone" })).toBe("primary");
    expect(defaultFrom([], { facet: null, lastUsed: null })).toBeNull();
    expect(
      defaultFrom([{ value: "x", label: "X", email: null, disabled: true }], {
        facet: null,
        lastUsed: null,
      }),
    ).toBeNull();
  });

  it("never offers an account that cannot send, and never starts from it", () => {
    const inboxes = [
      inbox({ email: "me@naver.com", canSend: false }),
      inbox({ id: "naver", kind: "linked", email: "me@naver.com", canSend: true }),
      inbox({ id: "other", kind: "linked", email: "me@other.com", canSend: false }),
    ];
    const some = fromOptions(accountChips(inboxes));
    expect(some.map((option) => option.value)).toEqual(["naver"]);
    for (const wanted of ["all", "primary", "other"]) {
      expect(defaultFrom(some, { facet: wanted, lastUsed: "primary" })).toBe("naver");
      expect(dialogFrom(some, { picked: "primary", facet: wanted })).toBe("naver");
    }
    expect(noSenderKey(inboxes.slice(0, 1))).toBe("mailV3.from.notConnected");
    expect(noSenderKey([inboxes[0], inboxes[2]])).toBe("mailV3.from.none");
    for (const known of [undefined, [], inboxes]) expect(noSenderKey(known)).toBeNull();
    // An older server does not say: every account is offered, as before.
    expect(fromOptions(accountChips([inbox({ email: "me@gmail.com" })]))).toHaveLength(1);
  });

  it("picks the older dialog's From: the pick, the list's account, then the primary (#2136)", () => {
    const option = (value: string, disabled = false) => ({
      value,
      label: value,
      email: null,
      disabled,
    });
    const options = [option("primary"), option("work"), option("broken", true)];
    expect(dialogFrom(options, { picked: null, facet: "work" })).toBe("work");
    expect(dialogFrom(options, { picked: "primary", facet: "work" })).toBe("primary");
    expect(dialogFrom(options, { picked: null, facet: "all" })).toBe("primary");
    expect(dialogFrom(options, { picked: "gone", facet: "work" })).toBe("work");
    expect(dialogFrom(options, { picked: null, facet: "broken" })).toBe("primary");
    // Accounts not known yet: a scoped list still names its account.
    expect(dialogFrom([], { picked: null, facet: "work" })).toBe("work");
    expect(dialogFrom([], { picked: null, facet: "all" })).toBeNull();
  });

  it("recognises a held send and counts down its window", () => {
    const held = {
      held: true,
      outboxId: "o1",
      sendAt: "2026-12-15T10:00:10.000Z",
      delaySeconds: 10,
    };
    expect(isHeldSend(held)).toBe(true);
    expect(isHeldSend({ ...held, outboxId: "" })).toBe(false);
    expect(isHeldSend({ id: "gmail-1" })).toBe(false);
    expect(isHeldSend(null)).toBe(false);
    const start = Date.parse("2026-12-15T10:00:00.000Z");
    expect(undoSecondsLeft(held.sendAt, start)).toBe(10);
    expect(undoSecondsLeft(held.sendAt, start + 9_100)).toBe(1);
    expect(undoSecondsLeft(held.sendAt, start + 10_000)).toBe(0);
    expect(undoSecondsLeft("not a date", start)).toBe(0);
  });

  it("reads the cancel's answer: 200 undone, 409 too late, 404 gone", () => {
    expect(cancelOutcome(200)).toBe("cancelled");
    expect(cancelOutcome(409)).toBe("too-late");
    expect(cancelOutcome(404)).toBe("gone");
    expect(cancelOutcome(500)).toBe("failed");
    expect(cancelOutcome(0)).toBe("failed");
    expect(cancelHeldSendPath("o/1")).toBe("/api/email/outbox/o%2F1/cancel");
    expect(apiErrorStatus(new Error('API 409: {"status":"SENT"}'))).toBe(409);
    expect(apiErrorStatus(new Error("network down"))).toBeNull();
    expect(apiErrorStatus("API 404: nope")).toBe(404);
  });

  it("keeps one held send — the latest — and tells its readers", () => {
    const listener = vi.fn();
    const stop = subscribeHeldSend(listener);
    const restore = vi.fn();
    holdSend(
      { held: true, outboxId: "a", sendAt: "2026-12-15T10:00:10Z", delaySeconds: 10 },
      { subject: "First" },
    );
    holdSend(
      { held: true, outboxId: "b", sendAt: "2026-12-15T10:00:20Z", delaySeconds: 10 },
      { subject: "Second", restore },
    );
    expect(currentHeldSend()?.outboxId).toBe("b");
    clearHeldSend("a");
    expect(currentHeldSend()?.outboxId).toBe("b");
    currentHeldSend()?.restore?.();
    expect(restore).toHaveBeenCalledOnce();
    clearHeldSend("b");
    expect(currentHeldSend()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
  });
});

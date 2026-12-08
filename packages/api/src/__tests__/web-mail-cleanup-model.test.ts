/**
 * docs/design/mail-cleanup-actions.md, PR3 — the web's clean-up model
 * (packages/web/src/app/email/_v2/mail-cleanup-model.ts): which actions a row
 * offers under which flag, the requests the service gets (ids ≤ 100 per call,
 * plans, undo), when a confirm is needed (decision 7), how a batch reads in
 * "Recently cleaned", the reader → list hand-off, and that with both flags off
 * nothing new is offered and the reader's requests are today's.
 */

import { describe, expect, it } from "vitest";
import {
  actionRequests,
  batchPhase,
  batchProgress,
  CLEANUP_OFF,
  type CleanupBatch,
  canCleanLane,
  cleanupFlags,
  entriesBlockedReason,
  errorCodeOf,
  errorKey,
  failureKey,
  HANDOFF_SUBJECT_MAX,
  isInSpam,
  isUnsafeChar,
  laneSelector,
  MAX_IDS_PER_REQUEST,
  mailEntries,
  mergeResults,
  needsConfirm,
  planCancelPath,
  planConfirmRequest,
  planRequest,
  readBatchHandoff,
  readerMailRequest,
  restoreChoice,
  senderSelector,
  sharedSender,
  undoPath,
  writeBatchHandoff,
} from "../../../web/src/app/email/_v2/mail-cleanup-model";

const ON = { cleanup: true, spam: true, senderBlock: false, unsubscribe: false };
const CLEANUP_ONLY = { cleanup: true, spam: false, senderBlock: false, unsubscribe: false };
const ALL = { cleanup: true, spam: true, senderBlock: true, unsubscribe: true };
const listMail = { labels: ["INBOX"], unsubscribable: true };
const inbox = { labels: ["INBOX", "UNREAD"] };
const spam = { labels: ["SPAM"] };

describe("cleanupFlags", () => {
  it("is off for an older API or a signed-out page", () => {
    expect(cleanupFlags(null)).toEqual(CLEANUP_OFF);
    expect(cleanupFlags({})).toEqual(CLEANUP_OFF);
  });

  it("needs the clean-up flag for spam too: spam alone opens nothing", () => {
    expect(cleanupFlags({ mailSpamActions: true })).toEqual(CLEANUP_OFF);
    expect(cleanupFlags({ mailCleanup: true })).toEqual(CLEANUP_ONLY);
    expect(cleanupFlags({ mailCleanup: true, mailSpamActions: true })).toEqual(ON);
  });

  it("opens Block sender only with /me user.senderBlock, and never without the two flags it needs", () => {
    expect(cleanupFlags({ senderBlock: true })).toEqual(CLEANUP_OFF);
    expect(cleanupFlags({ mailCleanup: true, senderBlock: true }).senderBlock).toBe(false);
    expect(
      cleanupFlags({ mailCleanup: true, mailSpamActions: true, senderBlock: true }).senderBlock,
    ).toBe(true);
  });

  it("opens Unsubscribe only with /me user.unsubscribeActions, and never without the clean-up flag", () => {
    expect(cleanupFlags({ unsubscribeActions: true })).toEqual(CLEANUP_OFF);
    expect(cleanupFlags({ mailCleanup: true, unsubscribeActions: true }).unsubscribe).toBe(true);
    expect(cleanupFlags({ mailCleanup: true }).unsubscribe).toBe(false);
  });
});

describe("mailEntries (the row sheet, desktop menu and reader More list)", () => {
  it("offers nothing new with both flags off", () => {
    expect(mailEntries(inbox, CLEANUP_OFF)).toEqual([]);
    expect(mailEntries(spam, CLEANUP_OFF)).toEqual([]);
  });

  it("offers only Delete while the spam flag is off", () => {
    expect(mailEntries(inbox, CLEANUP_ONLY).map((entry) => entry.id)).toEqual(["trash"]);
  });

  it("offers Report spam on inbox mail, Delete last", () => {
    const entries = mailEntries(inbox, ON);
    expect(entries.map((entry) => entry.id)).toEqual(["report_spam", "trash"]);
    expect(entries.at(-1)?.destructive).toBe(true);
  });

  it("offers Not spam and Keep in spam on spam-folder mail, never Report spam", () => {
    expect(mailEntries(spam, ON).map((entry) => entry.id)).toEqual([
      "not_spam",
      "keep_spam",
      "trash",
    ]);
    expect(isInSpam(spam)).toBe(true);
    expect(isInSpam(inbox)).toBe(false);
  });

  it("maps each entry to a service action and an i18n key", () => {
    const byId = Object.fromEntries(mailEntries(spam, ON).map((entry) => [entry.id, entry]));
    expect(byId.not_spam.action).toBe("not_spam");
    expect(byId.keep_spam.action).toBe("spam");
    expect(byId.trash.action).toBe("trash");
    for (const entry of mailEntries(spam, ON)) expect(entry.labelKey).toMatch(/^mailClean\./);
  });

  it("adds Block sender… only with the block flag; it opens its sheet, it runs no action", () => {
    expect(mailEntries(inbox, ON).map((entry) => entry.id)).not.toContain("block_sender");
    const block = mailEntries(inbox, { ...ON, senderBlock: true }).find(
      (entry) => entry.id === "block_sender",
    );
    expect(block).toEqual({
      id: "block_sender",
      kind: "sheet",
      labelKey: "mailClean.entry.blockSender",
      destructive: false,
    });
  });

  it("adds Unsubscribe… only with the unsubscribe flag, and only on list mail", () => {
    expect(mailEntries(listMail, ON).map((entry) => entry.id)).not.toContain("unsubscribe");
    const flags = { ...ON, unsubscribe: true };
    expect(mailEntries(listMail, flags).map((entry) => entry.id)).toContain("unsubscribe");
    // Mail without List-Unsubscribe, or a caller that does not say (the reader, whose
    // header already holds Unsubscribe): no entry.
    expect(
      mailEntries({ ...listMail, unsubscribable: false }, flags).map((e) => e.id),
    ).not.toContain("unsubscribe");
    expect(mailEntries(inbox, flags).map((entry) => entry.id)).not.toContain("unsubscribe");
  });

  it("orders every entry with all flags on: spam, Unsubscribe…, Block sender…, Delete last", () => {
    expect(mailEntries(listMail, ALL).map((entry) => entry.id)).toEqual([
      "report_spam",
      "unsubscribe",
      "block_sender",
      "trash",
    ]);
    const kinds = Object.fromEntries(mailEntries(listMail, ALL).map((e) => [e.id, e.kind]));
    expect(kinds).toEqual({
      report_spam: "action",
      unsubscribe: "sheet",
      block_sender: "sheet",
      trash: "action",
    });
  });

  it("the sheet entries never appear with the clean-up flag off, whatever else /me says", () => {
    const off = { ...ALL, cleanup: false };
    expect(mailEntries(listMail, off)).toEqual([]);
  });
});

describe("entriesBlockedReason", () => {
  it("blocks demo mail and mail of an account that needs reconnecting, with a reason", () => {
    expect(entriesBlockedReason({ isDemo: true, needsReconnect: true })).toBe("keys.reason.demo");
    expect(entriesBlockedReason({ isDemo: false, needsReconnect: true })).toBe(
      "mailClean.blocked.reconnect",
    );
    expect(entriesBlockedReason({ isDemo: false, needsReconnect: false })).toBe(null);
  });
});

describe("requests", () => {
  it("sends ids in calls of at most 100", () => {
    const ids = Array.from({ length: 230 }, (_, index) => `e${index}`);
    const requests = actionRequests("trash", ids);
    expect(requests.map((request) => request.body.ids.length)).toEqual([100, 100, 30]);
    expect(requests.every((request) => request.path === "/api/email/actions")).toBe(true);
    expect(requests[0].body.action).toBe("trash");
    expect(MAX_IDS_PER_REQUEST).toBe(100);
  });

  it("drops repeated ids (the route refuses duplicates)", () => {
    expect(actionRequests("archive", ["a", "b", "a"])[0].body.ids).toEqual(["a", "b"]);
    expect(actionRequests("archive", [])).toEqual([]);
  });

  it("builds plan, confirm, cancel and undo paths with encoded ids", () => {
    expect(planRequest("archive", { lanes: ["INFO"], olderThanDays: 30 })).toEqual({
      path: "/api/email/actions/plan",
      body: { action: "archive", selector: { lanes: ["INFO"], olderThanDays: 30 } },
    });
    expect(planConfirmRequest({ planId: "p/1", idsHash: "h" })).toEqual({
      path: "/api/email/actions/plans/p%2F1/confirm",
      body: { idsHash: "h" },
    });
    expect(planCancelPath("p 1")).toBe("/api/email/actions/plans/p%201/cancel");
    expect(undoPath("b?1")).toBe("/api/email/actions/b%3F1/undo");
  });

  it("scopes a lane selector to the viewed account, never 'all'", () => {
    expect(laneSelector("INFO", 30, "all")).toEqual({ lanes: ["INFO"], olderThanDays: 30 });
    expect(laneSelector("SILENT", 7, "primary")).toEqual({
      lanes: ["SILENT"],
      olderThanDays: 7,
      account: "primary",
    });
    expect(senderSelector("News@Shop.example", "acc-2")).toEqual({
      from: "news@shop.example",
      account: "acc-2",
    });
  });
});

describe("readerMailRequest (flag-off identity)", () => {
  it("is today's archive and delete with the flag off", () => {
    expect(readerMailRequest(CLEANUP_OFF, "archive", "e1")).toEqual({
      path: "/api/email/e1/archive",
      init: { method: "POST" },
      service: false,
    });
    expect(readerMailRequest(CLEANUP_OFF, "trash", "e1")).toEqual({
      path: "/api/email/e1",
      init: { method: "DELETE" },
      service: false,
    });
  });

  it("goes to the action service with the flag on", () => {
    expect(readerMailRequest(CLEANUP_ONLY, "trash", "e1")).toEqual({
      path: "/api/email/actions",
      init: { method: "POST", body: JSON.stringify({ action: "trash", ids: ["e1"] }) },
      service: true,
    });
  });
});

describe("needsConfirm (decision 7)", () => {
  it("never for one mail, nor for up to 20", () => {
    expect(needsConfirm("trash", 1)).toBe(false);
    expect(needsConfirm("trash", 20)).toBe(false);
    expect(needsConfirm("spam", 20)).toBe(false);
  });

  it("for more than 20 deleted or reported mails; archive keeps today's no-confirm", () => {
    expect(needsConfirm("trash", 21)).toBe(true);
    expect(needsConfirm("spam", 21)).toBe(true);
    expect(needsConfirm("archive", 500)).toBe(false);
    expect(needsConfirm("not_spam", 500)).toBe(false);
  });
});

describe("canCleanLane", () => {
  it("is INFO and SILENT only, and only with the flag on", () => {
    expect(canCleanLane("INFO", CLEANUP_ONLY)).toBe(true);
    expect(canCleanLane("SILENT", CLEANUP_ONLY)).toBe(true);
    expect(canCleanLane("PUSH", CLEANUP_ONLY)).toBe(false);
    expect(canCleanLane("ALL", CLEANUP_ONLY)).toBe(false);
    expect(canCleanLane("INFO", CLEANUP_OFF)).toBe(false);
  });
});

describe("sharedSender", () => {
  it("names the one sender every picked row shares, case-insensitive", () => {
    expect(sharedSender([{ senderEmail: "A@x.example" }, { senderEmail: "a@x.example" }])).toBe(
      "a@x.example",
    );
  });

  it("is null for mixed or unknown senders, or no rows", () => {
    expect(sharedSender([{ senderEmail: "a@x.example" }, { senderEmail: "b@x.example" }])).toBe(
      null,
    );
    expect(sharedSender([{ senderEmail: null }])).toBe(null);
    expect(sharedSender([])).toBe(null);
  });
});

describe("mergeResults (several calls, one undo)", () => {
  it("adds up the calls and keeps every batch for the undo", () => {
    const merged = mergeResults([
      { batchId: "b1", status: "DONE", requested: 100, succeeded: 100, failed: [] },
      {
        batchId: "b2",
        status: "PARTIAL",
        requested: 3,
        succeeded: 1,
        failed: [
          { id: "e2", code: "PROVIDER_UNAVAILABLE" },
          { id: "e3", code: "NOT_FOUND" },
        ],
      },
      {
        batchId: null,
        status: "FAILED",
        requested: 1,
        succeeded: 0,
        failed: [{ id: "e9", code: "NOT_FOUND" }],
      },
    ]);
    expect(merged).toEqual({
      batchIds: ["b1", "b2"],
      requested: 104,
      succeeded: 101,
      failed: [
        { id: "e2", code: "PROVIDER_UNAVAILABLE" },
        { id: "e3", code: "NOT_FOUND" },
        { id: "e9", code: "NOT_FOUND" },
      ],
      running: null,
    });
  });

  it("reports a background batch as running", () => {
    const merged = mergeResults([
      { batchId: "b7", status: "RUNNING", requested: 400, succeeded: 0, failed: [] },
    ]);
    expect(merged.running).toBe("b7");
  });
});

describe("failureKey", () => {
  it("says why when every failure has the same cause", () => {
    expect(failureKey([{ id: "e1", code: "NOT_CONNECTED" }])).toBe("mailClean.failed.reconnect");
    expect(failureKey([{ id: "e1", code: "UNSUPPORTED" }])).toBe("mailClean.failed.unsupported");
    expect(failureKey([{ id: "e1", code: "CHANGED" }])).toBe("mailClean.failed.changed");
    expect(failureKey([{ id: "e1", code: "PROVIDER_RATE_LIMITED" }])).toBe("mailClean.failed.busy");
  });

  it("falls back to the general message for mixed or unknown causes", () => {
    expect(
      failureKey([
        { id: "e1", code: "NOT_CONNECTED" },
        { id: "e2", code: "UNSUPPORTED" },
      ]),
    ).toBe("mailClean.failed.some");
    expect(failureKey([{ id: "e1", code: "SOMETHING_NEW" }])).toBe("mailClean.failed.some");
  });
});

describe("errorCodeOf / errorKey", () => {
  it("reads the route's fixed code out of an apiFetch error", () => {
    const err = new Error(
      'API 409: {"success":false,"error":"This plan expired. Make a new one.","code":"PLAN_EXPIRED"}',
    );
    expect(errorCodeOf(err)).toBe("PLAN_EXPIRED");
    expect(errorKey(errorCodeOf(err))).toBe("mailClean.error.planExpired");
  });

  it("ignores anything that is not a fixed code and falls back", () => {
    expect(errorCodeOf(new Error('API 500: {"code":"<b>x</b>"}'))).toBe(null);
    expect(errorCodeOf(new Error("network down"))).toBe(null);
    expect(errorCodeOf("nope")).toBe(null);
    expect(errorKey(null)).toBe("mailClean.error.generic");
    expect(errorKey("UNHEARD_OF")).toBe("mailClean.error.generic");
  });

  it("names every refusal the plan and undo routes send", () => {
    for (const code of [
      "NOT_NARROWED",
      "PUBLIC_DOMAIN",
      "INVALID_SELECTOR",
      "UNKNOWN_ACCOUNT",
      "TOO_MANY",
      "PLAN_USED",
      "PLAN_CANCELLED",
      "PLAN_EXPIRED",
      "PLAN_MISMATCH",
      "BATCH_RUNNING",
      "ALREADY_UNDONE",
      "UNDO_EXPIRED",
      "UNDO_RUNNING",
      "NOT_FOUND",
    ]) {
      expect(errorKey(code), code).not.toBe("mailClean.error.generic");
    }
  });
});

describe("Recently cleaned", () => {
  const NOW = Date.parse("2026-12-05T12:00:00.000Z");
  const batch = (over: Partial<CleanupBatch> = {}): CleanupBatch => ({
    id: "b1",
    action: "trash",
    source: "UI",
    status: "DONE",
    requested: 12,
    succeeded: 12,
    failed: 0,
    undoFailed: 0,
    undoExpiresAt: "2026-12-30T12:00:00.000Z",
    undoneAt: null,
    createdAt: "2026-11-30T12:00:00.000Z",
    ...over,
  });

  it("offers Restore while the undo window is open", () => {
    expect(restoreChoice(batch(), NOW)).toBe("restore");
    expect(restoreChoice(batch({ status: "PARTIAL", failed: 2, succeeded: 10 }), NOW)).toBe(
      "restore",
    );
  });

  it("offers Retry restore after a restore left mails behind", () => {
    expect(restoreChoice(batch({ status: "PARTIAL", undoFailed: 3 }), NOW)).toBe("retry");
  });

  it("offers nothing once undone, expired, running, or when nothing moved", () => {
    expect(
      restoreChoice(batch({ undoneAt: "2026-12-01T00:00:00.000Z", status: "UNDONE" }), NOW),
    ).toBe(null);
    expect(restoreChoice(batch({ undoExpiresAt: "2026-12-05T11:59:59.000Z" }), NOW)).toBe(null);
    expect(restoreChoice(batch({ status: "RUNNING" }), NOW)).toBe(null);
    expect(restoreChoice(batch({ status: "UNDOING" }), NOW)).toBe(null);
    expect(restoreChoice(batch({ status: "FAILED", succeeded: 0, failed: 12 }), NOW)).toBe(null);
    expect(restoreChoice(batch({ status: "ABANDONED" }), NOW)).toBe(null);
  });

  it("tells running and restoring batches from settled ones, with progress", () => {
    expect(batchPhase("RUNNING")).toBe("running");
    expect(batchPhase("UNDOING")).toBe("undoing");
    expect(batchPhase("DONE")).toBe("settled");
    expect(
      batchProgress(batch({ status: "RUNNING", requested: 400, succeeded: 150, failed: 10 })),
    ).toEqual({
      done: 160,
      total: 400,
    });
  });
});

describe("reader → list hand-off", () => {
  it("round-trips a batch through the URL", () => {
    const params = new URLSearchParams();
    writeBatchHandoff(params, { batchId: "b1", action: "spam", emailId: "e1", subject: "Hi" });
    expect(readBatchHandoff(params)).toEqual({
      batchId: "b1",
      action: "spam",
      emailId: "e1",
      subject: "Hi",
    });
  });

  it("rejects a partial or unknown hand-off", () => {
    expect(readBatchHandoff(new URLSearchParams("undoBatch=b1&undoBatchAction=spam"))).toBe(null);
    expect(
      readBatchHandoff(new URLSearchParams("undoBatch=b1&undoBatchAction=nuke&undoEmail=e1")),
    ).toBe(null);
    expect(readBatchHandoff(null)).toBe(null);
  });

  it("only takes well-formed ids, and cleans and caps a crafted subject", () => {
    const crafted = new URLSearchParams({
      undoBatch: "b1",
      undoBatchAction: "archive",
      undoEmail: "e1",
      undoBatchSubject: `\u202eevil\u0007 ${"x".repeat(500)}`,
    });
    const handoff = readBatchHandoff(crafted);
    expect(handoff?.subject?.startsWith("evil x")).toBe(true);
    expect(handoff?.subject).toHaveLength(HANDOFF_SUBJECT_MAX);
    expect([...(handoff?.subject ?? "")].some(isUnsafeChar)).toBe(false);
    for (const bad of ["../x", "a b", "a/b", "x".repeat(129)]) {
      expect(
        readBatchHandoff(
          new URLSearchParams({ undoBatch: bad, undoBatchAction: "archive", undoEmail: "e1" }),
        ),
        bad,
      ).toBe(null);
      expect(
        readBatchHandoff(
          new URLSearchParams({ undoBatch: "b1", undoBatchAction: "archive", undoEmail: bad }),
        ),
        bad,
      ).toBe(null);
    }
    expect(
      readBatchHandoff(
        new URLSearchParams({
          undoBatch: "b1",
          undoBatchAction: "trash",
          undoEmail: "e1",
          undoBatchSubject: "\u202e\u0000",
        }),
      )?.subject,
    ).toBe(null);
  });

  it("never writes the legacy undo parameters", () => {
    const params = new URLSearchParams();
    writeBatchHandoff(params, { batchId: "b1", action: "trash", emailId: "e1", subject: null });
    expect(params.has("undoAction")).toBe(false);
    expect(params.has("undoGmailId")).toBe(false);
    expect(params.has("undoSubject")).toBe(false);
  });
});

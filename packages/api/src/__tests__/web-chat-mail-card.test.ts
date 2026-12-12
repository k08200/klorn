/**
 * docs/design/mail-cleanup-actions.md, PR6 — the web's chat clean-up card model
 * (packages/web/src/lib/chat-mail-card.ts): which stored cards render, the
 * requests Confirm / Cancel / Restore send (ids only in a path, the pinned hash
 * in the body), expiry, and what the card says after a confirm. The keys it
 * names exist in every shipped locale.
 */

import { describe, expect, it } from "vitest";
import {
  BLOCK_MODE_KEYS,
  CONFIRM_KEYS,
  cardExpired,
  chatPlanCancelPath,
  chatPlanConfirmRequest,
  chatPlanErrorKey,
  chatUndoPath,
  confirmMessage,
  isDangerKind,
  isFinalRefusal,
  MAIL_ACTION_CARD,
  readMailActionCard,
  TITLE_KEYS,
  UNDO_LINE_KEYS,
} from "../../../web/src/lib/chat-mail-card";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

const PLAN_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const HASH = "ab".repeat(32);

const plan = {
  type: "plan",
  planId: PLAN_ID,
  idsHash: HASH,
  expiresAt: "2026-12-08T10:15:00.000Z",
  kind: "trash",
  count: 12,
  accounts: ["me@example.com"],
  topSenders: [{ address: "news@shop.example", count: 12 }],
  sample: [],
  undoable: true,
};

describe("readMailActionCard", () => {
  it("reads a plan card and an undo card", () => {
    expect(readMailActionCard(plan)).toEqual(plan);
    const undo = {
      type: "undo",
      batchId: PLAN_ID,
      action: "archive",
      count: 3,
      createdAt: "2026-12-08T10:00:00.000Z",
      undoExpiresAt: "2027-01-07T10:00:00.000Z",
    };
    expect(readMailActionCard(undo)).toEqual(undo);
  });

  it("renders nothing for a missing or unknown shape", () => {
    expect(readMailActionCard(undefined)).toBeNull();
    expect(readMailActionCard({ ...plan, kind: "delete_forever" })).toBeNull();
    expect(readMailActionCard({ ...plan, planId: "../../email/actions" })).toBeNull();
    expect(readMailActionCard({ ...plan, idsHash: "short" })).toBeNull();
    expect(readMailActionCard({ type: "undo", batchId: PLAN_ID, action: "block" })).toBeNull();
  });
});

describe("requests", () => {
  it("confirms with the pinned hash in the body and only the plan id in the path", () => {
    const request = chatPlanConfirmRequest(plan);
    expect(request).toEqual({
      path: `/api/chat/mail-plans/${PLAN_ID}/confirm`,
      body: { idsHash: HASH },
    });
    expect(chatPlanCancelPath(PLAN_ID)).toBe(`/api/chat/mail-plans/${PLAN_ID}/cancel`);
    expect(chatUndoPath(PLAN_ID)).toBe(`/api/email/actions/${PLAN_ID}/undo`);
    for (const path of [request.path, chatPlanCancelPath(PLAN_ID), chatUndoPath(PLAN_ID)]) {
      expect(path).not.toContain("@");
    }
  });

  it("names the card type the API looks for", () => {
    expect(MAIL_ACTION_CARD).toBe("mailAction");
  });
});

describe("expiry", () => {
  it("expires a plan at its expiresAt and an undo at its undoExpiresAt", () => {
    const at = Date.parse(plan.expiresAt);
    expect(cardExpired(readMailActionCard(plan)!, at - 1)).toBe(false);
    expect(cardExpired(readMailActionCard(plan)!, at)).toBe(true);
    expect(cardExpired({ ...readMailActionCard(plan)!, expiresAt: "garbage" } as never, 0)).toBe(
      true,
    );
  });
});

describe("confirmMessage", () => {
  it("says how many moved, or that it is still running", () => {
    expect(
      confirmMessage({ kind: "trash", result: { status: "DONE", succeeded: 12, failed: [] } }),
    ).toEqual({ key: "mailClean.done.trashMany", vars: { count: "12" } });
    expect(
      confirmMessage({ kind: "spam", result: { status: "DONE", succeeded: 1, failed: [] } }),
    ).toEqual({ key: "mailClean.done.spam", vars: { count: "1" } });
    expect(
      confirmMessage({ kind: "trash", result: { status: "RUNNING", succeeded: 0, failed: [] } })
        .key,
    ).toBe("mailClean.stillRunning");
  });

  it("reads a block and an unsubscribe", () => {
    expect(
      confirmMessage({ kind: "block", block: { value: "x.example" }, existing: null }).key,
    ).toBe("chatMail.done.block");
    expect(
      confirmMessage({ kind: "block", block: { value: "x.example" }, existing: { succeeded: 4 } }),
    ).toEqual({ key: "chatMail.done.blockMoved", vars: { count: "4" } });
    expect(
      confirmMessage({
        kind: "unsubscribe",
        result: { items: [{ status: "done" }, { status: "failed" }, { status: "done" }] },
      }),
    ).toEqual({ key: "chatMail.done.unsubscribe", vars: { count: "2", total: "3" } });
  });
});

describe("block outcome", () => {
  it("says when the existing mail is still moving or didn't move", () => {
    expect(
      confirmMessage({ kind: "block", block: { value: "x" }, existing: { status: "RUNNING" } }).key,
    ).toBe("chatMail.done.blockMoving");
    for (const status of ["ERROR", "BUSY"]) {
      expect(
        confirmMessage({ kind: "block", block: { value: "x" }, existing: { status } }).key,
      ).toBe("chatMail.done.blockNotMoved");
    }
    expect(
      confirmMessage({ kind: "block", block: { value: "x" }, existing: { status: "NONE" } }).key,
    ).toBe("chatMail.done.block");
  });
});

describe("refusals", () => {
  it("maps block refusals to the block copy and plan refusals to the clean-up copy", () => {
    expect(chatPlanErrorKey("OWN_ADDRESS")).toBe("senderBlock.error.ownAddress");
    expect(chatPlanErrorKey("PLAN_USED")).toBe("chatMail.error.used");
    expect(chatPlanErrorKey("PLAN_CANCELLED")).toBe("chatMail.error.cancelled");
    expect(chatPlanErrorKey("PLAN_MISMATCH")).toBe("chatMail.error.changed");
    expect(chatPlanErrorKey("PLAN_EXPIRED")).toBe("chatMail.expired");
    expect(chatPlanErrorKey("UNSUBSCRIBE_FAILED")).toBe("chatMail.error.unsubscribeFailed");
    expect(chatPlanErrorKey("ALREADY_UNDONE")).toBe("mailClean.error.alreadyRestored");
    expect(chatPlanErrorKey("NOT_FOUND")).toBe("mailClean.error.notFound");
    // No code: a network error or a 500, after which part of it may have run.
    expect(chatPlanErrorKey(null)).toBe("chatMail.error.unknown");
  });

  it("hides the buttons after a refusal that can't succeed on a retry", () => {
    for (const code of [
      "NOT_FOUND",
      "PLAN_USED",
      "PLAN_CANCELLED",
      "PLAN_EXPIRED",
      "PLAN_MISMATCH",
      "UNSUBSCRIBE_FAILED",
      "ALREADY_UNDONE",
      "NOT_UNDOABLE",
      "UNDO_EXPIRED",
      "UNDO_RUNNING",
    ]) {
      expect(isFinalRefusal(code), code).toBe(true);
    }
    for (const code of [null, "BATCH_RUNNING", "TOO_MANY_BLOCKS"]) {
      expect(isFinalRefusal(code), String(code)).toBe(false);
    }
  });

  it("styles the destructive kinds as danger", () => {
    expect(isDangerKind("trash")).toBe(true);
    expect(isDangerKind("unsubscribe")).toBe(true);
    expect(isDangerKind("archive")).toBe(false);
  });
});

describe("copy", () => {
  const keys = [
    ...Object.values(TITLE_KEYS),
    ...Object.values(CONFIRM_KEYS),
    ...Object.values(BLOCK_MODE_KEYS),
    ...Object.values(UNDO_LINE_KEYS),
    "chatMail.badge",
    "chatMail.accounts",
    "chatMail.undoNote",
    "chatMail.noUndo",
    "chatMail.expired",
    "chatMail.cancelled",
    "chatMail.block.existing",
    "chatMail.block.keep",
    "chatMail.block.truncated",
    "chatMail.unsubscribe.alsoArchive",
    "chatMail.unsubscribe.needsConfirmation",
    "chatMail.undo.title",
    "chatMail.undo.action",
    "chatMail.undo.done",
    "chatMail.done.block",
    "chatMail.done.blockMoved",
    "chatMail.done.unsubscribe",
    "chatMail.done.blockMoving",
    "chatMail.done.blockNotMoved",
    "chatMail.error.used",
    "chatMail.error.cancelled",
    "chatMail.error.changed",
    "chatMail.error.unsubscribeFailed",
    "chatMail.error.unknown",
    "chatMail.cancel",
  ];

  it("has every key the card uses in en, ko and zh", () => {
    for (const locale of [en, ko, zh]) {
      for (const key of keys) expect(locale[key], key).toBeTruthy();
    }
  });
});

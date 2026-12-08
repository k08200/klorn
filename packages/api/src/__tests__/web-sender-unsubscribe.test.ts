/**
 * The web client of /api/email/senders (packages/web/src/lib/sender-unsubscribe.ts,
 * PR5): the envelope unwrap, the error codes the confirm sheet shows, the bulk
 * eligibility (one-click only, decision 11) and the 20-sender selection cap, and
 * the toast an unsubscribe ends with.
 */

import type { BulkUnsubscribeResult, SenderUnsubscribeResult } from "@klorn/contract";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../web/src/lib/api", () => ({ apiFetch: vi.fn() }));

const {
  bulkEligible,
  bulkSummary,
  MAX_BULK_SENDERS,
  senderUnsubscribeErrorKey,
  subscriptionKey,
  toggleSelection,
  unsubscribeOutcomeMessage,
  unwrapEnvelope,
} = await import("../../../web/src/lib/sender-unsubscribe");

describe("unwrapEnvelope", () => {
  it("returns the data of a success envelope", () => {
    expect(unwrapEnvelope({ success: true, data: { a: 1 } })).toEqual({ a: 1 });
  });

  it("throws on anything else, naming the code", () => {
    expect(() => unwrapEnvelope({ success: false, code: "NOT_FOUND" })).toThrow("NOT_FOUND");
    expect(() => unwrapEnvelope(null)).toThrow("UNKNOWN");
  });
});

describe("senderUnsubscribeErrorKey", () => {
  const apiError = (status: number, body: unknown) =>
    new Error(`API ${status}: ${JSON.stringify(body)}`);

  it.each([
    ["RECEIPT_UNAVAILABLE", "senderUnsubscribe.error.receipt"],
    ["NO_UNSUBSCRIBE_INFO", "senderUnsubscribe.error.noInfo"],
    ["NOT_FOUND", "senderUnsubscribe.error.notFound"],
    ["UNSUBSCRIBE_FAILED", "senderUnsubscribe.error.failed"],
  ])("%s → %s", (code, key) => {
    expect(senderUnsubscribeErrorKey(apiError(400, { success: false, code }))).toBe(key);
  });

  it("falls back for a body that is not JSON, or not an Error", () => {
    expect(senderUnsubscribeErrorKey(new Error("API 502: <html>"))).toBe(
      "senderUnsubscribe.error.failed",
    );
    expect(senderUnsubscribeErrorKey("x")).toBe("senderUnsubscribe.error.failed");
  });
});

describe("bulk selection", () => {
  it("only one-click senders are eligible; a mailto or a link is confirmed on its own", () => {
    expect(bulkEligible({ method: "one-click" })).toBe(true);
    expect(bulkEligible({ method: "mailto" })).toBe(false);
    expect(bulkEligible({ method: "link" })).toBe(false);
  });

  it("keys a sender per account, never merged", () => {
    expect(subscriptionKey({ sender: "a@x.example", linkedInboxAccountId: null })).toBe(
      "primary:a@x.example",
    );
    expect(subscriptionKey({ sender: "a@x.example", linkedInboxAccountId: "acct" })).toBe(
      "acct:a@x.example",
    );
  });

  it("toggles without mutating, and stops at 20 (decision 11)", () => {
    const empty: ReadonlySet<string> = new Set();
    const one = toggleSelection(empty, "k1");
    expect([...one]).toEqual(["k1"]);
    expect(empty.size).toBe(0);
    expect(toggleSelection(one, "k1").size).toBe(0);

    let full: ReadonlySet<string> = new Set();
    for (let i = 0; i < MAX_BULK_SENDERS; i += 1) full = toggleSelection(full, `k${i}`);
    expect(MAX_BULK_SENDERS).toBe(20);
    expect(toggleSelection(full, "one-more")).toBe(full);
    expect(toggleSelection(full, "k0").size).toBe(19);
  });
});

describe("unsubscribeOutcomeMessage", () => {
  const result = (
    unsubscribe: SenderUnsubscribeResult["unsubscribe"],
    archive: SenderUnsubscribeResult["archive"],
  ): SenderUnsubscribeResult => ({ unsubscribe, archive, ledgerBatchId: null });
  const archived = (requested: number) => ({
    batchId: "b",
    status: "DONE" as const,
    requested,
    succeeded: requested,
    failed: 0,
  });

  it("names the archive when one ran", () => {
    expect(
      unsubscribeOutcomeMessage(result({ method: "one-click", done: true }, archived(4))),
    ).toEqual({ key: "senderUnsubscribe.toast.doneArchived", vars: { count: "4" } });
  });

  it("says nothing was archived while another clean-up runs", () => {
    expect(
      unsubscribeOutcomeMessage(
        result(
          { method: "mailto", done: true },
          {
            batchId: null,
            status: "SKIPPED",
            requested: 0,
            succeeded: 0,
            failed: 0,
            code: "BATCH_RUNNING",
          },
        ),
      ).key,
    ).toBe("senderUnsubscribe.toast.doneArchiveBusy");
  });

  it("never claims an unsubscribe for a handed-back link", () => {
    expect(
      unsubscribeOutcomeMessage(
        result({ method: "link", done: false, url: "https://x.example/u" }, null),
      ).key,
    ).toBe("senderUnsubscribe.toast.link");
  });
});

describe("bulkSummary", () => {
  it("counts done, needs-confirmation and the rest", () => {
    const items: BulkUnsubscribeResult["items"] = [
      { sender: "a@x", linkedInboxAccountId: null, status: "done" },
      { sender: "b@x", linkedInboxAccountId: null, status: "skipped", code: "NEEDS_CONFIRMATION" },
      { sender: "c@x", linkedInboxAccountId: null, status: "failed", code: "http-500" },
      { sender: "d@x", linkedInboxAccountId: null, status: "skipped", code: "host-cap" },
    ];
    expect(bulkSummary({ items, ledgerBatchId: null, archive: null })).toEqual({
      done: 1,
      needsConfirmation: 1,
      notDone: 2,
    });
  });
});

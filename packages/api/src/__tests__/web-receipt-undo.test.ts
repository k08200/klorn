/**
 * The web words a receipt Undo answer (packages/web/src/app/inbox/receipt/undo-answer.ts)
 * and only offers the button where the server says the action can be taken back.
 * The old copy promised a reversal "in Approvals" that never ran; the new copy
 * must not promise more than the server does (no "unsent").
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { undoErrorCode, undoToast } from "../../../web/src/app/inbox/receipt/undo-answer";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";

const webApp = join(dirname(fileURLToPath(import.meta.url)), "../../../web/src/app");

describe("undoErrorCode", () => {
  it("reads the refusal code out of apiFetch's thrown text", () => {
    const err = new Error('API 409: {"ok":false,"code":"NOT_UNDOABLE","message":"x"}');
    expect(undoErrorCode(err)).toBe("NOT_UNDOABLE");
    expect(undoErrorCode(new Error('API 404: {"ok":false,"code":"NOT_FOUND"}'))).toBe("NOT_FOUND");
    expect(undoErrorCode(new Error('API 502: {"code":"UNDO_FAILED"}'))).toBe("UNDO_FAILED");
    expect(undoErrorCode(new Error('API 409: {"code":"UNDO_RUNNING"}'))).toBe("UNDO_RUNNING");
  });

  it("answers null for a failure without a known code", () => {
    expect(undoErrorCode(new Error("Failed to fetch"))).toBeNull();
    expect(undoErrorCode(new Error('API 500: {"code":"SOMETHING_ELSE"}'))).toBeNull();
    expect(undoErrorCode("not an error")).toBeNull();
  });
});

describe("undoToast", () => {
  it("confirms a reversal, including a repeat click", () => {
    expect(undoToast("UNDONE")).toEqual({ key: "receipt.undo.done", tone: "success" });
    expect(undoToast("ALREADY_UNDONE")).toEqual({ key: "receipt.undo.done", tone: "success" });
  });

  it("says plainly when it cannot be undone", () => {
    expect(undoToast("NOT_UNDOABLE")).toEqual({ key: "receipt.undo.gone", tone: "error" });
    expect(undoToast("NOT_FOUND")).toEqual({ key: "receipt.undo.gone", tone: "error" });
    expect(undoToast("UNDO_RUNNING")).toEqual({ key: "receipt.undo.running", tone: "error" });
    expect(undoToast("UNDO_FAILED")).toEqual({ key: "receipt.undo.error", tone: "error" });
    expect(undoToast(null)).toEqual({ key: "receipt.undo.error", tone: "error" });
  });

  it("has every key it names in en, ko and zh", () => {
    const keys = [
      "receipt.undo.request",
      "receipt.undo.creating",
      "receipt.undo.done",
      "receipt.undo.undone",
      "receipt.undo.unavailable",
      "receipt.undo.gone",
      "receipt.undo.running",
      "receipt.undo.error",
      "assistantHub.activity.undo.hint",
    ];
    for (const locale of [en, ko, zh] as Array<Record<string, string>>) {
      for (const key of keys) expect(locale[key], key).toBeTruthy();
    }
  });
});

describe("the receipt's undo copy", () => {
  const locales = { en, ko, zh } as Record<string, Record<string, string>>;

  it("no longer sends the user to Approvals for a reversal", () => {
    for (const locale of Object.values(locales)) {
      expect(locale["assistantHub.activity.undo.requested"]).toBeUndefined();
      expect(locale["receipt.undo.error"]).not.toMatch(/proposal|제안|提议/i);
      expect(locale["assistantHub.activity.undo.hint"]).not.toMatch(/Approvals|승인|审批/);
    }
  });

  it("never claims a sent mail was unsent", () => {
    for (const locale of Object.values(locales)) {
      for (const [key, value] of Object.entries(locale)) {
        if (!key.startsWith("receipt.undo.") && !key.startsWith("assistantHub.activity.undo.")) {
          continue;
        }
        expect(value, key).not.toMatch(/unsen[dt]|발송 취소|撤回邮件/i);
      }
    }
  });

  it("offers the button only for an item the server marks available, on both surfaces", () => {
    for (const file of ["inbox/receipt/page.tsx", "assistant/activity/activity-view.tsx"]) {
      const source = readFileSync(join(webApp, file), "utf8");
      expect(source, file).toMatch(/undo === "available"/);
      expect(source, file).toContain('t("receipt.undo.unavailable")');
      expect(source, file).toContain('t("receipt.undo.undone")');
    }
  });
});

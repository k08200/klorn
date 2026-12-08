/**
 * How the receipt words an Undo answer (routes/receipt.ts POST /undo/:id).
 * The server answers 200 for a reversal (UNDONE, ALREADY_UNDONE) and an error
 * status with a code otherwise; apiFetch throws `API <status>: <body>` for
 * those, so the code is read back from the thrown text. Pure, so the api
 * vitest suite can pin it.
 */

import type { ReceiptUndoCode } from "@klorn/contract";

const ERROR_CODE = /"code":"(NOT_FOUND|NOT_UNDOABLE|UNDO_RUNNING|UNDO_FAILED)"/;

/** The refusal code in a failed undo request, or null (network, 5xx without one). */
export function undoErrorCode(err: unknown): ReceiptUndoCode | null {
  const text = err instanceof Error ? err.message : "";
  const match = ERROR_CODE.exec(text);
  return match ? (match[1] as ReceiptUndoCode) : null;
}

export interface UndoToast {
  key: string;
  tone: "success" | "error";
}

/** The toast for an undo answer; null code = the request itself failed. */
export function undoToast(code: ReceiptUndoCode | null): UndoToast {
  switch (code) {
    case "UNDONE":
    case "ALREADY_UNDONE":
      return { key: "receipt.undo.done", tone: "success" };
    case "NOT_FOUND":
    case "NOT_UNDOABLE":
      return { key: "receipt.undo.gone", tone: "error" };
    case "UNDO_RUNNING":
      return { key: "receipt.undo.running", tone: "error" };
    default:
      return { key: "receipt.undo.error", tone: "error" };
  }
}

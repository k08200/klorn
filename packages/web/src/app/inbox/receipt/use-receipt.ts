"use client";

/**
 * Today's receipt and its one action, Undo. Shared by the legacy
 * /inbox/receipt page and the Assistant hub's Activity page (productization
 * plan P7): one cache entry, one mutation, one way of wording the answer.
 *
 * Undo takes the action back on the server right away (routes/receipt.ts,
 * agentcore/receipt-undo.ts); it is offered only where the receipt item says
 * `undo: "available"`. Whatever the answer, the receipt is read again so the
 * row shows what is now true (undone, or no longer undoable).
 */

// Wire shapes come from @klorn/contract — the same types the server builds
// (routes/receipt.ts), so a response-shape change fails to compile here
// instead of silently desyncing.
import type { DailyReceipt, ReceiptUndoResponse } from "@klorn/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useToast } from "../../../components/toast";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { queryKeys } from "../../../lib/query-keys";
import { captureClientError } from "../../../lib/sentry";
import { undoErrorCode, undoToast } from "./undo-answer";

export function useReceipt() {
  const { t } = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [undoLoading, setUndoLoading] = useState<Record<string, boolean>>({});

  const receiptQuery = useQuery({
    queryKey: queryKeys.inbox.receipt(),
    queryFn: async () => {
      try {
        return await apiFetch<DailyReceipt>("/api/inbox/receipt/today");
      } catch (err) {
        captureClientError(err, { scope: "receipt.load" });
        throw err;
      }
    },
  });

  const say = (code: ReceiptUndoResponse["code"] | null) => {
    const answer = undoToast(code);
    toast(t(answer.key), answer.tone);
  };

  const undoMutation = useMutation({
    mutationFn: (pendingActionId: string) =>
      apiFetch<ReceiptUndoResponse>(
        `/api/inbox/receipt/undo/${encodeURIComponent(pendingActionId)}`,
        { method: "POST" },
      ),
    onMutate: (pendingActionId) => {
      setUndoLoading((prev) => ({ ...prev, [pendingActionId]: true }));
    },
    onSuccess: (result) => say(result.code),
    onError: (err, pendingActionId) => {
      const code = undoErrorCode(err);
      // A refusal is an answer, not a fault: only an unexplained failure is reported.
      if (code === null || code === "UNDO_FAILED") {
        captureClientError(err, { scope: "receipt.undo", pendingActionId });
      }
      say(code);
    },
    onSettled: (_data, _err, pendingActionId) => {
      setUndoLoading((prev) => ({ ...prev, [pendingActionId]: false }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.inbox.receipt() });
    },
  });

  const isUndoing = (pendingActionId: string) =>
    Object.hasOwn(undoLoading, pendingActionId) && undoLoading[pendingActionId] === true;

  return {
    receiptQuery,
    isUndoing,
    requestUndo: (pendingActionId: string) => {
      if (isUndoing(pendingActionId)) return;
      undoMutation.mutate(pendingActionId);
    },
  };
}

"use client";

import type {
  ChecklistCreateRequest,
  ChecklistItem,
  ChecklistItemResponse,
  ChecklistLater,
  ChecklistPatchRequest,
  ChecklistResponse,
  ChecklistSuggestion,
} from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { dueSoonKey } from "../../app/today/use-due-soon";
import { needsYouRootKey } from "../../app/today/use-needs-you";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { untilClockChanges, withItem } from "../../lib/checklist";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { useToast } from "../toast";

const BASE = "/api/checklist";

const itemUrl = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });

/**
 * The checklist and everything that changes it. A change is on screen at once and
 * taken back, with a word about it, when the server refuses.
 */
export function useChecklist() {
  const { user } = useAuth();
  const { t } = useT();
  const { toast } = useToast();
  const client = useQueryClient();
  const enabled = user?.checklist === true;
  const queryKey = queryKeys.checklist.list();
  const query = useQuery({
    queryKey,
    queryFn: () => apiFetch<ChecklistResponse>(BASE),
    enabled,
    // No polling: once when the clock changes what the list says. Everything else
    // comes with a change made here, new mail, or the return to this tab.
    refetchInterval: ({ state }) =>
      enabled && state.data ? untilClockChanges(state.data, new Date()) : false,
    refetchIntervalInBackground: false,
  });

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => void client.invalidateQueries({ queryKey: queryKeys.checklist.all });
    window.addEventListener("conversations-updated", refresh);
    return () => window.removeEventListener("conversations-updated", refresh);
  }, [client, enabled]);

  const set = useCallback(
    (change: (list: ChecklistResponse) => ChecklistResponse) =>
      client.setQueryData<ChecklistResponse>(queryKeys.checklist.list(), (list) =>
        list ? change(list) : list,
      ),
    [client],
  );

  /** Runs `write`; false when it failed, with the list as the server has it. */
  const attempt = async (scope: string, write: () => Promise<void>): Promise<boolean> => {
    await client.cancelQueries({ queryKey });
    try {
      await write();
      return true;
    } catch (err) {
      captureClientError(err, { scope: `checklist.${scope}` });
      toast(t("checklist.failed"), "error");
      return false;
    } finally {
      void client.invalidateQueries({ queryKey: queryKeys.checklist.all });
      // A promise is also in "Due soon" and in what waits for the user.
      void client.invalidateQueries({ queryKey: dueSoonKey() });
      void client.invalidateQueries({ queryKey: needsYouRootKey() });
    }
  };

  const add = (input: ChecklistCreateRequest) =>
    attempt("add", async () => {
      const { item } = await apiFetch<ChecklistItemResponse>(BASE, json("POST", input));
      set((list) => withItem(list, item.id, item));
    });

  const change = (item: ChecklistItem, patch: ChecklistPatchRequest) => {
    const { state = item.state } = patch;
    const done = state === "done";
    set((list) =>
      withItem(list, item.id, {
        ...item,
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.area === undefined ? {} : { area: patch.area }),
        state,
        doneToday: done && (item.state !== "done" || item.doneToday),
        askDone: item.askDone && !patch.notYet && !done,
      }),
    );
    return attempt("change", async () => {
      const next = await apiFetch<ChecklistItemResponse>(itemUrl(item.id), json("PATCH", patch));
      set((list) => withItem(list, item.id, next.item));
    });
  };

  const later = (item: ChecklistItem, when: ChecklistLater) =>
    attempt("later", async () => {
      const next = await apiFetch<ChecklistItemResponse>(
        `${itemUrl(item.id)}/later`,
        json("POST", { when }),
      );
      set((list) => withItem(list, item.id, next.item));
    });

  const remove = (item: ChecklistItem) => {
    set((list) => withItem(list, item.id, null));
    return attempt("delete", async () => {
      await apiFetch(itemUrl(item.id), { method: "DELETE" });
    });
  };

  /** Take what Klorn read as the user's own promise, or say it is not one. */
  const answer = (suggestion: ChecklistSuggestion, yes: boolean) => {
    set((list) => ({
      ...list,
      suggestions: list.suggestions.filter((one) => one.id !== suggestion.id),
    }));
    return attempt("suggestion", async () => {
      await apiFetch(
        `/api/commitments/${encodeURIComponent(suggestion.id)}`,
        json("PATCH", yes ? { confirmed: true } : { status: "DISMISSED" }),
      );
    });
  };

  return { ...query, enabled, add, change, later, remove, answer };
}

export type Checklist = ReturnType<typeof useChecklist>;

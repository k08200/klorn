import type { EmailListItem, MailState, MailStateCounts } from "@klorn/contract";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../../lib/query-keys";
import type { ListView } from "./model";

type ListData = InfiniteData<{ emails: EmailListItem[]; total: number }, number>;
type CountsData = { counts: MailStateCounts };

const LISTS = [...queryKeys.email.all, "v2", "list"];
const COUNTS = [...queryKeys.email.all, "states", "counts"];

/** A list of one state loses what left it; one of all mail, or a search, shows the new state. */
function patchList(data: ListData, view: ListView, ids: ReadonlySet<string>, state: MailState) {
  const oneState = view.state && view.state !== "all" && !view.search.trim();
  const pages = data.pages.map((page) => ({
    ...page,
    emails: oneState
      ? page.emails.filter((row) => !ids.has(row.id) || view.state === state)
      : page.emails.map((row) =>
          ids.has(row.id) && row.mailState
            ? {
                ...row,
                mailState: {
                  ...row.mailState,
                  state,
                  why: null,
                  quote: null,
                  dueAt: null,
                  ask: undefined,
                },
              }
            : row,
        ),
  }));
  return { ...data, pages };
}

/**
 * Shows a move at once in every list and number the page holds; returns how to take that
 * back. Reads in flight are stopped, so that an older answer cannot land on top.
 */
export function patchStates(
  client: QueryClient,
  ids: ReadonlySet<string>,
  state: MailState,
): () => void {
  void client.cancelQueries({ queryKey: LISTS }, { revert: false });
  const lists = client.getQueriesData<ListData>({ queryKey: LISTS });
  const counts = client.getQueriesData<CountsData>({ queryKey: COUNTS });
  const from = new Map<string, EmailListItem>();
  for (const [key, data] of lists) {
    if (!data) continue;
    for (const row of data.pages.flatMap((page) => page.emails)) {
      if (ids.has(row.id) && !from.has(row.id)) from.set(row.id, row);
    }
    client.setQueryData(key, patchList(data, key[LISTS.length] as ListView, ids, state));
  }
  for (const [key, data] of counts) {
    if (!data) continue;
    const next = { ...data.counts };
    for (const row of from.values()) {
      const was = row.mailState?.state;
      if (!was || was === state) continue;
      next[was] = Math.max(0, next[was] - 1);
      next[state] += 1;
    }
    client.setQueryData(key, { ...data, counts: next });
  }
  return () => {
    for (const [key, data] of [...lists, ...counts]) client.setQueryData(key, data);
  };
}

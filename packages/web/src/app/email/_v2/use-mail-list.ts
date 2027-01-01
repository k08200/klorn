"use client";

/**
 * Mail v2 data (productization plan P5, MAIL_V2): the list for one view, the
 * per-lane counts and the connected accounts. The lane and the account are
 * applied by the server (`tier` / `inbox` on GET /api/email); the counts come
 * from one grouped query, not one request per lane.
 */

import type {
  EmailLaneCountsResponse,
  EmailListItem,
  EmailListResponse,
  EmailThreadListResponse,
  EmailThreadRow,
  InboxesResponse,
  SentMatter,
} from "@klorn/contract";
import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { withConversations } from "../../../components/mail/mail-v3-model";
import { operatorSearchPath } from "../../../components/mail/search-model";
import { apiFetch } from "../../../lib/api";
import { currentCounts, LANE_COUNTS_RETRY } from "../../../lib/lane-counts-query";
import { queryKeys } from "../../../lib/query-keys";
import { captureClientError } from "../../../lib/sentry";
import { type AccountOption, accountOptions, type ListView, listRequestPath } from "./model";
import { useStates } from "./use-state-counts";

/** Matches the API's page size; a full page means there may be another. */
const PAGE_SIZE = 50;
/** Safety net behind the WebSocket: refetch while the tab is visible. */
const LIST_POLL_MS = 30_000;
/** A list read together with its numbers is not read again for them. */
const SAME_READ_MS = 5_000;
const COUNTS_STALE_MS = 30_000;
const INBOXES_STALE_MS = 5 * 60 * 1000;

interface ListPage {
  emails: EmailListItem[];
  threads: EmailThreadRow[];
  source: "gmail" | "demo";
  /** No mail source connected at all — the page is empty, not demo mail. */
  needsConnection: boolean;
  total: number;
  page: number;
  /** MAIL_V3 search: operators the server did not understand. */
  searchIgnored: string[];
  sent?: SentMatter[];
}

type ListData = InfiniteData<ListPage, number>;

const NO_PAGES: ListPage[] = [];
const NO_INBOXES: InboxesResponse["inboxes"] = [];
const NO_IGNORED: string[] = [];
const NO_SENT: SentMatter[] = [];

/** Under `queryKeys.email.all`, so every existing invalidation reaches v2 too. */
const v2Keys = {
  list: (view: ListView, conversations: boolean, operators: boolean) =>
    [
      ...queryKeys.email.all,
      "v2",
      "list",
      view,
      conversations ? "conversations" : "messages",
      ...(operators ? ["q"] : []),
    ] as const,
  laneCounts: (account: string) => [...queryKeys.email.all, "v2", "lane-counts", account] as const,
};

async function fetchPage(
  view: ListView,
  page: number,
  conversations: boolean,
  operators: boolean,
): Promise<ListPage> {
  // MAIL_V3 search (W7): a search is the operator query `q` over every lane
  // (search-model.ts operatorSearchPath). Otherwise, and always with the flag
  // off, the lane page — one row per thread in the v3 conversation view.
  const path =
    (operators ? operatorSearchPath(view, page) : null) ??
    withConversations(listRequestPath(view, page), view, conversations);
  try {
    if (view.filter === "threads") {
      const data = await apiFetch<EmailThreadListResponse>(path);
      return {
        emails: [],
        threads: data.threads,
        source: data.source,
        needsConnection: data.needsConnection === true,
        total: data.total,
        page,
        searchIgnored: NO_IGNORED,
      };
    }
    const data = await apiFetch<EmailListResponse>(path);
    return {
      emails: data.emails,
      threads: [],
      source: data.source,
      needsConnection: data.needsConnection === true,
      total: data.total,
      page,
      searchIgnored: data.searchIgnored ?? NO_IGNORED,
      sent: data.sent,
    };
  } catch (err) {
    captureClientError(err, { scope: "email.v2.load", lane: view.lane, page });
    throw err;
  }
}

/**
 * `conversations` (MAIL_V3 only, default false): group the lane page by thread
 * (mail-v3-model.ts withConversations). `operators` (MAIL_V3 only, default
 * false): a search goes out as the operator query `q` (W7). Both false send
 * exactly the v2 request. `held` (MAIL_V3 only): the lane is about to be picked
 * from the counts, so the list waits for it; failing counts end the wait.
 */
export function useMailList(
  view: ListView,
  conversations = false,
  operators = false,
  held = false,
) {
  const queryClient = useQueryClient();
  const { lane, account, filter, search, state } = view;
  // A stable object per view, so the query key and the callbacks below only
  // change when the view does.
  const key = useMemo(
    () => v2Keys.list({ lane, account, filter, search, state }, conversations, operators),
    [lane, account, filter, search, state, conversations, operators],
  );

  const inboxesQuery = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: INBOXES_STALE_MS,
  });
  const accounts: AccountOption[] = useMemo(
    () => accountOptions(inboxesQuery.data?.inboxes ?? []),
    [inboxesQuery.data],
  );

  const countsQuery = useQuery({
    queryKey: v2Keys.laneCounts(account),
    queryFn: () => {
      const query = account === "all" ? "" : `?inbox=${encodeURIComponent(account)}`;
      return apiFetch<EmailLaneCountsResponse>(`/api/email/lane-counts${query}`);
    },
    staleTime: COUNTS_STALE_MS,
    // The states have numbers of their own (use-state-counts.ts).
    enabled: state === undefined,
    ...LANE_COUNTS_RETRY,
  });

  const waiting = held && countsQuery.failureCount === 0 && !countsQuery.isError;
  const listQuery = useInfiniteQuery({
    queryKey: key,
    enabled: !waiting,
    // With the states the numbers are asked for, and the list only when they say so.
    refetchInterval: state === undefined ? LIST_POLL_MS : false,
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      fetchPage({ lane, account, filter, search, state }, pageParam, conversations, operators),
    getNextPageParam: (last) => (last.page * PAGE_SIZE < last.total ? last.page + 1 : undefined),
  });

  const states = useStates(account, state !== undefined, LIST_POLL_MS);
  const version = states.data?.version;
  const seen = useRef<string | undefined>(undefined);
  const { refetch, dataUpdatedAt, isFetching } = listQuery;
  const listBehind = !isFetching && dataUpdatedAt < states.dataUpdatedAt - SAME_READ_MS;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version is the one signal
  useEffect(() => {
    if (version === undefined || version === seen.current) return;
    const first = seen.current === undefined;
    seen.current = version;
    if (!first && listBehind) void refetch();
  }, [version]);

  // New mail is announced over the WebSocket (NotificationBell bridges it to
  // this window event): refetch the list and the counts, no manual sync.
  useEffect(() => {
    const refresh = () => void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
    window.addEventListener("conversations-updated", refresh);
    return () => window.removeEventListener("conversations-updated", refresh);
  }, [queryClient]);

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.email.all }),
    [queryClient],
  );

  /**
   * Optimistic write to the rows on screen. Cancels the in-flight poll first
   * so a stale response cannot land on top; returns the snapshot to restore.
   */
  const patchRows = useCallback(
    (update: (rows: EmailListItem[]) => EmailListItem[]): ListData | undefined => {
      void queryClient.cancelQueries({ queryKey: key }, { revert: false });
      const snapshot = queryClient.getQueryData<ListData>(key);
      queryClient.setQueryData<ListData>(key, (prev) =>
        prev
          ? { ...prev, pages: prev.pages.map((page) => ({ ...page, emails: update(page.emails) })) }
          : prev,
      );
      return snapshot;
    },
    [queryClient, key],
  );

  const restoreRows = useCallback(
    (snapshot: ListData | undefined) => queryClient.setQueryData(key, snapshot),
    [queryClient, key],
  );

  const pages = listQuery.data?.pages ?? NO_PAGES;
  return {
    emails: useMemo(() => pages.flatMap((page) => page.emails), [pages]),
    threads: useMemo(() => pages.flatMap((page) => page.threads), [pages]),
    total: pages[pages.length - 1]?.total ?? 0,
    searchIgnored: pages[0]?.searchIgnored ?? NO_IGNORED,
    /** Mail the user wrote first and nobody has answered (`state=waiting`). */
    sent: pages[0]?.sent ?? NO_SENT,
    isDemo: pages[0]?.source === "demo",
    needsConnection: pages[0]?.needsConnection === true,
    loading: waiting || listQuery.isLoading,
    /** The first load failed: there is nothing to show but the error. */
    failed: listQuery.isError && pages.length === 0,
    retry: () => void listQuery.refetch(),
    hasMore: listQuery.hasNextPage,
    loadingMore: listQuery.isFetchingNextPage,
    loadMore: () => void listQuery.fetchNextPage(),
    counts: currentCounts(countsQuery),
    accounts,
    /** The raw inboxes, labels included (MAIL_V3 account chips). */
    inboxes: inboxesQuery.data?.inboxes ?? NO_INBOXES,
    refresh,
    patchRows,
    restoreRows,
  };
}

export type MailList = ReturnType<typeof useMailList>;

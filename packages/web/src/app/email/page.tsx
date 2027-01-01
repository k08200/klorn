"use client";

// Wire shapes come from @klorn/contract — the same types the server builds
// (routes/email.ts and friends), so a response-shape change fails to compile
// here instead of silently desyncing. The old hand-mirrored ThreadRow had
// already drifted: it declared a `summary` the Gmail path never sent.
import type {
  EmailBulkActionResponse as BulkActionResponse,
  CandidateProfilePreview,
  EmailListItem as EmailRow,
  InboxesResponse,
  InboxOption,
  EmailListResponse as ListResponse,
  EmailThreadListResponse as ThreadListResponse,
  EmailThreadRow as ThreadRow,
  EmailUndoActionResponse as UndoActionResponse,
} from "@klorn/contract";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  type FormEvent,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import AuthGuard from "../../components/auth-guard";
import { ComposeModal } from "../../components/compose-modal";
import { LaneChip } from "../../components/lane-chip";
import MailSubscriptionsEntry from "../../components/mail-subscriptions-entry";
import { ListSkeleton } from "../../components/skeleton";
import { useToast } from "../../components/toast";
import { TrustDot, type TrustScoreData } from "../../components/trust-badge";
import ErrorAlert from "../../components/ui/error-alert";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { fourStatesOn } from "../../lib/mail-state";
import { modKeyLabel, useIsApplePlatform } from "../../lib/platform";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { serverErrorMessage } from "../../lib/server-error";
import { formatRelative } from "../../lib/text";
import { useKeyboardTriage } from "../../lib/use-hotkeys";
import { MailV2 } from "./_v2/mail-v2";
import { postReminder } from "./_v2/post-reminder";
import { StatesMail } from "./_v2/states-mail";
import { readUndoAccount, undoRequest } from "./mail-undo";
import { UNDO_NOTICE_SECONDS, useLaneMove } from "./use-lane-move";
import { TRIAGE_ROW_ATTR, useListTriage } from "./use-list-triage";

type Filter =
  | "all"
  | "reply-needed"
  | "urgent"
  | "unread"
  | "candidates"
  | "attachments"
  | "finance"
  | "legal"
  | "sales"
  | "support"
  | "threads"
  | "automated";

type BulkAction = "mark-read" | "mark-unread" | "archive" | "set-priority";

type UndoableEmailAction = "archive" | "delete";
type EmailReminderKey = "later-today" | "tomorrow" | "next-week";

interface UndoNotice {
  action: UndoableEmailAction;
  gmailId: string;
  /** The mail's own account (null = primary): its undo restores there. */
  linkedInboxAccountId: string | null;
  subject: string | null;
}

interface BulkUndoEmail {
  id: string;
  gmailId: string;
  linkedInboxAccountId: string | null;
  subject: string;
}

interface BulkUndoNotice {
  action: "archive";
  emails: BulkUndoEmail[];
}

interface EmailReminderOption {
  key: EmailReminderKey;
  labelKey: string;
}

const EMAIL_REMINDER_OPTIONS: EmailReminderOption[] = [
  { key: "later-today", labelKey: "mail.remind.today" },
  { key: "tomorrow", labelKey: "mailV2.list.remind.tomorrow" },
  { key: "next-week", labelKey: "mailV2.list.remind.nextWeek" },
];

function parseUndoNotice(searchParams: ReturnType<typeof useSearchParams>): UndoNotice | null {
  const action = searchParams?.get("undoAction");
  const gmailId = searchParams?.get("undoGmailId")?.trim();
  if ((action !== "archive" && action !== "delete") || !gmailId) return null;
  return {
    action,
    gmailId,
    linkedInboxAccountId: readUndoAccount(searchParams),
    subject: searchParams?.get("undoSubject") || null,
  };
}

// `labelKey` (when present) resolves through t() in FilterTabs; `label` is the
// untranslated fallback for the domain filters that never render in the pill row.
const FILTERS: { key: Filter; label: string; labelKey?: string; query: string }[] = [
  { key: "all", label: "All signals", labelKey: "mail.filterAll", query: "" },
  {
    key: "reply-needed",
    label: "Needs reply",
    labelKey: "mail.filterReplyNeeded",
    query: "filter=reply-needed",
  },
  { key: "urgent", label: "Urgent", labelKey: "mail.filterUrgent", query: "filter=urgent" },
  { key: "unread", label: "Unread", labelKey: "mail.filterUnread", query: "filter=unread" },
  {
    key: "attachments",
    label: "Attachments",
    labelKey: "mail.filterAttachments",
    query: "filter=attachments",
  },
  {
    key: "candidates",
    label: "Candidates",
    labelKey: "mail.filterCandidates",
    query: "filter=candidates",
  },
  { key: "finance", label: "Finance", query: "category=billing" },
  { key: "legal", label: "Legal", query: "search=contract" },
  { key: "sales", label: "Sales", query: "category=business" },
  { key: "support", label: "Support", query: "search=support" },
  { key: "threads", label: "Threads", labelKey: "mail.filterThreads", query: "" },
  {
    key: "automated",
    label: "Automated",
    labelKey: "mail.filterAutomated",
    query: "category=automated",
  },
];

// Domain triage tiles. Counts were intentionally removed: the old
// `count(emails)` only matched the rows already loaded into the infinite
// list, so "Current signals N" understated the true total and shrank/grew as
// the user scrolled. An accurate per-domain total needs a server endpoint;
// until then these are honest navigation tiles, not metrics.
const WORK_QUEUES: Array<{
  key: Filter;
  titleKey: string;
  descriptionKey: string;
}> = [
  {
    key: "finance",
    titleKey: "mail.queue.finance.title",
    descriptionKey: "mail.queue.finance.description",
  },
  {
    key: "legal",
    titleKey: "mail.queue.legal.title",
    descriptionKey: "mail.queue.legal.description",
  },
  {
    key: "sales",
    titleKey: "mail.queue.sales.title",
    descriptionKey: "mail.queue.sales.description",
  },
  {
    key: "support",
    titleKey: "mail.queue.support.title",
    descriptionKey: "mail.queue.support.description",
  },
];

// Domain filters surfaced as WORK_QUEUES cards below — kept out of the pill
// row so the two navigation models stop duplicating each other.
const DOMAIN_FILTER_KEYS: Filter[] = ["finance", "legal", "sales", "support"];

export default function EmailPage() {
  return (
    <AuthGuard>
      <MailSwitch />
    </AuthGuard>
  );
}

// MAIL_V2 (productization plan P5): the lane-first list, only when the API
// reports the flag. Anything else renders the list below, unchanged.
function MailSwitch() {
  const { user } = useAuth();
  if (fourStatesOn(user)) return <StatesMail />;
  return user?.mailV2 === true ? <MailV2 /> : <EmailView />;
}

function EmailView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useT();
  const isApple = useIsApplePlatform();
  const { toast } = useToast();
  const undoNotice = useMemo(() => parseUndoNotice(searchParams), [searchParams]);
  const queryClient = useQueryClient();
  // KEYBOARD_TRIAGE (productization plan P4): hotkeys, optimistic lane moves
  // and the 6s undo. Off, nothing below it changes how this page behaves.
  const keyboardTriage = useKeyboardTriage();
  const searchInputRef = useRef<HTMLInputElement>(null);
  // The page promises "mail that needs a reply" — default to the matching
  // filter so users don't land on a full-noise All view that contradicts the
  // headline. A user with no reply-needed mail still has every other tab
  // available one click away.
  const [filter, setFilter] = useState<Filter>("reply-needed");
  // Which mailbox the list is scoped to: "all" (default), "primary", or a linked
  // inbox id. Only surfaced once the user actually has more than one inbox.
  const [inbox, setInbox] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const [bulkUndoNotice, setBulkUndoNotice] = useState<BulkUndoNotice | null>(null);
  const [rowReminderBusy, setRowReminderBusy] = useState<string | null>(null);
  const [rowQuickBusy, setRowQuickBusy] = useState<string | null>(null);
  const [undoCountdown, setUndoCountdown] = useState(0);
  const [bulkUndoCountdown, setBulkUndoCountdown] = useState(0);

  // filter + search drive the cached query key. /api/email/threads and
  // /api/email return discriminated shapes so we route the query body on
  // filter === "threads". useInfiniteQuery accumulates pages so the user
  // can keep loading past the 20-row default cap.
  // Match the API pageSize bump. Heavy-email users were clicking through
  // /api/email pages of 20 ten times to see one morning's intake.
  const PAGE_SIZE = 50;
  // The user's mailboxes for the inbox selector + per-message badges. Cheap,
  // rarely changes, and read-only — never blocks the list.
  const inboxesQuery = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: 5 * 60 * 1000,
  });
  const inboxes = inboxesQuery.data?.inboxes ?? [];
  const linkedInboxes = inboxes.filter((i) => i.kind === "linked");
  // Map linkedInboxAccountId → address so a row can show which inbox it hit.
  const inboxLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of inboxes) {
      if (i.id && i.email) map.set(i.id, i.email);
    }
    return map;
  }, [inboxes]);
  const primaryLabel = inboxes.find((i) => i.kind === "primary")?.email ?? null;
  // Only show inbox badges/selector once there is more than one mailbox — a
  // single-inbox user gets no extra chrome.
  const showInboxBadges = linkedInboxes.length > 0;
  const resolveInboxLabel = (row: EmailRow): string | null => {
    if (!showInboxBadges) return null;
    if (row.linkedInboxAccountId)
      return inboxLabelById.get(row.linkedInboxAccountId) ?? t("mail.inbox.linked");
    return primaryLabel;
  };

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.email.list({ filter, search: appliedSearch, inbox }),
    // Safety net for real-time: new mail is announced over the WebSocket, but
    // a missed frame (socket blip, backgrounded tab) used to strand the list
    // until manual Sync. Poll while the tab is visible.
    refetchInterval: 30_000,
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const q = FILTERS.find((x) => x.key === filter)?.query || "";
      const params = new URLSearchParams(q);
      if (appliedSearch.trim()) params.set("search", appliedSearch.trim());
      if (inbox !== "all") params.set("inbox", inbox);
      const pageNum = typeof pageParam === "number" ? pageParam : 1;
      params.set("page", String(pageNum));
      try {
        if (filter === "threads") {
          const data = await apiFetch<ThreadListResponse>(
            `/api/email/threads?${params.toString()}`,
          );
          return {
            kind: "threads" as const,
            threads: data.threads,
            source: data.source,
            total: data.total,
            page: pageNum,
          };
        }
        const data = await apiFetch<ListResponse>(`/api/email?${params.toString()}`);
        return {
          kind: "list" as const,
          emails: data.emails,
          source: data.source,
          total: data.total,
          page: pageNum,
        };
      } catch (err) {
        captureClientError(err, { scope: "email.load", filter, page: pageNum });
        throw err;
      }
    },
    getNextPageParam: (lastPage) => {
      const seen = lastPage.page * PAGE_SIZE;
      return seen < lastPage.total ? lastPage.page + 1 : undefined;
    },
  });

  const pages = listQuery.data?.pages ?? [];
  const emails = pages.flatMap((p) => (p.kind === "list" ? p.emails : []));
  const threads = pages.flatMap((p) => (p.kind === "threads" ? p.threads : []));
  const source = pages[0]?.source ?? null;
  const totalAvailable = pages[pages.length - 1]?.total ?? 0;
  const loading = listQuery.isLoading;

  useEffect(() => {
    if (listQuery.error) {
      setError(t("mail.error.load"));
    }
  }, [listQuery.error]);

  // Bulk action mutations still call set* on local UI state; for the
  // server-derived list we invalidate the keyed query to refetch.
  const load = (_f: Filter, _keyword = "") => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
  };

  // Reset selection whenever the filter / applied search / inbox changes (the
  // keyed query already refetches automatically). The deps MUST list every
  // dimension that drives the visible row set — filter, appliedSearch, AND inbox
  // — otherwise a stale selection could survive the change and a bulk action
  // would archive/delete rows no longer visible in the list (data-loss adjacent).
  useEffect(() => {
    setSelectedIds(new Set());
  }, [filter, appliedSearch, inbox]);

  // Real-time auto-sync: when new mail lands, gmail-push emits
  // conversations-updated (NotificationBell bridges the WS message to this
  // window event), so refetch the list automatically — no manual "Sync".
  useEffect(() => {
    const handler = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
    };
    window.addEventListener("conversations-updated", handler);
    return () => window.removeEventListener("conversations-updated", handler);
  }, [queryClient]);

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAppliedSearch(search.trim());
  };

  const syncNow = async () => {
    setSyncing(true);
    setError(null);
    try {
      const result = await apiFetch<{ synced?: number; newCount?: number; error?: string }>(
        "/api/email/sync",
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
      // The route answers HTTP 200 with { error } on a dead token — without
      // this branch a broken Gmail connection showed the green "Sync
      // complete" toast, which is how a founder ran for days believing the
      // account was connected (2026-08-10 diagnosis).
      if (result?.error) {
        const notConnected = result.error.toLowerCase().includes("not connected");
        setError(
          notConnected ? t("mail.error.gmailNotConnected") : t("mail.error.gmailSyncFailed"),
        );
        toast(
          notConnected ? t("mail.toast.gmailNotConnected") : t("mail.toast.gmailSyncFailed"),
          "error",
        );
        return;
      }
      await load(filter, appliedSearch);
      const newCount = typeof result?.newCount === "number" ? result.newCount : 0;
      const synced = typeof result?.synced === "number" ? result.synced : 0;
      if (newCount > 0) {
        toast(
          t("mail.toast.syncedNew", { synced: String(synced), count: String(newCount) }),
          "success",
        );
      } else if (synced > 0) {
        toast(t("mail.toast.syncedNothingNew", { synced: String(synced) }), "success");
      } else {
        toast(t("mailV2.sync.nothingNew"), "success");
      }
    } catch (err) {
      captureClientError(err, { scope: "email.sync" });
      const message = err instanceof Error ? err.message : "";
      if (message.toLowerCase().includes("not connected")) {
        setError(t("mail.error.gmailNotConnected"));
        toast(t("mail.toast.gmailNotConnected"), "error");
      } else {
        setError(t("mail.error.gmailSyncFailed"));
        toast(t("mail.toast.gmailSyncFailed"), "error");
      }
    } finally {
      setSyncing(false);
    }
  };

  const reanalyzeAttachments = async () => {
    setReanalyzing(true);
    setError(null);
    try {
      await apiFetch("/api/email/attachments/analyze", {
        method: "POST",
        body: JSON.stringify({ retryFallback: true, limit: 50 }),
      });
      await load(filter, appliedSearch);
    } catch (err) {
      captureClientError(err, { scope: "email.attachments.analyzeAll" });
      setError(t("mailV2.reanalyze.failed"));
    } finally {
      setReanalyzing(false);
    }
  };

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const visibleIds = emails.map((email) => email.id);
  const selectedCount = selectedIds.size;
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((emailId) => selectedIds.has(emailId));

  const toggleAllVisible = () => {
    setSelectedIds((prev) => {
      if (allVisibleSelected) return new Set();
      const next = new Set(prev);
      for (const id of visibleIds) next.add(id);
      return next;
    });
  };

  const applyBulkAction = async (
    action: BulkAction,
    options: { priority?: EmailRow["priority"] } = {},
  ) => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    const selectedEmails = emails.filter((email) => selectedIds.has(email.id));
    setBulkBusy(true);
    setError(null);
    try {
      const data = await apiFetch<BulkActionResponse>("/api/email/bulk", {
        method: "POST",
        body: JSON.stringify({ ids, action, priority: options.priority }),
      });
      // Update each cached page optimistically for the current view, then
      // invalidate so a background refetch pulls truth. The key MUST match the
      // live list query exactly (filter + search + inbox) or setQueryData writes
      // to a bucket nothing renders and the optimistic update is silently lost.
      queryClient.setQueryData<typeof listQuery.data>(
        queryKeys.email.list({ filter, search: appliedSearch, inbox }),
        (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            pages: prev.pages.map((page) =>
              page.kind === "list"
                ? {
                    ...page,
                    emails: updateEmailsAfterBulk(page.emails, ids, action, options.priority),
                  }
                : page,
            ),
          };
        },
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
      setSelectedIds(new Set());
      if (action === "archive") {
        const failedIds = new Set(data.failed?.map((item) => item.id) ?? []);
        const undoEmails = selectedEmails
          .filter((email) => !failedIds.has(email.id))
          .map((email) => ({
            id: email.id,
            gmailId: email.gmailId,
            linkedInboxAccountId: email.linkedInboxAccountId ?? null,
            subject: email.subject || "No subject",
          }));
        setBulkUndoNotice(undoEmails.length > 0 ? { action: "archive", emails: undoEmails } : null);
      } else {
        setBulkUndoNotice(null);
      }
      if (data.failed && data.failed.length > 0) {
        setError(t("mailV1.bulk.partialFailed", { count: String(data.failed.length) }));
      }
    } catch (err) {
      captureClientError(err, { scope: "email.bulk", action });
      setError(t("mail.error.bulk"));
    } finally {
      setBulkBusy(false);
    }
  };

  // The exact key the live list query uses; an optimistic write to any other
  // key lands in a bucket nothing renders.
  const listKey = queryKeys.email.list({ filter, search: appliedSearch, inbox });

  // Optimistic lane chip: write the lane into the cached rows. Cancelling the
  // in-flight poll first keeps a stale response from overwriting it;
  // `revert: false` because the default revert restores the pre-fetch state
  // asynchronously and would land on top of the optimistic write.
  const applyLane = useCallback(
    (emailId: string, tier: EmailRow["tier"]) => {
      void queryClient.cancelQueries({ queryKey: listKey }, { revert: false });
      queryClient.setQueryData<typeof listQuery.data>(listKey, (prev) =>
        prev
          ? {
              ...prev,
              pages: prev.pages.map((page) =>
                page.kind === "list"
                  ? {
                      ...page,
                      emails: page.emails.map((e) => (e.id === emailId ? { ...e, tier } : e)),
                    }
                  : page,
              ),
            }
          : prev,
      );
    },
    // biome-ignore lint/correctness/useExhaustiveDependencies: listKey is rebuilt every render; its parts are the real dependencies
    [queryClient, filter, appliedSearch, inbox],
  );
  const refreshLanes = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
  }, [queryClient]);
  const laneMove = useLaneMove({ apply: applyLane, onError: setError, onSettled: refreshLanes });

  const dismissUndoNotice = () => {
    router.replace("/email");
  };

  const dismissBulkUndoNotice = () => {
    setBulkUndoNotice(null);
  };

  const UNDO_DISMISS_SECONDS = keyboardTriage ? UNDO_NOTICE_SECONDS : 8;

  useEffect(() => {
    if (!undoNotice) return;
    setUndoCountdown(UNDO_DISMISS_SECONDS);
    const id = setInterval(() => {
      setUndoCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(id);
          router.replace("/email");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [undoNotice, router, UNDO_DISMISS_SECONDS]);

  useEffect(() => {
    if (!bulkUndoNotice) return;
    setBulkUndoCountdown(UNDO_DISMISS_SECONDS);
    const id = setInterval(() => {
      setBulkUndoCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(id);
          setBulkUndoNotice(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [bulkUndoNotice, UNDO_DISMISS_SECONDS]);

  const undoLastAction = async () => {
    if (!undoNotice || undoBusy) return;
    setUndoBusy(true);
    setError(null);
    try {
      const request = undoRequest(undoNotice);
      const data = await apiFetch<UndoActionResponse>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      toast(t("emailDetail.toast.restored"), "success");
      router.replace(`/email/${data.emailId}?markRead=false`);
    } catch (err) {
      captureClientError(err, { scope: "email.list.undo", action: undoNotice.action });
      setError(t("mail.error.restoreOne"));
    } finally {
      setUndoBusy(false);
    }
  };

  const undoBulkArchive = async () => {
    if (!bulkUndoNotice || undoBusy) return;
    setUndoBusy(true);
    setError(null);
    try {
      const results = await Promise.allSettled(
        bulkUndoNotice.emails.map((email) => {
          const request = undoRequest({ action: "archive", ...email });
          return apiFetch<UndoActionResponse>(request.path, {
            method: "POST",
            body: JSON.stringify(request.body),
          });
        }),
      );
      const failedCount = results.filter((result) => result.status === "rejected").length;
      if (failedCount > 0) {
        setError(t("mail.error.restoreFailed", { count: String(failedCount) }));
      } else {
        toast(t("emailDetail.toast.restored"), "success");
        setBulkUndoNotice(null);
      }
      await load(filter, appliedSearch);
    } catch (err) {
      captureClientError(err, { scope: "email.bulk.undo" });
      setError(t("mail.error.restoreArchived"));
    } finally {
      setUndoBusy(false);
    }
  };

  const createRowReminder = async (email: EmailRow, option: EmailReminderOption) => {
    const busyKey = `${email.id}:${option.key}`;
    if (rowReminderBusy) return;
    setRowReminderBusy(busyKey);
    setError(null);
    try {
      await postReminder(email.id, option.key);
      toast(t("mailV2.list.remind.set", { when: t(option.labelKey) }), "success");
    } catch (err) {
      captureClientError(err, {
        scope: "email.list.reminder",
        emailId: email.id,
        option: option.key,
      });
      setError(t("mail.error.reminder"));
    } finally {
      setRowReminderBusy(null);
    }
  };

  // Single-row cache patch for the hover quick actions. Same query key and
  // page-map shape as applyBulkAction above (reused, not re-derived) so the
  // optimistic behaviour stays identical between the bulk bar and row buttons.
  const patchListPages = (ids: string[], action: BulkAction) => {
    queryClient.setQueryData<typeof listQuery.data>(
      queryKeys.email.list({ filter, search: appliedSearch, inbox }),
      (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          pages: prev.pages.map((page) =>
            page.kind === "list"
              ? { ...page, emails: updateEmailsAfterBulk(page.emails, ids, action) }
              : page,
          ),
        };
      },
    );
    void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
  };

  const quickArchive = async (email: EmailRow) => {
    if (rowQuickBusy) return;
    setRowQuickBusy(email.id);
    setError(null);
    try {
      const data = await apiFetch<BulkActionResponse>("/api/email/bulk", {
        method: "POST",
        body: JSON.stringify({ ids: [email.id], action: "archive" }),
      });
      if (data.failed && data.failed.length > 0) {
        toast(t("mail.toast.archiveFailed"), "error");
        return;
      }
      patchListPages([email.id], "archive");
      setBulkUndoNotice({
        action: "archive",
        emails: [
          {
            id: email.id,
            gmailId: email.gmailId,
            linkedInboxAccountId: email.linkedInboxAccountId ?? null,
            subject: email.subject || "No subject",
          },
        ],
      });
    } catch (err) {
      captureClientError(err, { scope: "email.row.quickArchive", emailId: email.id });
      toast(t("mail.toast.archiveFailed"), "error");
    } finally {
      setRowQuickBusy(null);
    }
  };

  // Keyboard archive (e): the row leaves at once and the request follows. A
  // refusal — including a source that cannot archive, which only the server
  // knows per account — puts the row back and says why, inline.
  const archiveOptimistic = async (email: EmailRow) => {
    if (rowQuickBusy) return;
    setRowQuickBusy(email.id);
    setError(null);
    laneMove.dismiss();
    await queryClient.cancelQueries({ queryKey: listKey });
    const snapshot = queryClient.getQueryData<typeof listQuery.data>(listKey);
    queryClient.setQueryData<typeof listQuery.data>(listKey, (prev) =>
      prev
        ? {
            ...prev,
            pages: prev.pages.map((page) =>
              page.kind === "list"
                ? { ...page, emails: updateEmailsAfterBulk(page.emails, [email.id], "archive") }
                : page,
            ),
          }
        : prev,
    );
    setBulkUndoNotice({
      action: "archive",
      emails: [
        {
          id: email.id,
          gmailId: email.gmailId,
          linkedInboxAccountId: email.linkedInboxAccountId ?? null,
          subject: email.subject || "No subject",
        },
      ],
    });
    try {
      const data = await apiFetch<BulkActionResponse>("/api/email/bulk", {
        method: "POST",
        body: JSON.stringify({ ids: [email.id], action: "archive" }),
      });
      const failure = data.failed?.[0];
      if (failure) throw new Error(`API 200: ${JSON.stringify({ error: failure.error })}`);
    } catch (err) {
      captureClientError(err, { scope: "email.row.archiveOptimistic", emailId: email.id });
      queryClient.setQueryData(listKey, snapshot);
      setBulkUndoNotice(null);
      setError(serverErrorMessage(err, t("undo.archive.failed")));
    } finally {
      setRowQuickBusy(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
    }
  };

  const openEmail = (email: EmailRow, intent?: "reply") => {
    const params = new URLSearchParams({ markRead: "false", queue: filter });
    if (intent) params.set("focus", intent);
    router.push(`/email/${email.id}?${params.toString()}`);
  };

  const { cursorId } = useListTriage({
    active: keyboardTriage,
    emails,
    setSelectedIds,
    open: openEmail,
    archive: (email) => void archiveOptimistic(email),
    archiveBlockedReason: () =>
      source === "demo"
        ? t("keys.reason.demo")
        : rowQuickBusy || undoBusy
          ? t("keys.reason.busy")
          : null,
    laneBlockedReason: () => (source === "demo" ? t("keys.reason.demo") : null),
    moveLane: (email, tier) => {
      setError(null);
      setBulkUndoNotice(null);
      laneMove.move({ id: email.id, subject: email.subject || null, tier: email.tier }, tier);
    },
    undo: () => {
      if (laneMove.notice) void laneMove.undo();
      else if (bulkUndoNotice) void undoBulkArchive();
      else if (undoNotice) void undoLastAction();
    },
    canUndo: Boolean(laneMove.notice || bulkUndoNotice || undoNotice) && !rowQuickBusy && !undoBusy,
    compose: () => setComposeOpen(true),
    focusSearch: () => searchInputRef.current?.focus(),
  });

  const quickToggleRead = async (email: EmailRow) => {
    if (rowQuickBusy) return;
    const action: BulkAction = email.isRead ? "mark-unread" : "mark-read";
    setRowQuickBusy(email.id);
    setError(null);
    try {
      const data = await apiFetch<BulkActionResponse>("/api/email/bulk", {
        method: "POST",
        body: JSON.stringify({ ids: [email.id], action }),
      });
      if (data.failed && data.failed.length > 0) {
        toast(t("mail.toast.readFailed"), "error");
        return;
      }
      patchListPages([email.id], action);
    } catch (err) {
      captureClientError(err, { scope: "email.row.quickToggleRead", emailId: email.id, action });
      toast(t("mail.toast.readFailed"), "error");
    } finally {
      setRowQuickBusy(null);
    }
  };

  const unreadCount = emails.filter((email) => !email.isRead).length;
  const replyCount = emails.filter((email) => email.needsReply).length;
  const candidateCount = emails.filter((email) => (email.attachmentCandidateCount ?? 0) > 0).length;

  return (
    <>
      <ComposeModal open={composeOpen} facet={inbox} onClose={() => setComposeOpen(false)} />

      {/* MOBILE — purpose-built native mail (desktop layout untouched below) */}
      <div className="px-4 pb-28 pt-3 md:hidden">
        <header className="mb-4 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-role-page text-ink">{t("nav.mail")}</h1>
            <p className="mt-1.5 text-role-body text-ink-mid">
              {source === "demo"
                ? t("mail.header.noAccount")
                : replyCount > 0
                  ? t("mail.header.needReply", { count: String(replyCount) })
                  : unreadCount > 0
                    ? t("mailV2.list.tally.unread", { count: String(unreadCount) })
                    : t("mail.header.allCaughtUp")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setComposeOpen(true)}
            disabled={source === "demo"}
            aria-label={t("mail.compose")}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent-solid text-accent-solid-ink transition active:bg-accent-solid-hover disabled:opacity-40"
          >
            <svg
              aria-hidden="true"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </button>
        </header>

        <form onSubmit={submitSearch} className="mb-3 flex gap-2">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("mail.searchMail")}
            aria-label={t("mail.searchMail")}
            className="h-11 min-w-0 flex-1 rounded-control border border-line bg-surface-panel px-4 text-role-body text-ink outline-none transition placeholder:text-ink-dim focus:border-accent/45"
          />
          {appliedSearch && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setAppliedSearch("");
              }}
              className="shrink-0 rounded-control border border-line px-3 text-role-caption text-ink-mid transition active:bg-surface-hover"
            >
              {t("common.clear")}
            </button>
          )}
        </form>

        <InboxSelector inboxes={inboxes} current={inbox} onChange={setInbox} />
        <FilterTabs current={filter} onChange={setFilter} />

        {loading && (
          <div className="mt-3 space-y-2">
            <div className="h-16 animate-pulse rounded-control bg-surface-inset" />
            <div className="h-16 animate-pulse rounded-control bg-surface-hover" />
            <div className="h-16 animate-pulse rounded-control bg-surface-raised" />
          </div>
        )}

        {error && <ErrorAlert className="mt-3">{error}</ErrorAlert>}

        {!loading && !error && filter !== "threads" && emails.length === 0 && (
          <div className="mt-6 rounded-card bg-surface-raised px-6 py-12 text-center">
            <p className="text-role-head font-medium text-ink">
              {filter === "reply-needed" ? t("mail.emptyReplyTitle") : t("mail.emptyTitle")}
            </p>
            <p className="mx-auto mt-1.5 max-w-xs text-role-meta leading-relaxed text-ink-dim">
              {source === "demo" ? t("mail.emptyDemoBody") : t("mail.emptyBody")}
            </p>
            <button
              type="button"
              onClick={syncNow}
              disabled={syncing}
              className="mt-5 inline-flex min-h-11 items-center rounded-control border border-line px-5 text-role-label text-ink-mid transition active:bg-surface-hover disabled:opacity-50"
            >
              {syncing ? t("common.syncing") : t("common.syncNow")}
            </button>
          </div>
        )}

        {!loading && filter !== "threads" && emails.length > 0 && (
          <ul className="mt-3 space-y-2">
            {emails.map((e) => (
              <MobileEmailRow
                key={e.id}
                email={e}
                queue={filter}
                inboxLabel={resolveInboxLabel(e)}
              />
            ))}
          </ul>
        )}

        {!loading && !error && emails.length > 0 && listQuery.hasNextPage && (
          <button
            type="button"
            onClick={() => listQuery.fetchNextPage()}
            disabled={listQuery.isFetchingNextPage}
            className="mt-4 flex min-h-11 w-full items-center justify-center rounded-control border border-line text-role-label text-ink-mid transition active:bg-surface-hover disabled:opacity-50"
          >
            {listQuery.isFetchingNextPage ? t("common.loading") : t("mailV2.loadMore")}
          </button>
        )}
      </div>

      {/* DESKTOP — unchanged */}
      <div className="mx-auto hidden w-full max-w-5xl px-4 pb-28 pt-6 md:block md:py-10">
        {/* Mobile = content-first: a compact title + small action row, with the
            description, the 4-stat dashboard, and Reanalyze hidden until md so the
            mail list isn't pushed off-screen. Desktop (md:+) keeps the full hero. */}
        {/* Content-first header: plain text on the canvas, no boxed hero. Compose
            is the only filled control; Sync collapses to an icon and Reanalyze to
            a quiet button, so the mail list stays the visual hero. */}
        <header className="mb-6 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="text-role-page text-ink">{t("nav.mail")}</h1>
              {source === "gmail" && (
                <span
                  title={t("mail.live.title")}
                  className="inline-flex items-center gap-1.5 rounded-full border border-state-ok-line bg-state-ok-bg px-2 py-0.5 text-role-caption font-medium text-state-ok-ink"
                >
                  <span aria-hidden="true" className="relative flex h-1.5 w-1.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:animate-none" />
                    <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  </span>
                  {t("mail.live")}
                </span>
              )}
            </div>
            <p className="mt-2 text-role-body text-ink-mid">
              {source === "demo" ? (
                <span className="text-accent-deep">{t("mail.header.noMailAccount")}</span>
              ) : replyCount > 0 ? (
                <>
                  <span className="font-medium text-ink-soft">{replyCount}</span>{" "}
                  {replyCount === 1
                    ? t("mail.header.needsReplyOne")
                    : t("mail.header.needsReplyMany")}
                </>
              ) : unreadCount > 0 ? (
                t("mailV2.list.tally.unread", { count: String(unreadCount) })
              ) : (
                t("mail.header.youreAllCaughtUp")
              )}
              {totalAvailable > 0 && (
                <span className="text-ink-dim">
                  {" "}
                  <span className="mx-0.5 text-slate-300">·</span>{" "}
                  {t("mail.header.inView", { count: String(totalAvailable) })}
                </span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setComposeOpen(true)}
              disabled={source === "demo"}
              title={source === "demo" ? t("mail.compose.demoTitle") : t("mail.compose.title")}
              className="glow-primary ease-strong inline-flex h-9 items-center gap-1.5 rounded-control bg-accent-solid px-3.5 text-role-label text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              {t("mail.compose")}
            </button>
            <button
              type="button"
              onClick={syncNow}
              disabled={syncing}
              aria-label={syncing ? t("common.syncing") : t("common.syncNow")}
              title={t("common.syncNow")}
              className="ease-strong inline-flex h-9 w-9 items-center justify-center rounded-control border border-line bg-surface-panel/70 text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50"
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={syncing ? "animate-spin" : undefined}
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
            <button
              type="button"
              onClick={reanalyzeAttachments}
              disabled={reanalyzing}
              title={t("mailV2.more.reanalyze")}
              className="ease-strong hidden h-9 items-center rounded-control border border-line bg-surface-panel/70 px-3 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50 lg:inline-flex"
            >
              {reanalyzing ? t("mail.reanalyzing") : t("mail.reanalyze")}
            </button>
            <MailSubscriptionsEntry />
          </div>
        </header>

        {undoNotice && (
          <UndoActionBanner
            notice={undoNotice}
            busy={undoBusy}
            countdown={undoCountdown}
            onDismiss={dismissUndoNotice}
            onUndo={undoLastAction}
          />
        )}

        {bulkUndoNotice && (
          <BulkUndoActionBanner
            title={
              bulkUndoNotice.emails.length === 1
                ? t("mail.undo.bulkArchivedOne")
                : t("mail.undo.bulkArchivedMany", {
                    count: String(bulkUndoNotice.emails.length),
                  })
            }
            preview={bulkUndoNotice.emails
              .slice(0, 2)
              .map((email) => email.subject)
              .join(", ")}
            undoLabel={keyboardTriage ? t("undo.action") : t("mail.undo.all")}
            busy={undoBusy}
            countdown={bulkUndoCountdown}
            onDismiss={dismissBulkUndoNotice}
            onUndo={undoBulkArchive}
          />
        )}

        {laneMove.notice && (
          <BulkUndoActionBanner
            title={t("undo.lane.moved", { lane: laneMove.notice.tier })}
            preview={laneMove.notice.subject ?? ""}
            undoLabel={t("undo.action")}
            busy={laneMove.busy}
            countdown={laneMove.countdown}
            onDismiss={laneMove.dismiss}
            onUndo={() => void laneMove.undo()}
          />
        )}

        {/* One navigation model: core filters as a segmented row with inline
            search on the right. Flat on the canvas so the list stays the hero. */}
        <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <FilterTabs current={filter} onChange={setFilter} activeCount={totalAvailable} />
          <form onSubmit={submitSearch} className="relative lg:w-72 lg:shrink-0">
            <svg
              aria-hidden="true"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-dim"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              ref={searchInputRef}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("mail.searchPlaceholder")}
              aria-label={t("mail.searchPlaceholder")}
              className="h-9 w-full rounded-control border border-line bg-surface-panel/80 pl-9 pr-12 text-role-body text-ink shadow-[0_1px_1px_rgba(15,23,42,0.03)] outline-none transition duration-150 ease-out placeholder:text-ink-dim focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15"
            />
            {!appliedSearch && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded-chip border border-line bg-surface-raised px-1.5 py-0.5 font-mono text-role-caption font-medium text-ink-dim"
              >
                {modKeyLabel(isApple)}K
              </span>
            )}
            {appliedSearch && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setAppliedSearch("");
                }}
                aria-label={t("mail.clearSearch")}
                className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-chip text-ink-dim transition hover:bg-surface-hover hover:text-ink-muted"
              >
                <svg
                  aria-hidden="true"
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </form>
        </div>

        <InboxSelector inboxes={inboxes} current={inbox} onChange={setInbox} />

        {/* Domain views — quiet chips instead of four competing cards, so they
            aid triage without burying the list. */}
        <div className="mb-4 mt-1 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-role-caption font-medium uppercase tracking-wider text-ink-dim">
            {t("mail.views")}
          </span>
          {WORK_QUEUES.map((queue) => {
            const active = filter === queue.key;
            return (
              <button
                key={queue.key}
                type="button"
                onClick={() => setFilter(queue.key)}
                title={t(queue.descriptionKey)}
                className={`ease-strong inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-role-caption font-medium transition duration-150 active:scale-[0.97] ${
                  active
                    ? "bg-accent/10 text-accent-deeper ring-1 ring-inset ring-accent/30"
                    : "text-ink-mid hover:bg-surface-panel/80 hover:text-ink hover:shadow-sm"
                }`}
              >
                {active && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
                )}
                {t(queue.titleKey)}
              </button>
            );
          })}
        </div>

        {candidateCount > 0 && (
          <Link
            href="/email/candidates"
            className="group mb-4 flex items-center justify-between gap-3 overflow-hidden rounded-control border border-state-info-line bg-state-info-bg px-4 py-2.5 text-role-body text-state-info-ink shadow-[0_1px_2px_rgba(2,60,110,0.05)] transition duration-150 ease-out hover:from-accent-dim/70"
          >
            <span className="inline-flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-6 w-6 items-center justify-center rounded-chip bg-accent/15 text-accent-deep"
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
              </span>
              <span>
                <span className="font-medium">
                  {candidateCount === 1
                    ? t("mail.candidates.countOne")
                    : t("mail.candidates.countMany", { count: String(candidateCount) })}
                </span>{" "}
                {t("mail.candidates.waiting")}
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-role-caption font-semibold text-accent-deep">
              {t("assistantHub.mode.suggest")}
              <svg
                aria-hidden="true"
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="transition-transform duration-150 group-hover:translate-x-0.5"
              >
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </span>
          </Link>
        )}

        {loading && (
          <div className="mt-3">
            <ListSkeleton />
          </div>
        )}

        {error && <ErrorAlert className="mt-3">{error}</ErrorAlert>}

        {!loading && !error && filter !== "threads" && emails.length === 0 && (
          <div className="mt-4 rounded-card border border-line bg-surface-raised p-6 text-center">
            <p className="text-role-body text-ink-mid">
              {filter === "all"
                ? t("mail.emptyAll")
                : filter === "reply-needed"
                  ? t("mail.emptyReplyNow")
                  : t("mail.emptyFilter")}
            </p>
            <p className="mt-1 text-role-caption text-ink-mid">
              {filter === "reply-needed" ? t("mail.emptyReplyHint") : t("mail.emptySyncHint")}
            </p>
            {filter === "reply-needed" && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setFilter("all")}
                  className="inline-flex min-h-11 items-center rounded-control border border-line px-4 text-role-caption font-medium text-ink-mid transition hover:border-line-strong hover:text-ink"
                >
                  {t("mail.showAllSignals")}
                </button>
                <button
                  type="button"
                  onClick={syncNow}
                  disabled={syncing}
                  className="inline-flex min-h-11 items-center rounded-control border border-line px-4 text-role-caption font-medium text-ink-mid transition hover:border-line-strong hover:text-ink disabled:opacity-50"
                >
                  {syncing ? t("common.syncing") : t("common.syncNow")}
                </button>
              </div>
            )}
            {filter === "all" && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Link
                  href="/settings/accounts"
                  className="inline-flex min-h-11 items-center rounded-control bg-accent-solid px-4 text-role-caption font-medium text-accent-solid-ink transition hover:bg-accent-solid-hover"
                >
                  {t("mail.connectGoogle")}
                </Link>
                <button
                  type="button"
                  onClick={syncNow}
                  disabled={syncing}
                  className="inline-flex min-h-11 items-center rounded-control border border-line px-4 text-role-caption font-medium text-ink-mid transition hover:border-line-strong hover:text-ink disabled:opacity-50"
                >
                  {syncing ? t("common.syncing") : t("common.syncNow")}
                </button>
              </div>
            )}
          </div>
        )}

        {!loading && filter !== "threads" && emails.length > 0 && (
          <section className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel">
            <BulkActionBar
              allVisibleSelected={allVisibleSelected}
              busy={bulkBusy}
              selectedCount={selectedCount}
              totalVisible={emails.length}
              totalAvailable={totalAvailable}
              onApply={applyBulkAction}
              onClear={() => setSelectedIds(new Set())}
              onToggleAll={toggleAllVisible}
            />
            <ul className="divide-y divide-line-soft">
              {groupEmailsByDate(emails).map((group) => (
                <Fragment key={`${group.label}-${group.emails[0]?.id}`}>
                  <li className="bg-surface-raised/60 px-4 py-1.5 text-role-caption font-bold uppercase tracking-wider text-ink-dim">
                    {t(group.label)} <span className="text-slate-300">· {group.emails.length}</span>
                  </li>
                  {group.emails.map((e) => (
                    <EmailRowItem
                      key={e.id}
                      email={e}
                      queue={filter}
                      reminderBusyKey={rowReminderBusy}
                      quickBusyId={rowQuickBusy}
                      selected={selectedIds.has(e.id)}
                      cursor={cursorId === e.id}
                      inboxLabel={resolveInboxLabel(e)}
                      onCreateReminder={createRowReminder}
                      onQuickArchive={quickArchive}
                      onQuickToggleRead={quickToggleRead}
                      onToggleSelected={toggleSelected}
                    />
                  ))}
                </Fragment>
              ))}
            </ul>
          </section>
        )}

        {!loading && filter === "threads" && threads.length === 0 && !error && (
          <div className="mt-4 rounded-card border border-line bg-surface-raised p-6 text-center">
            <p className="text-role-body text-ink-mid">{t("mail.noThreads")}</p>
          </div>
        )}

        {!loading && filter === "threads" && threads.length > 0 && (
          <section className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel">
            <ul className="divide-y divide-line-soft">
              {threads.map((thread) => (
                <ThreadRowItem key={thread.threadId} thread={thread} />
              ))}
            </ul>
          </section>
        )}

        {!loading && !error && (emails.length > 0 || threads.length > 0) && (
          <LoadMoreBar
            loadedCount={emails.length + threads.length}
            totalAvailable={totalAvailable}
            isFetching={listQuery.isFetchingNextPage}
            hasNext={!!listQuery.hasNextPage}
            onLoadMore={() => listQuery.fetchNextPage()}
          />
        )}
      </div>
    </>
  );
}

const DAY_MS = 86_400_000;

// Buckets a message date into a Superhuman-style list section. Pure render-time
// calculation — no state, no re-sorting (the server already ordered the list).
function dateGroupLabel(dateIso: string): string {
  const date = new Date(dateIso);
  if (Number.isNaN(date.getTime())) return "mail.group.earlier";
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  if (date.getTime() >= todayStart.getTime()) return "mail.group.today";
  if (date.getTime() >= todayStart.getTime() - DAY_MS) return "mail.group.yesterday";
  if (date.getTime() >= todayStart.getTime() - 6 * DAY_MS) return "mail.group.thisWeek";
  return "mail.group.earlier";
}

// Splits the loaded rows into consecutive label runs, preserving server order.
// A label only opens a new group when it differs from the previous row's label,
// so an interleaved order never collapses distant rows into one bucket.
function groupEmailsByDate(emails: EmailRow[]): { label: string; emails: EmailRow[] }[] {
  const groups: { label: string; emails: EmailRow[] }[] = [];
  for (const email of emails) {
    const label = dateGroupLabel(email.date);
    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      groups[groups.length - 1] = { label, emails: [...last.emails, email] };
    } else {
      groups.push({ label, emails: [email] });
    }
  }
  return groups;
}

function updateEmailsAfterBulk(
  emails: EmailRow[],
  ids: string[],
  action: BulkAction,
  priority?: EmailRow["priority"],
): EmailRow[] {
  const selected = new Set(ids);
  if (action === "archive") return emails.filter((email) => !selected.has(email.id));
  if (action === "mark-read" || action === "mark-unread") {
    const isRead = action === "mark-read";
    return emails.map((email) => (selected.has(email.id) ? { ...email, isRead } : email));
  }
  if (action === "set-priority" && priority) {
    return emails.map((email) => (selected.has(email.id) ? { ...email, priority } : email));
  }
  return emails;
}

function UndoActionBanner({
  notice,
  busy,
  countdown,
  onDismiss,
  onUndo,
}: {
  notice: UndoNotice;
  busy: boolean;
  countdown: number;
  onDismiss: () => void;
  onUndo: () => void;
}) {
  const { t } = useT();
  const title = notice.action === "archive" ? t("mail.undo.archived") : t("mail.undo.trashed");
  return (
    <div className="mb-4 flex flex-col gap-3 rounded-control border border-accent-light/30 bg-state-info-bg px-4 py-3 text-role-body text-ink shadow-lg shadow-black/10 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {notice.subject && (
          <p className="mt-0.5 truncate text-role-caption text-ink-mid">{notice.subject}</p>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          onClick={onUndo}
          disabled={busy}
          className="min-h-10 rounded-control bg-accent-solid px-3 text-role-caption font-semibold text-accent-solid-ink transition hover:bg-accent-solid-hover disabled:opacity-50"
        >
          {busy ? t("mail.undo.restoring") : t("mailV2.undo")}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={busy}
          className="min-h-10 rounded-control border border-line px-3 text-role-caption text-ink-mid transition hover:bg-surface-hover disabled:opacity-50"
        >
          {t("common.dismiss")} {countdown > 0 && `(${countdown}s)`}
        </button>
      </div>
    </div>
  );
}

// One banner for every undoable list action (bulk archive, and with
// KEYBOARD_TRIAGE the lane move): the caller words it, the banner counts down.
function BulkUndoActionBanner({
  title,
  preview,
  undoLabel,
  busy,
  countdown,
  onDismiss,
  onUndo,
}: {
  title: string;
  preview: string;
  undoLabel: string;
  busy: boolean;
  countdown: number;
  onDismiss: () => void;
  onUndo: () => void;
}) {
  const { t } = useT();
  return (
    <div
      role="status"
      className="mb-4 flex flex-col gap-3 rounded-control border border-accent-light/30 bg-state-info-bg px-4 py-3 text-role-body text-ink shadow-lg shadow-black/10 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        {preview && <p className="mt-0.5 truncate text-role-caption text-ink-mid">{preview}</p>}
      </div>
      <div className="flex shrink-0 gap-2">
        <button
          type="button"
          onClick={onUndo}
          disabled={busy}
          className="min-h-10 rounded-control bg-accent-solid px-3 text-role-caption font-semibold text-accent-solid-ink transition hover:bg-accent-solid-hover disabled:opacity-50"
        >
          {busy ? t("mail.undo.restoring") : undoLabel}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={busy}
          className="min-h-10 rounded-control border border-line px-3 text-role-caption text-ink-mid transition hover:bg-surface-hover disabled:opacity-50"
        >
          {t("common.dismiss")} {countdown > 0 && `(${countdown}s)`}
        </button>
      </div>
    </div>
  );
}

function BulkActionBar({
  allVisibleSelected,
  busy,
  selectedCount,
  totalVisible,
  totalAvailable,
  onApply,
  onClear,
  onToggleAll,
}: {
  allVisibleSelected: boolean;
  busy: boolean;
  selectedCount: number;
  totalVisible: number;
  totalAvailable: number;
  onApply: (action: BulkAction, options?: { priority?: EmailRow["priority"] }) => void;
  onClear: () => void;
  onToggleAll: () => void;
}) {
  const { t } = useT();
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft px-4 py-2.5 md:flex-row md:items-center md:justify-between">
      <button
        type="button"
        onClick={onToggleAll}
        aria-pressed={allVisibleSelected}
        className="group inline-flex items-center gap-2 text-role-caption font-medium text-ink-mid transition hover:text-ink"
      >
        <span
          aria-hidden="true"
          className={`flex h-4 w-4 items-center justify-center rounded border transition ${
            allVisibleSelected
              ? "border-accent-solid bg-accent-solid text-accent-solid-ink"
              : "border-line-strong bg-surface-panel group-hover:border-slate-400"
          }`}
        >
          {allVisibleSelected && (
            <svg
              width="10"
              height="10"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
          )}
        </span>
        {selectedCount > 0
          ? t("mailV2.bulk.selected", { count: String(selectedCount) })
          : t("mail.bulk.selectPage")}
      </button>
      {selectedCount > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          <BulkButton disabled={busy} onClick={() => onApply("mark-read")}>
            {t("mailV2.row.markRead")}
          </BulkButton>
          <BulkButton disabled={busy} onClick={() => onApply("mark-unread")}>
            {t("mailV2.row.markUnread")}
          </BulkButton>
          <BulkButton
            disabled={busy}
            onClick={() => onApply("set-priority", { priority: "URGENT" })}
          >
            {t("emailDetail.priority.urgent")}
          </BulkButton>
          <BulkButton disabled={busy} onClick={() => onApply("set-priority", { priority: "LOW" })}>
            {t("emailDetail.priority.low")}
          </BulkButton>
          <BulkButton disabled={busy} danger onClick={() => onApply("archive")}>
            {t("mailV2.row.archive")}
          </BulkButton>
          <button
            type="button"
            onClick={onClear}
            disabled={busy}
            className="h-7 rounded-chip px-2 text-role-caption text-ink-dim transition hover:bg-surface-hover disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
        </div>
      ) : (
        <span className="text-role-caption text-ink-dim">
          {totalAvailable > totalVisible
            ? t("mailV2.shown", { shown: String(totalVisible), total: String(totalAvailable) })
            : t("mail.bulk.onThisPage", { count: String(totalVisible) })}
        </span>
      )}
    </div>
  );
}

function BulkButton({
  children,
  danger = false,
  disabled,
  onClick,
}: {
  children: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`h-8 rounded-chip border px-2.5 text-role-caption font-medium transition disabled:opacity-50 ${
        danger
          ? "border-red-500/25 bg-red-500/10 text-state-danger-ink hover:bg-red-500/15"
          : "border-line bg-surface-raised text-ink-mid hover:bg-surface-hover"
      }`}
    >
      {children}
    </button>
  );
}

// Per-inbox scope selector — only rendered when the user actually has more than
// one mailbox. Values: "all", "primary" (the primary Google inbox), or a linked
// inbox id. Addresses come straight from the API, never hardcoded.
function InboxSelector({
  inboxes,
  current,
  onChange,
}: {
  inboxes: InboxOption[];
  current: string;
  onChange: (value: string) => void;
}) {
  const { t } = useT();
  if (inboxes.length < 2) return null;
  // Non-Google mailboxes (in the selector since Phase 1) get a small provider
  // tag — the address alone doesn't identify the service on custom domains.
  const providerTag: Record<string, string> = {
    NAVER: "Naver",
    ICLOUD: "iCloud",
    OUTLOOK: "Outlook",
    IMAP: "IMAP",
    DAUM: "Daum",
    KAKAO: "Kakao",
    YAHOO: "Yahoo",
    AOL: "AOL",
    FASTMAIL: "Fastmail",
    ZOHO: "Zoho",
    ZOHOPRO: "Zoho",
  };
  const options = [
    {
      value: "all",
      label: t("mail.inbox.all"),
      needsReconnect: false,
      tag: null as string | null,
    },
    ...inboxes.map((i) => ({
      value: i.id ?? "primary",
      label: i.email ?? (i.kind === "primary" ? t("mail.inbox.primary") : t("mail.inbox.linked")),
      needsReconnect: i.needsReconnect,
      tag: providerTag[i.provider] ?? null,
    })),
  ];
  return (
    <div
      role="group"
      aria-label={t("mail.inbox.filter")}
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2 pt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {options.map((o) => {
        const active = o.value === current;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-role-caption transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              active
                ? "bg-accent-solid text-accent-solid-ink"
                : "border border-line bg-surface-raised text-ink-mid hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <span className="max-w-[168px] truncate">{o.label}</span>
            {o.tag && (
              <span
                className={`shrink-0 rounded px-1 text-role-caption font-medium leading-4 ${
                  // AA on both states: sky-700 on near-white ≈ 6:1; slate-600
                  // on slate-200 ≈ 6.1:1 (white-on-white/20-over-accent was 2.2:1).
                  active ? "bg-surface-panel text-accent-deeper" : "bg-surface-inset text-ink-muted"
                }`}
              >
                {o.tag}
              </span>
            )}
            {o.needsReconnect && (
              <span
                role="img"
                aria-label={t("mailV2.accounts.needsReconnect")}
                title={t("mailV2.accounts.needsReconnect")}
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

// On mobile only the essential mail filters show; the rest (attachments,
// candidates, threads, automated) stay desktop-only to keep the chip row short.
const MOBILE_FILTERS = new Set<Filter>(["all", "reply-needed", "urgent", "unread"]);

function FilterTabs({
  current,
  onChange,
  activeCount,
}: {
  current: Filter;
  onChange: (f: Filter) => void;
  /** Server-truth total for the ACTIVE filter (query total) — never a
   *  loaded-rows count, which understates and shifts as pages load. */
  activeCount?: number;
}) {
  const { t } = useT();
  return (
    <div
      role="group"
      aria-label={t("mail.filter.label")}
      className="flex gap-0.5 overflow-x-auto rounded-control border border-line/70 bg-surface-panel/60 p-1 shadow-[0_1px_2px_rgba(15,23,42,0.04)] backdrop-blur [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {FILTERS.filter((f) => !DOMAIN_FILTER_KEYS.includes(f.key)).map((f) => {
        const active = f.key === current;
        return (
          <button
            key={f.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(f.key)}
            className={`${MOBILE_FILTERS.has(f.key) ? "inline-flex" : "hidden md:inline-flex"} ease-strong h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-chip px-3 text-role-caption transition duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              active
                ? "seg-active bg-surface-panel font-semibold text-ink"
                : "font-medium text-ink-mid hover:bg-surface-panel/70 hover:text-ink"
            }`}
          >
            {f.labelKey ? t(f.labelKey) : f.label}
            {active && typeof activeCount === "number" && activeCount > 0 && (
              <span className="rounded bg-accent-dim px-1 text-role-caption font-bold text-accent-deeper">
                {activeCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function LoadMoreBar({
  loadedCount,
  totalAvailable,
  isFetching,
  hasNext,
  onLoadMore,
}: {
  loadedCount: number;
  totalAvailable: number;
  isFetching: boolean;
  hasNext: boolean;
  onLoadMore: () => void;
}) {
  // Auto-fetch when the bar scrolls into view. Sentinel sits at the same
  // node as the bar itself; rootMargin pre-loads ~400px before the user
  // hits the bottom so the perceived scroll is continuous. The manual
  // 'Load more' button stays as a fallback for keyboard / a11y users and
  // for the rare case where IntersectionObserver is throttled by the
  // browser (e.g. background tab).
  const { t } = useT();
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hasNext || isFetching) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          onLoadMore();
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNext, isFetching, onLoadMore]);

  return (
    <div
      ref={sentinelRef}
      className="mt-3 flex items-center justify-between gap-3 rounded-control border border-line/70 bg-surface-panel/60 px-4 py-2.5 text-role-caption text-ink-dim backdrop-blur"
    >
      <span>
        {totalAvailable > loadedCount
          ? t("mail.showingOf", { shown: String(loadedCount), total: String(totalAvailable) })
          : t("mail.showing", { shown: String(loadedCount) })}
      </span>
      {hasNext ? (
        <button
          type="button"
          onClick={onLoadMore}
          disabled={isFetching}
          className="ease-strong rounded-chip border border-line bg-surface-panel px-2.5 py-1 text-role-caption font-medium text-ink-mid shadow-sm transition duration-150 hover:text-accent-deep active:scale-[0.97] disabled:opacity-50"
        >
          {isFetching ? t("mailV2.loadingMore") : t("mailV2.loadMore")}
        </button>
      ) : (
        <span className="text-ink-mid">{t("mail.allLoaded")}</span>
      )}
    </div>
  );
}

function EmailRowItem({
  email,
  reminderBusyKey,
  quickBusyId,
  queue,
  selected,
  cursor,
  inboxLabel,
  onCreateReminder,
  onQuickArchive,
  onQuickToggleRead,
  onToggleSelected,
}: {
  email: EmailRow;
  reminderBusyKey: string | null;
  quickBusyId: string | null;
  queue: Filter;
  selected: boolean;
  /** The keyboard cursor (j / k) is on this row. */
  cursor: boolean;
  inboxLabel?: string | null;
  onCreateReminder: (email: EmailRow, option: EmailReminderOption) => void;
  onQuickArchive: (email: EmailRow) => void;
  onQuickToggleRead: (email: EmailRow) => void;
  onToggleSelected: (id: string) => void;
}) {
  const { t } = useT();
  const unread = !email.isRead;
  const urgent = email.priority === "URGENT";
  const name = senderName(email.from);
  const detailParams = new URLSearchParams({ markRead: "false", queue });
  return (
    <li
      className={`row-wash group relative ${cursor ? "z-[1] ring-2 ring-inset ring-accent" : ""}`}
      aria-current={cursor ? "true" : undefined}
      {...(cursor ? { [TRIAGE_ROW_ATTR]: email.id } : {})}
    >
      {/* Tier accent bar: urgent outranks unread; read+normal rows stay bare. */}
      {(urgent || unread) && (
        <span
          aria-hidden="true"
          className={`absolute left-0 top-0 h-full w-[3px] ${
            urgent ? "bg-gradient-to-b from-rose-400 to-rose-500" : "bg-accent-light"
          }`}
        />
      )}
      <div className="flex items-start gap-3 px-4 py-3.5 pl-5">
        <button
          type="button"
          aria-pressed={selected}
          aria-label={t("mailV2.list.select", { subject: email.subject || t("common.noSubject") })}
          onClick={() => onToggleSelected(email.id)}
          className={`mt-2.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
            selected
              ? "border-accent-solid bg-accent-solid text-accent-solid-ink"
              : "border-line-strong bg-surface-panel hover:border-slate-400"
          }`}
        >
          {selected && (
            <svg
              aria-hidden="true"
              width="10"
              height="10"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
          )}
        </button>
        <Link
          href={`/email/${email.id}?${detailParams.toString()}`}
          className="flex min-w-0 flex-1 items-start gap-3.5"
        >
          <span
            aria-hidden="true"
            className={`avatar-ring mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-role-label font-semibold text-white ${avatarGradient(name)}`}
          >
            {senderInitials(name)}
          </span>
          <span className="block min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <TrustDot trust={email.trust} />
              <span
                className={`truncate text-role-body ${
                  unread ? "font-semibold text-ink" : "text-ink-muted"
                }`}
              >
                {name}
              </span>
              {email.tier && <LaneChip tier={email.tier} />}
              {inboxLabel && (
                <span className="inline-flex max-w-[30%] shrink-0 items-center gap-1 truncate rounded-full bg-surface-hover px-2 py-0.5 text-role-caption font-medium text-ink-mid">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent/70"
                  />
                  <span className="truncate">{inboxLabel}</span>
                </span>
              )}
              <EmailBadges email={email} unread={false} />
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                {unread && (
                  <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
                )}
                <time className="text-role-caption tabular-nums text-ink-dim">
                  {formatRelative(email.date)}
                </time>
              </span>
            </span>
            <span
              className={`mt-1 block truncate ${
                unread
                  ? "text-role-label font-medium text-ink-strong"
                  : "text-role-meta text-ink-muted"
              }`}
            >
              {email.subject || t("common.noSubject")}
            </span>
            {email.summary ? (
              <span
                className={`mt-1 line-clamp-1 block text-role-caption leading-5 ${unread ? "text-ink-mid" : "text-ink-dim"}`}
              >
                {email.summary}
              </span>
            ) : email.snippet ? (
              <span
                className={`mt-1 line-clamp-1 block text-role-caption leading-5 ${unread ? "text-ink-mid" : "text-ink-dim"}`}
              >
                {email.snippet}
              </span>
            ) : null}
            {email.candidateProfilePreview && (
              <CandidatePreview profile={email.candidateProfilePreview} />
            )}
          </span>
        </Link>
      </div>
      {/* Hover quick actions: sit just below the timestamp, outside the row
          Link (no nested interactive elements). focus-within keeps them
          reachable by keyboard; the timestamp itself never moves. */}
      <div
        className={`absolute right-4 top-8 z-10 flex items-center gap-1 transition duration-150 ${
          quickBusyId === email.id
            ? "opacity-100"
            : "opacity-0 focus-within:opacity-100 group-hover:opacity-100"
        }`}
      >
        <button
          type="button"
          aria-label={
            email.isRead
              ? t("mail.row.markUnreadLabel", { subject: email.subject || t("common.noSubject") })
              : t("mail.row.markReadLabel", { subject: email.subject || t("common.noSubject") })
          }
          onClick={() => onQuickToggleRead(email)}
          disabled={quickBusyId !== null}
          className="ease-strong flex h-7 w-7 items-center justify-center rounded-chip border border-line bg-surface-panel text-ink-dim shadow-sm transition duration-150 hover:text-accent-deep active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
        >
          {email.isRead ? (
            <svg
              aria-hidden="true"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
            </svg>
          ) : (
            <svg
              aria-hidden="true"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z" />
              <path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10" />
            </svg>
          )}
        </button>
        <button
          type="button"
          aria-label={t("mail.row.archiveLabel", {
            subject: email.subject || t("common.noSubject"),
          })}
          onClick={() => onQuickArchive(email)}
          disabled={quickBusyId !== null}
          className="ease-strong flex h-7 w-7 items-center justify-center rounded-chip border border-line bg-surface-panel text-ink-dim shadow-sm transition duration-150 hover:text-accent-deep active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <svg
            aria-hidden="true"
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="2" y="3" width="20" height="5" rx="1" />
            <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
            <path d="M10 12h4" />
          </svg>
        </button>
      </div>
      <EmailRowReminderActions
        email={email}
        busyKey={reminderBusyKey}
        onCreateReminder={onCreateReminder}
      />
    </li>
  );
}

function EmailRowReminderActions({
  busyKey,
  email,
  onCreateReminder,
}: {
  busyKey: string | null;
  email: EmailRow;
  onCreateReminder: (email: EmailRow, option: EmailReminderOption) => void;
}) {
  const { t } = useT();
  // Quiet inline strip, indented to the content column (checkbox 16 + gap 12 +
  // avatar 36 + gap 14 = 78px). Text-only buttons keep the row calm while the
  // one-click reminder affordance stays permanently visible (no hover-hiding —
  // touch and keyboard users get the same surface).
  return (
    <div className="-mt-1.5 flex flex-wrap items-center gap-0.5 pb-2.5 pl-[78px] pr-4 text-role-caption text-ink-dim">
      <span className="mr-1.5">{t("mail.remind.label")}</span>
      {EMAIL_REMINDER_OPTIONS.map((option) => {
        const key = `${email.id}:${option.key}`;
        return (
          <button
            key={option.key}
            type="button"
            onClick={() => onCreateReminder(email, option)}
            disabled={busyKey !== null}
            className="ease-strong rounded-chip px-2 py-1 text-role-caption font-medium text-ink-dim transition duration-150 hover:bg-state-info-bg hover:text-accent-deeper active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busyKey === key ? t("mail.remind.setting") : t(option.labelKey)}
          </button>
        );
      })}
    </div>
  );
}

// Cap visible chips so a heavily-tagged email (priority + reply + candidate +
// 3 attachment counts + category) doesn't overflow/clip on a phone. Extras
// collapse into a "+N" chip; the row also wraps as a safety net.
const MAX_VISIBLE_BADGES = 4;

function EmailBadges({ email, unread }: { email: EmailRow; unread: boolean }) {
  const badges: ReactNode[] = [];
  const priorityBadge = <PriorityBadge key="priority" priority={email.priority} />;
  // PriorityBadge returns null for NORMAL — only count it when it renders.
  if (email.priority !== "NORMAL") badges.push(priorityBadge);
  if (email.needsReply) badges.push(<ReplyNeededBadge key="reply" />);
  if ((email.attachmentCandidateCount ?? 0) > 0) badges.push(<CandidateBadge key="candidate" />);
  if ((email.attachmentCount ?? 0) > 0) {
    badges.push(
      <span
        key="files"
        className="inline-flex shrink-0 items-center gap-1 rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-ink-mid"
      >
        <svg
          aria-hidden="true"
          width="9"
          height="9"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
        </svg>
        {email.attachmentCount}
      </span>,
    );
  }
  // attachmentPendingCount / attachmentFallbackCount are attachment-pipeline
  // diagnostics (still on the wire; the API is unchanged), not user-facing;
  // they used to render here as "Pending N" / "Fallback N" row badges.
  if (email.category) badges.push(<CategoryBadge key="category" category={email.category} />);

  const visible = badges.slice(0, MAX_VISIBLE_BADGES);
  const overflow = badges.length - visible.length;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {visible}
      {overflow > 0 && (
        <span className="shrink-0 rounded border border-line bg-surface-raised px-1.5 py-0.5 text-role-caption font-medium text-ink-mid">
          +{overflow}
        </span>
      )}
      {unread && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
    </div>
  );
}

function ThreadRowItem({ thread }: { thread: ThreadRow }) {
  const { t } = useT();
  const firstParticipant = thread.participants[0] ? senderName(thread.participants[0]) : "@";
  return (
    <li className="row-wash group relative">
      {thread.hasUnread && (
        <span aria-hidden="true" className="absolute left-0 top-0 h-full w-[3px] bg-accent-light" />
      )}
      <Link
        href={`/email/${thread.lastMessage.id}?markRead=false`}
        className="flex items-start gap-3.5 px-4 py-3.5 pl-5"
      >
        <span
          aria-hidden="true"
          className={`avatar-ring mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-role-label font-semibold text-white ${avatarGradient(firstParticipant)}`}
        >
          {senderInitials(firstParticipant)}
        </span>
        <span className="block min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span
              className={`truncate text-role-body ${thread.hasUnread ? "font-semibold text-ink" : "text-ink-muted"}`}
            >
              {thread.participants.map(senderName).join(", ")}
            </span>
            <PriorityBadge priority={thread.latestPriority} />
            <span className="shrink-0 rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-ink-mid">
              {t("mail.thread.messages", { count: String(thread.messageCount) })}
            </span>
            <time className="ml-auto shrink-0 text-role-caption tabular-nums text-ink-dim">
              {formatRelative(thread.lastMessage.receivedAt)}
            </time>
          </span>
          <span
            className={`mt-1 block truncate ${thread.hasUnread ? "text-role-label font-medium text-ink-strong" : "text-role-meta text-ink-muted"}`}
          >
            {thread.subject || t("common.noSubject")}
          </span>
          {thread.summary ? (
            <span className="mt-1 line-clamp-1 block text-role-caption leading-5 text-ink-dim">
              {thread.summary}
            </span>
          ) : thread.lastMessage.snippet ? (
            <span className="mt-1 line-clamp-1 block text-role-caption leading-5 text-ink-dim">
              {thread.lastMessage.snippet}
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
}

function CandidatePreview({ profile }: { profile: CandidateProfilePreview }) {
  const { t } = useT();
  const title = [profile.name || t("mail.candidate.nameMissing"), profile.role]
    .filter(Boolean)
    .join(" · ");
  const missing =
    profile.missingFields.length > 0
      ? t("mail.candidate.needs", {
          fields: profile.missingFields.map((f) => t(candidateMissingLabel(f))).join(", "),
        })
      : null;
  return (
    <div className="mt-2 rounded-control border border-accent/15 bg-accent/5 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-role-caption font-medium text-accent-deep">{title}</p>
        <span className="shrink-0 text-role-caption tabular-nums text-accent-deep">
          {Math.round(profile.confidence * 100)}%
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-role-caption leading-5 text-ink-mid">
        {profile.summary}
      </p>
      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-role-caption text-ink-dim">
        {profile.contact && (
          <span className="truncate">
            {t("emailDetail.candidateCard.fact.contact")} {profile.contact}
          </span>
        )}
        {profile.intakeStatus && <span>{t(candidateIntakeLabel(profile.intakeStatus))}</span>}
        <span>
          {t("emailDetail.candidateCard.fact.files")} {profile.evidenceCount}
        </span>
        {missing && <span className="text-accent-deep">{missing}</span>}
      </div>
    </div>
  );
}

function candidateIntakeLabel(status: string): string {
  const labels: Record<string, string> = {
    NEEDS_ANALYSIS: "candidates.status.needsAnalysis",
    NEEDS_INFO: "candidates.status.needsInfo",
    READY_TO_REVIEW: "candidates.status.readyToReview",
    REVIEWING: "candidates.status.reviewing",
    CONTACTED: "candidates.status.contacted",
    SHORTLISTED: "candidates.status.shortlisted",
    REJECTED: "candidates.status.rejected",
    ARCHIVED: "candidates.status.archived",
  };
  return labels[status] || status;
}

function candidateMissingLabel(field: string): string {
  const labels: Record<string, string> = {
    name: "emailDetail.candidateCard.fact.name",
    contact: "emailDetail.candidateCard.fact.contact",
    role: "emailDetail.candidateCard.fact.role",
    portfolio: "candidates.missingField.portfolio",
  };
  return labels[field] || field;
}
function ReplyNeededBadge() {
  const { t } = useT();
  return (
    <span className="shrink-0 rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-accent-deeper ring-1 ring-inset ring-accent/20">
      {t("mail.filterReplyNeeded")}
    </span>
  );
}

function CandidateBadge() {
  const { t } = useT();
  return (
    <span className="shrink-0 rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-accent-deep ring-1 ring-inset ring-accent/20">
      {t("mail.badge.candidate")}
    </span>
  );
}

function PriorityBadge({ priority }: { priority: EmailRow["priority"] }) {
  const styles = {
    URGENT: "bg-rose-500/10 text-rose-600 ring-rose-500/20",
    NORMAL: "bg-surface-hover text-ink-mid ring-line",
    LOW: "bg-surface-hover text-ink-mid ring-transparent",
  } as const;
  const { t } = useT();
  const labels = {
    URGENT: t("emailDetail.priority.urgent"),
    NORMAL: t("emailDetail.priority.normal"),
    LOW: t("emailDetail.priority.low"),
  } as const;
  if (priority === "NORMAL") return null;
  return (
    <span
      className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ring-1 ring-inset ${styles[priority]}`}
    >
      {labels[priority]}
    </span>
  );
}

function CategoryBadge({ category }: { category: string }) {
  const { t } = useT();
  const known = new Set([
    "business",
    "engineering",
    "automated",
    "newsletter",
    "meeting",
    "billing",
    "conversation",
    "other",
  ]);
  const label = known.has(category) ? t(`emailDetail.category.${category}`) : category;
  return (
    <span className="shrink-0 rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-ink-mid">
      {label}
    </span>
  );
}

function senderName(raw: string): string {
  const match = raw.match(/^([^<]+?)\s*</);
  if (match?.[1]) return match[1].trim();
  return raw.replace(/[<>]/g, "").trim();
}

// Monogram avatar: up to two initials from the display name. Works for
// latin ("Jamie Rivera" → JR), single-word senders ("Stripe" → S), and CJK
// names (first grapheme). Falls back to "@" for empty/degenerate strings.
function senderInitials(name: string): string {
  const words = name
    .replace(/["'()[\]]/g, "")
    .split(/[\s·|,]+/)
    .filter(Boolean);
  if (words.length === 0) return "@";
  const initials = words
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  return initials.toUpperCase();
}

// Deterministic gradient per sender so the same sender always gets the same
// color (recognition over decoration). Simple 31-hash over the name.
const AVATAR_GRADIENTS = [
  "from-accent-light to-blue-500",
  "from-teal-400 to-emerald-500",
  "from-indigo-500 to-violet-600",
  "from-amber-400 to-orange-500",
  "from-rose-400 to-pink-500",
  "from-cyan-400 to-sky-600",
  "from-slate-600 to-slate-800",
];

function avatarGradient(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

// ─── Mobile native mail row ─────────────────────────────────────────────────
//
// A clean phone list row (not the desktop card with checkbox + reminder band).
// Bulk-select, threads, and per-row reminders stay desktop-only.

function MobileEmailRow({
  email,
  queue,
  inboxLabel,
}: {
  email: EmailRow;
  queue: Filter;
  inboxLabel?: string | null;
}) {
  const { t } = useT();
  const unread = !email.isRead;
  const params = new URLSearchParams({ markRead: "false", queue });
  const preview = email.summary || email.snippet;
  return (
    <li>
      <Link
        href={`/email/${email.id}?${params.toString()}`}
        className="flex gap-3 rounded-control bg-surface-panel px-4 py-3 transition active:bg-surface-hover"
      >
        <span
          aria-hidden="true"
          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${unread ? "bg-accent" : "bg-transparent"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={`truncate text-role-body ${unread ? "font-semibold text-ink" : "font-medium text-ink-mid"}`}
              >
                {senderName(email.from)}
              </span>
              {email.tier && <LaneChip tier={email.tier} />}
            </span>
            <time className="shrink-0 text-role-caption tabular-nums text-ink-dim">
              {formatRelative(email.date)}
            </time>
          </span>
          <span
            className={`mt-0.5 block truncate text-role-meta ${unread ? "text-ink" : "text-ink-mid"}`}
          >
            {email.subject || t("common.noSubject")}
          </span>
          {preview && (
            <span className="mt-1 line-clamp-2 block text-role-caption leading-5 text-ink-dim">
              {preview}
            </span>
          )}
          {(email.priority === "URGENT" || inboxLabel) && (
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {email.priority === "URGENT" && (
                <span className="inline-flex items-center rounded-full bg-red-500/15 px-2 py-0.5 text-role-caption font-semibold text-state-danger-ink">
                  {t("emailDetail.priority.urgent")}
                </span>
              )}
              {inboxLabel && (
                <span className="inline-flex max-w-[60%] items-center gap-1 truncate rounded-full bg-surface-hover px-2 py-0.5 text-role-caption font-medium text-ink-mid">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent/70"
                  />
                  <span className="truncate">{inboxLabel}</span>
                </span>
              )}
            </span>
          )}
        </span>
      </Link>
    </li>
  );
}

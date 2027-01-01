"use client";

/**
 * Mail v2 list (productization plan §1, P5a, MAIL_V2): lanes are Mail's
 * primary filter, accounts are one unified list with a source badge and a
 * facet, and a row carries one badge of each kind. Rendered by /email only
 * when the API reports `user.mailV2`; the legacy list is untouched.
 *
 * This file owns the view state and wires the pieces: the header (controls),
 * the list (rows and states), the actions hook and — when KEYBOARD_TRIAGE is
 * also on — the P4 hotkey registry.
 *
 * MAIL_CLEANUP (`user.mailCleanup`, docs/design/mail-cleanup-actions.md PR3):
 * the archive (row Done, swipe, `e`, the selection bar) runs on the action
 * service instead of /api/email/bulk, rows and the selection gain Delete and,
 * with `user.mailSpamActions`, the spam actions, the INFO / SILENT lanes gain
 * "Clean up…", and More gains "Recently cleaned". Flag off: none of it renders
 * and every request is the one this list sent before.
 *
 * With `user.senderBlock` / `user.unsubscribeActions` (PR4 / PR5) a row's entries
 * also hold "Block sender…" and, on list mail, "Unsubscribe…"; each opens its
 * own confirm sheet, mounted only under its flag.
 *
 * MAIL_V3 (`mailV3On(user)`, redesign 2026-12 mail.md §12 W1–W2, W4): the rows
 * follow the row density (one-line compact on the desktop, two-line default,
 * the brief row on touch) with an account chip from two accounts on; the lane
 * switcher (all five lanes and All, `[` / `]`) replaces the chips and the
 * segmented control; the first visit in a tab opens on the first non-empty
 * lane (PUSH first); conversation view groups each lane page by thread; an
 * empty lane points to the next one; Sync moves into More; and New mail is
 * the docked compose with From and undo send. Off: none of it renders and
 * every request is the one the v2 list sent before.
 *
 * MAIL_V3, Wave 3 (mail.md §12 W5–W7, chat-assistant.md §12 B4): the list's
 * keys come from the action registry (lib/actions) — `h` Later, `u` read
 * toggle, `#` / Delete and `!` under the clean-up flags, `[` / `]` the lane
 * filter, Ctrl/⌘+F search; a row has a right-click / Shift+F10 menu with the
 * same actions and keys, and can be dragged onto a lane of the switcher; the
 * search field takes the API's operators with suggestions and chips, and the
 * page reads `?q=` so the palette (and any link) can open a search; "Ask
 * about this" hands the mail or the selection to the Assistant panel.
 */

import type { EmailListItem, EmailUndoActionResponse, LiveTier } from "@klorn/contract";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BlockSenderSheet } from "../../../components/block-sender-sheet";
import { ClearAdsInMail } from "../../../components/clear-ads";
import { ComposeModal } from "../../../components/compose-modal";
import { ComposeV3 } from "../../../components/mail/compose-v3";
import { LaneSwitcher } from "../../../components/mail/lane-switcher";
import {
  accountChips,
  cycleLane,
  groupsConversations,
  mailV3On,
  nextNonEmptyLane,
  paneRowDensity,
} from "../../../components/mail/mail-v3-model";
import { MailSearchBar, SearchChipRow } from "../../../components/mail/search-bar";
import { mailSearchHref, SEARCH_MAX_CHARS } from "../../../components/mail/search-model";
import {
  useConversations,
  useEntryHold,
  useEntryLane,
  useRowDensity,
} from "../../../components/mail/use-mail-v3";
import { MailTidyNotice } from "../../../components/mail-tidy-notice";
import { PAGE_SHELL } from "../../../components/page-shell";
import { usePeopleHome } from "../../../components/people-home/people-state";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import { useLaneName } from "../../../components/ui/lane-chip";
import { UnsubscribeSheet } from "../../../components/unsubscribe-sheet";
import { askContextForMails } from "../../../lib/actions/ask-about";
import { laneDropMoves } from "../../../lib/actions/mail-drag";
import { useAskAbout } from "../../../lib/actions/use-ask-about";
import { apiFetch } from "../../../lib/api";
import { askAssistant } from "../../../lib/assistant-ask";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { peopleHomeOn } from "../../../lib/people-home-flag";
import { joinToastParts, type SenderRef, unsubscribeToast } from "../../../lib/sender-unsubscribe";
import { captureClientError } from "../../../lib/sentry";
import { useKeyboardTriage } from "../../../lib/use-hotkeys";
import { useMediaQuery } from "../../../lib/use-media-query";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import { readUndoAccount, undoRequest } from "../mail-undo";
import { UNDO_NOTICE_SECONDS } from "../use-lane-move";
import { TRIAGE_ROW_ATTR, useListTriage } from "../use-list-triage";
import { type CleanupScope, CleanupSheet } from "./cleanup-sheet";
import {
  canCleanLane,
  cleanupFlags,
  mailEntries,
  type SheetEntry,
  sharedSender,
} from "./mail-cleanup-model";
import { MailHeader } from "./mail-header";
import {
  LoadMore,
  MailListEmpty,
  MailListError,
  MailListLoading,
  MailRows,
  ThreadRows,
} from "./mail-list";
import { MailNotices, SelectionBar } from "./mail-notices";
import { ALL_ACCOUNTS, type ListView, rangeIds, readerQueue, viewTally } from "./model";
import {
  clearListReturn,
  type ListReturn,
  peekListReturn,
  saveListContext,
  saveListScroll,
} from "./reader-handoff";
import { RecentlyCleaned } from "./recently-cleaned";
import { QUICK_LATER } from "./row-action-sheet";
import { useRowContextMenu } from "./row-context-menu";
import { useMailActions } from "./use-mail-actions";
import { useMailCleanup } from "./use-mail-cleanup";
import { useMailList } from "./use-mail-list";
import { useReaderBatch } from "./use-reader-batch";
import { useRowDrag } from "./use-row-drag";
import { useViewState } from "./use-view-state";

/** The element the list scrolls in: the split view's list column, else the page. */
function listScroller(root: HTMLElement | null): HTMLElement | null {
  return root?.closest<HTMLElement>("[data-mail-scroll]") ?? root?.closest("main") ?? null;
}

interface ReaderUndo {
  action: "archive" | "delete";
  gmailId: string;
  /** The mail's own account (null = primary): its undo restores there. */
  linkedInboxAccountId: string | null;
  subject: string | null;
}

/** The reader hands an archive / delete back to the list to offer its undo. */
function readerUndoFrom(params: ReturnType<typeof useSearchParams>): ReaderUndo | null {
  const action = params?.get("undoAction");
  const gmailId = params?.get("undoGmailId")?.trim();
  if ((action !== "archive" && action !== "delete") || !gmailId) return null;
  return {
    action,
    gmailId,
    linkedInboxAccountId: readUndoAccount(params),
    subject: params?.get("undoSubject") || null,
  };
}

interface MailPane {
  /** The mail open in the reader beside the list; null when none is. */
  selectedId: string | null;
  /** PEOPLE_HOME: no mail is open, and the list is a table over the whole sheet. */
  table?: boolean;
}

/**
 * `pane`: the list half of the ≥600px split view (email/layout.tsx) — a
 * 280–440px column with its own scroll, the open mail marked, and the list's hotkeys
 * standing down while the reader beside it is open.
 */
export function MailV2({ pane }: { pane?: MailPane } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t, locale } = useT();
  const { toast } = useToast();
  const timeZone = useDisplayTimeZone();
  const keyboardTriage = useKeyboardTriage();
  const readerOpen = Boolean(pane?.selectedId);
  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The row a Shift-click extends the selection from.
  const lastPicked = useRef<string | null>(null);
  // Coming back from the reader: the mail it was on, and where the list was.
  const [listReturn, setListReturn] = useState<ListReturn | null>(peekListReturn);

  const [view, setView] = useViewState();
  const [searchDraft, setSearchDraft] = useState("");
  const [composeOpen, setComposeOpen] = useState(false);
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [readerUndoBusy, setReaderUndoBusy] = useState(false);

  const authUser = useAuth().user;
  // MAIL_V3 (redesign 2026-12): off unless the API says so (and MAIL_V2 is on).
  const v3 = mailV3On(authUser);
  const density = paneRowDensity(useRowDensity(), Boolean(pane));
  const [conversations, setConversations] = useConversations();
  const laneName = useLaneName();
  // Bumped when an undone send comes back, so an open compose card starts over with it.
  const [composeRound, setComposeRound] = useState(0);

  // Nothing is read before the entry lane is known (#2273).
  const entrySkip = listReturn !== null || readerOpen;
  const entry = useEntryHold(v3 && !entrySkip);
  const list = useMailList(view, v3 && conversations, v3, entry.held);
  const actions = useMailActions(list);
  const { emails, threads, isDemo, needsConnection } = list;
  const readerUndo = useMemo(() => readerUndoFrom(searchParams), [searchParams]);
  const flags = cleanupFlags(authUser);
  const chips = useMemo(() => accountChips(list.inboxes), [list.inboxes]);
  // W7: what `account:` takes — the label when the user named the account, else the address.
  const searchAccounts = useMemo(
    () =>
      list.inboxes.flatMap((inbox) => {
        const value = inbox.label?.trim() || inbox.email;
        return value ? [value] : [];
      }),
    [list.inboxes],
  );
  const cleanup = useMailCleanup({ list, setError: actions.setError });
  const readerBatch = useReaderBatch({
    enabled: flags.cleanup,
    setError: actions.setError,
    refresh: () => void list.refresh(),
  });
  const [cleanupScope, setCleanupScope] = useState<CleanupScope | null>(null);
  const [recentOpen, setRecentOpen] = useState(false);
  // PR4 / PR5: a row's Block sender… and Unsubscribe… open their confirm sheet.
  const [blockEmailId, setBlockEmailId] = useState<string | null>(null);
  const [unsubscribeTarget, setUnsubscribeTarget] = useState<SenderRef | null>(null);
  const openSheet = (entry: SheetEntry, email: EmailListItem) => {
    if (entry.id === "block_sender") setBlockEmailId(email.id);
    else setUnsubscribeTarget({ emailId: email.id });
  };
  const busy = actions.busy !== null || cleanup.busy !== null;
  // MAIL_CLEANUP: the archive runs on the action service; off, exactly as before.
  const archive = (picks: readonly EmailListItem[]) => {
    if (flags.cleanup) void cleanup.act("archive", picks);
    else void actions.archive(picks);
  };

  const { lane, account, filter, search } = view;
  const pathname = usePathname();
  // W7: `?q=` opens a search (the palette's "Search mail for …", a shared
  // link). Read only when present: in the split view the URL is the reader's,
  // which carries none, and must not clear the search the list is showing.
  const urlQuery = v3 ? (searchParams?.get("q") ?? null) : null;
  useEffect(() => {
    if (urlQuery === null) return;
    const q = urlQuery.trim().slice(0, SEARCH_MAX_CHARS);
    setSearchDraft(q);
    setView((prev) => (prev.search === q ? prev : { ...prev, search: q }));
  }, [urlQuery, setView]);

  // A selection must never outlive the rows it was made on: every dimension
  // that changes the visible set clears it, or a bulk action could hit mail
  // that is no longer on screen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view's parts are the triggers; the setter is stable
  useEffect(() => {
    setPickedIds(new Set());
    lastPicked.current = null;
  }, [lane, account, filter, search]);

  // The reader walks previous / next in the view it was opened from.
  useEffect(() => {
    saveListContext({ lane, account, filter, search });
  }, [lane, account, filter, search]);

  // Remember where the list is scrolled, so the way back can land there.
  useEffect(() => {
    const scroller = listScroller(rootRef.current);
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => saveListScroll(scroller.scrollTop));
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);

  // An account that was disconnected elsewhere must not leave the list scoped
  // to nothing: fall back to every account once the real set is known.
  useEffect(() => {
    if (account === ALL_ACCOUNTS || list.accounts.length === 0) return;
    if (!list.accounts.some((option) => option.scope === account)) {
      setView((prev) => ({ ...prev, account: ALL_ACCOUNTS }));
    }
  }, [account, list.accounts, setView]);

  // The reader's undo offer leaves on its own, like the other two notices.
  useEffect(() => {
    if (!readerUndo) return;
    const timer = setTimeout(() => router.replace("/email"), UNDO_NOTICE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [readerUndo, router]);

  const changeView = (patch: Partial<ListView>) => {
    actions.setError(null);
    // The person chose: the entry lane no longer applies.
    entry.finish();
    setView((prev) => ({ ...prev, ...patch }));
  };

  // MAIL_V3 (F2 / MD-1): the first visit in this tab opens on the first lane with mail.
  const allMail = peopleHomeOn(authUser);
  const deadlineOf = usePeopleHome()?.deadlineOf;
  const setEntryLane = useCallback(
    // PEOPLE_HOME calls this screen "All mail", so it opens on all of it.
    (entry: LiveTier) => setView((prev) => ({ ...prev, lane: allMail ? "ALL" : entry })),
    [setView, allMail],
  );
  useEntryLane({
    enabled: v3,
    entry,
    skip: entrySkip,
    counts: list.counts,
    needsCounts: !allMail,
    hasRows: emails.length > 0 || threads.length > 0,
    onLane: setEntryLane,
  });
  const nextLane = v3 && filter === "none" && !search ? nextNonEmptyLane(lane, list.counts) : null;
  const clearNarrowing = () => {
    setSearchDraft("");
    changeView({ account: ALL_ACCOUNTS, filter: "none", search: "" });
  };

  // W7: run (or clear) an operator search, and keep the URL in step on the
  // Mail page itself so the search can be shared and survives a reload.
  const runSearch = (query: string, patch: Partial<ListView> = {}) => {
    changeView({ ...patch, search: query });
    if (pathname === "/email" && !readerOpen) {
      if (query) router.replace(mailSearchHref(query));
      else if (urlQuery !== null) router.replace("/email");
    }
  };
  // Choosing a lane (click, `[` / `]`) while searching leaves the search.
  const runSearchOrLane = (next: ListView["lane"]) => {
    if (search) {
      setSearchDraft("");
      runSearch("", { lane: next });
    } else changeView({ lane: next });
  };
  const ask = useAskAbout();
  const askAbout = v3 ? ask : null;
  const finePointer = useMediaQuery("(pointer: fine)");

  const openEmail = (email: EmailListItem, intent?: "reply") => {
    const params = new URLSearchParams({ markRead: "false", queue: readerQueue(filter) });
    if (intent) params.set("focus", intent);
    router.push(`/email/${email.id}?${params.toString()}`);
  };

  const undoFromReader = async () => {
    if (!readerUndo || readerUndoBusy) return;
    setReaderUndoBusy(true);
    actions.setError(null);
    try {
      const request = undoRequest(readerUndo);
      const data = await apiFetch<EmailUndoActionResponse>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      toast(t("mailV2.undo.restored"), "success");
      router.replace(`/email/${data.emailId}?markRead=false`);
    } catch (err) {
      captureClientError(err, { scope: "email.v2.readerUndo", action: readerUndo.action });
      actions.setError(t("mailV2.undo.failed"));
      router.replace("/email");
    } finally {
      setReaderUndoBusy(false);
    }
  };

  const { laneMove, archived } = actions;
  // One lane move for the keyboard, the row's lane menu and a swipe.
  const moveLane = (email: EmailListItem, tier: LiveTier) => {
    actions.setError(null);
    actions.dismissArchived();
    laneMove.move({ id: email.id, subject: email.subject || null, tier: email.tier }, tier);
  };
  const undoLabel = t(keyboardTriage ? "undo.action" : "mailV2.undo");
  const cleanupUndoable = cleanup.notice?.phase === "done";
  const undoLatest = () => {
    if (laneMove.notice) void laneMove.undo();
    else if (archived) void actions.undoArchive();
    else if (cleanupUndoable) void cleanup.undo();
    else if (readerUndo) void undoFromReader();
    else if (readerBatch.active) void readerBatch.undo();
  };

  // KEYBOARD_TRIAGE (P4): the same registry and hook as the legacy list, so the
  // `?` sheet and the palette describe this list without a second key table.
  const { cursorId, setCursor } = useListTriage({
    active: keyboardTriage && !readerOpen,
    emails,
    setSelectedIds: setPickedIds,
    open: openEmail,
    archive: (email) => archive([email]),
    archiveBlockedReason: () =>
      isDemo ? t("keys.reason.demo") : busy ? t("keys.reason.busy") : null,
    laneBlockedReason: () => (isDemo ? t("keys.reason.demo") : null),
    moveLane,
    undo: undoLatest,
    canUndo:
      Boolean(laneMove.notice || archived || cleanupUndoable || readerUndo || readerBatch.active) &&
      !busy,
    undoBusy: busy || (cleanup.notice !== null && !cleanupUndoable),
    compose: () => setComposeOpen(true),
    focusSearch: () => searchRef.current?.focus(),
    // MAIL_V3 keys (W5); off, none of them is mounted.
    extra: v3
      ? {
          later: (email) => void actions.remind(email, QUICK_LATER),
          setRead: (email, isRead) => void actions.setRead([email], isRead),
          deleteMail: flags.cleanup ? (email) => void cleanup.act("trash", [email]) : undefined,
          spam:
            flags.cleanup && flags.spam ? (email) => void cleanup.act("spam", [email]) : undefined,
          askAbout: askAbout ? (email) => askAbout(askContextForMails([email], t)) : undefined,
          cycleLane:
            filter === "threads"
              ? undefined
              : (direction) => runSearchOrLane(cycleLane(lane, direction)),
        }
      : undefined,
  });

  // W6: the right-click / Shift+F10 menu of a row (the action registry), and
  // rows dragged onto a lane of the switcher.
  const rowMenu = useRowContextMenu({
    emails,
    pickedIds,
    avail: { readOnly: isDemo, busy, cleanup: flags.cleanup, spam: flags.cleanup && flags.spam },
    open: openEmail,
    archive,
    remind: (email, key) => void actions.remind(email, key),
    moveLane,
    setRead: (picks, isRead) => void actions.setRead(picks, isRead),
    trash: (picks) => void cleanup.act("trash", picks),
    spam: (picks) => void cleanup.act("spam", picks),
    ask: askAbout,
  });
  const rowDrag = useRowDrag({ enabled: v3 && finePointer && !isDemo, emails, pickedIds });
  const dropOnLane = (tier: LiveTier, ids: string[]) => {
    const moves = laneDropMoves(emails, ids, tier);
    if (moves.length === 0) {
      toast(t("mailV3.drag.nothing", { lane: laneName(tier) }), "info");
      return;
    }
    for (const email of moves) moveLane(email, tier);
    toast(t("mailV3.drag.moved", { count: String(moves.length), lane: laneName(tier) }), "success");
  };

  // Back from the reader: same scroll position, and the row it was on takes
  // the focus and the cursor. Once, as soon as there are rows to land on.
  const hasRows = !list.loading && emails.length > 0;
  useEffect(() => {
    if (!listReturn || !hasRows) return;
    const scroller = listScroller(rootRef.current);
    if (scroller) scroller.scrollTop = listReturn.scrollTop;
    const row = document.querySelector(`[${TRIAGE_ROW_ATTR}="${CSS.escape(listReturn.emailId)}"]`);
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      row.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
      setCursor(listReturn.emailId);
    }
    clearListReturn();
    setListReturn(null);
  }, [listReturn, hasRows, setCursor]);

  const pick = (email: EmailListItem, range: boolean) => {
    const anchor = lastPicked.current;
    const ids = emails.map((row) => row.id);
    setPickedIds((prev) => {
      const next = new Set(prev);
      if (range && anchor) {
        for (const id of rangeIds(ids, anchor, email.id)) next.add(id);
      } else if (next.has(email.id)) {
        next.delete(email.id);
      } else {
        next.add(email.id);
      }
      return next;
    });
    lastPicked.current = email.id;
  };

  const picked = emails.filter((email) => pickedIds.has(email.id));
  const pickedSender = flags.cleanup ? sharedSender(picked) : null;
  const time = {
    now: new Date(),
    locale,
    timeZone,
  };
  const rowCount = emails.length + threads.length;
  const table = pane?.table === true;

  return (
    <>
      {v3 ? (
        <ComposeV3
          key={composeRound}
          open={composeOpen}
          facet={account}
          onClose={() => setComposeOpen(false)}
          onRestore={() => {
            setComposeRound((round) => round + 1);
            setComposeOpen(true);
          }}
        />
      ) : (
        <ComposeModal open={composeOpen} facet={account} onClose={() => setComposeOpen(false)} />
      )}
      <div
        ref={rootRef}
        // MAIL_V3: the density tokens (row heights, controls) follow the row density.
        data-density={v3 ? density : undefined}
        className={
          table
            ? "ph-mail"
            : pane
              ? "flex flex-col gap-3 pb-6 pt-[18px] phone-landscape:gap-2 phone-landscape:pt-0 [&>*:not(section)]:mx-4"
              : `${PAGE_SHELL} flex flex-col gap-3 phone-landscape:gap-2 phone-landscape:pt-0`
        }
      >
        <MailHeader
          compact={Boolean(pane)}
          table={table}
          view={view}
          onChange={changeView}
          searchDraft={searchDraft}
          onSearchDraft={setSearchDraft}
          searchRef={searchRef}
          counts={list.counts}
          tally={list.loading || list.failed ? null : viewTally(view, list.counts, list.total)}
          tallyConversations={v3 && groupsConversations(view, conversations)}
          accounts={list.accounts}
          isDemo={isDemo}
          hasCandidates={emails.some((email) => (email.attachmentCandidateCount ?? 0) > 0)}
          syncing={actions.busy === "sync"}
          onCompose={() => setComposeOpen(true)}
          onSync={() => void actions.sync()}
          onReanalyze={() => void actions.reanalyzeAttachments()}
          v3={
            v3
              ? {
                  laneControl: (
                    <LaneSwitcher
                      value={filter === "threads" || search ? null : lane}
                      counts={list.counts}
                      onChange={runSearchOrLane}
                      disabled={filter === "threads"}
                      onDropMail={isDemo ? undefined : dropOnLane}
                      wrap={Boolean(pane) && !table}
                      plain={table}
                    />
                  ),
                  search: (
                    <MailSearchBar
                      draft={searchDraft}
                      onDraft={setSearchDraft}
                      onSearch={(query) => runSearch(query)}
                      inputRef={searchRef}
                      accounts={searchAccounts}
                      onAsk={askAbout ? (text) => askAssistant(text) : null}
                    />
                  ),
                  moreSection: {
                    id: "v3",
                    items: [
                      {
                        id: "conversations",
                        label: t("mailV3.more.conversations"),
                        kind: "checkbox",
                        checked: conversations,
                        onSelect: () => setConversations(!conversations),
                      },
                      {
                        id: "sync",
                        label: actions.busy === "sync" ? t("common.syncing") : t("common.syncNow"),
                        disabled: actions.busy === "sync" || isDemo,
                        onSelect: () => void actions.sync(),
                      },
                    ],
                  },
                }
              : null
          }
          cleanup={
            flags.cleanup
              ? {
                  canCleanLane: canCleanLane(lane, flags),
                  onCleanLane: () => {
                    if (lane !== "ALL") setCleanupScope({ kind: "lane", lane });
                  },
                  onRecent: () => setRecentOpen(true),
                }
              : null
          }
        />

        {v3 && search && filter !== "threads" && (
          <SearchChipRow
            query={search}
            onQuery={(query) => {
              setSearchDraft(query);
              runSearch(query);
            }}
            accounts={searchAccounts.map((value) => ({ value, label: value }))}
            laneName={(searchLane) => laneName(searchLane.toUpperCase() as LiveTier)}
            ignored={list.searchIgnored}
          />
        )}

        {isDemo && (
          <p className="flex flex-wrap items-center gap-x-2 rounded-control border border-state-info-line bg-state-info-bg px-3 py-2 text-role-body text-state-info-ink">
            {needsConnection ? t("mailV2.noSource") : t("mailV2.demo")}
            <Link
              href="/settings/accounts"
              className="focus-ring rounded-chip font-medium underline"
            >
              {t("mailV2.demo.connect")}
            </Link>
          </p>
        )}

        {actions.error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-control border border-state-danger-line bg-state-danger-bg py-1 pl-3 pr-1 text-role-body text-state-danger-ink"
          >
            <p className="min-w-0 flex-1">{actions.error}</p>
            <Button variant="ghost" size="sm" onClick={() => actions.setError(null)}>
              {t("mailV2.dismiss")}
            </Button>
          </div>
        )}

        <SelectionBar
          count={picked.length}
          readOnly={isDemo}
          onMarkRead={() => void actions.setRead(picked, true)}
          onArchive={() => archive(picked)}
          onClear={() => setPickedIds(new Set())}
          cleanup={
            flags.cleanup
              ? {
                  onDelete: () => void cleanup.act("trash", picked),
                  onSpam: flags.spam ? () => void cleanup.act("spam", picked) : null,
                  sender: pickedSender,
                  onSender: () => {
                    if (pickedSender) setCleanupScope({ kind: "sender", address: pickedSender });
                  },
                }
              : null
          }
        />

        <MailTidyNotice className={pane && !table ? "mx-4" : ""} />
        {filter !== "threads" && (
          <ClearAdsInMail
            account={account}
            blocked={isDemo}
            onDone={(result) => cleanup.track("archive", result, t("clearAds.title"))}
            className={pane && !table ? "mx-4" : ""}
          />
        )}

        <section aria-label={t("nav.mail")} aria-busy={list.loading}>
          {list.loading ? (
            <MailListLoading />
          ) : list.failed ? (
            <MailListError onRetry={list.retry} />
          ) : rowCount === 0 ? (
            <MailListEmpty
              view={view}
              onClear={clearNarrowing}
              next={
                nextLane && {
                  label: t("mailV3.empty.next", {
                    lane: laneName(nextLane.lane),
                    count: String(nextLane.count),
                  }),
                  onGo: () => changeView({ lane: nextLane.lane }),
                }
              }
            />
          ) : (
            <>
              {filter === "threads" ? (
                <ThreadRows threads={threads} time={time} />
              ) : (
                <MailRows
                  emails={emails}
                  view={view}
                  accounts={list.accounts}
                  time={time}
                  cursorId={pane?.selectedId ?? cursorId}
                  compact={Boolean(pane)}
                  everyTag={allMail}
                  table={table ? { deadlineOf } : null}
                  pickedIds={pickedIds}
                  v3={
                    v3
                      ? {
                          density,
                          chips,
                          contextMenu: rowMenu,
                          drag: rowDrag,
                          due: authUser?.dueHorizon === true,
                        }
                      : null
                  }
                  readOnly={isDemo}
                  busy={busy}
                  onArchive={(email) => archive([email])}
                  onSetRead={(email, isRead) => void actions.setRead([email], isRead)}
                  onRemind={(email, key) => void actions.remind(email, key)}
                  onMoveLane={moveLane}
                  onPick={pick}
                  entriesFor={flags.cleanup ? (email) => mailEntries(email, flags) : undefined}
                  onEntry={
                    flags.cleanup
                      ? (entry, email) =>
                          entry.kind === "sheet"
                            ? openSheet(entry, email)
                            : void cleanup.runEntry(entry, [email])
                      : undefined
                  }
                />
              )}
              <LoadMore
                shown={rowCount}
                total={list.total}
                hasMore={list.hasMore}
                loading={list.loadingMore}
                onLoadMore={list.loadMore}
              />
            </>
          )}
        </section>
      </div>

      <MailNotices
        actions={actions}
        undoLabel={undoLabel}
        reader={
          (readerUndo && {
            action: readerUndo.action,
            subject: readerUndo.subject,
            busy: readerUndoBusy,
            onUndo: () => void undoFromReader(),
            onDismiss: () => router.replace("/email"),
          }) ||
          readerBatch.notice
        }
        cleanup={flags.cleanup ? cleanup : null}
      />
      {flags.cleanup && (
        <>
          <CleanupSheet
            scope={cleanupScope}
            account={account}
            flags={flags}
            onClose={() => setCleanupScope(null)}
            onDone={cleanup.track}
          />
          <RecentlyCleaned
            open={recentOpen}
            onClose={() => setRecentOpen(false)}
            onRestored={() => void list.refresh()}
          />
          {flags.senderBlock && (
            <BlockSenderSheet
              emailId={blockEmailId}
              onClose={() => setBlockEmailId(null)}
              onBlocked={() => void list.refresh()}
            />
          )}
          {flags.unsubscribe && (
            <UnsubscribeSheet
              target={unsubscribeTarget}
              onClose={() => setUnsubscribeTarget(null)}
              onDone={(result) => {
                setUnsubscribeTarget(null);
                const message = unsubscribeToast(result);
                toast(
                  joinToastParts(
                    message.parts.map((part) => t(part.key, part.vars)),
                    locale,
                  ),
                  message.tone,
                );
                void list.refresh();
              }}
            />
          )}
        </>
      )}
    </>
  );
}

export default MailV2;

"use client";

/**
 * Mail with the four states (FOUR_STATES_ENABLED, `fourStatesOn(user)`): what is mine, what
 * waits for an answer, what is only to be read, what is done. One row is one matter and says
 * why it is there. Beside the four, and in none of their numbers: what Klorn has not read
 * yet and what the user put off, each as a group of its own under what is mine.
 *
 * Search, accounts, clean-up, undo and the keys are the ones of the list with lanes
 * (mail-v2.tsx), which stays as it was for everybody without the flag.
 */

import type { EmailListItem, MailState, MailStateCounts } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BlockSenderSheet } from "../../../components/block-sender-sheet";
import { Icon, Icons } from "../../../components/icons";
import { ComposeV3 } from "../../../components/mail/compose-v3";
import { MailSearchBar, SearchChipRow } from "../../../components/mail/search-bar";
import { SEARCH_MAX_CHARS } from "../../../components/mail/search-model";
import {
  MatterActions,
  type MatterHandlers,
  MatterSheet,
  useMatterSections,
  useStateItems,
} from "../../../components/mail-state/matter-actions";
import { MatterRow, SentRow } from "../../../components/mail-state/matter-row";
import { StateBar } from "../../../components/mail-state/state-bar";
import "../../mail-states.css";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import { ContextMenu } from "../../../components/ui/context-menu";
import { useLaneName } from "../../../components/ui/lane-chip";
import { Menu, type MenuSection } from "../../../components/ui/menu";
import { SwipeRow } from "../../../components/ui/swipe-row";
import { UnsubscribeSheet } from "../../../components/unsubscribe-sheet";
import { askAssistant } from "../../../lib/assistant-ask";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { groupRows, pileRows, STATE_MOVED_KEY, STATE_NAME_KEY } from "../../../lib/mail-state";
import type { Clock } from "../../../lib/people-home";
import { joinToastParts, type SenderRef, unsubscribeToast } from "../../../lib/sender-unsubscribe";
import { sourceGlyph } from "../../../lib/source-provider";
import { useKeyboardTriage } from "../../../lib/use-hotkeys";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import { TRIAGE_ROW_ATTR, useListTriage } from "../use-list-triage";
import { cleanupFlags, mailEntries } from "./mail-cleanup-model";
import { LoadMore } from "./mail-list";
import { MailNotices } from "./mail-notices";
import { ALL_ACCOUNTS, type ListView, readerQueue, type SecondaryFilter } from "./model";
import { patchStates } from "./patch-states";
import { clearListReturn, peekListReturn, saveListContext, saveListScroll } from "./reader-handoff";
import { RecentlyCleaned } from "./recently-cleaned";
import { QUICK_LATER } from "./row-action-sheet";
import { UndoBar } from "./undo-bar";
import { useMailActions } from "./use-mail-actions";
import { useMailCleanup } from "./use-mail-cleanup";
import { useMailList } from "./use-mail-list";
import { useStateCounts } from "./use-state-counts";
import { useStateMove } from "./use-state-move";
import { useStatesView } from "./use-view-state";

const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"];
/** The last rows open their menus upward. */
const MENU_UP_ROWS = 3;
const FILTERS: readonly { id: SecondaryFilter; key: string }[] = [
  { id: "none", key: "mailV2.filter.none" },
  { id: "unread", key: "mail.filterUnread" },
  { id: "attachments", key: "mail.filterAttachments" },
];

interface RowsContext {
  clock: Clock;
  selectedId: string | null;
  pickedIds: ReadonlySet<string>;
  on: MatterHandlers;
  sectionsOf: (email: EmailListItem) => MenuSection[];
  onPick: (id: string) => void;
  onSheet: (email: EmailListItem) => void;
  hrefOf: (email: EmailListItem) => string;
  named: boolean;
}

function Rows({ rows, context }: { rows: readonly EmailListItem[]; context: RowsContext }) {
  const { t } = useT();
  const { toast } = useToast();
  const { clock, on, pickedIds, sectionsOf } = context;
  const blocked = on.isDemo ? t("keys.reason.demo") : null;
  return (
    <ul className="ms-rows" data-picking={pickedIds.size > 0 || undefined}>
      {rows.map((email, index) => {
        const picked = pickedIds.has(email.id);
        const sections = sectionsOf(email);
        const subject = email.subject || t("mailV2.noSubject");
        return (
          <li key={email.id} {...{ [TRIAGE_ROW_ATTR]: email.id }} data-picked={picked || undefined}>
            <ContextMenu label={t("mailV3.action.menu")} sections={sections}>
              <SwipeRow
                disabled={on.busy || pickedIds.size > 0}
                right={{
                  label: t(STATE_NAME_KEY.done),
                  icon: <Icon icon={Icons.done} size={20} />,
                  blockedReason: blocked,
                  exits: true,
                }}
                left={{
                  label: t("state.move"),
                  icon: <Icon icon={Icons.more} size={20} />,
                  blockedReason: blocked,
                }}
                onCommit={(way) => {
                  if (way === "right") on.move([email], "done");
                  else context.onSheet(email);
                }}
                onBlocked={(_way, reason) => toast(reason, "info")}
              >
                <MatterRow
                  email={email}
                  clock={clock}
                  href={context.hrefOf(email)}
                  selected={context.selectedId === email.id}
                  named={context.named}
                  pick={
                    on.isDemo ? undefined : (
                      <label className="ms-pick">
                        <input
                          type="checkbox"
                          aria-label={t("mailV2.list.select", { subject })}
                          checked={picked}
                          onChange={() => context.onPick(email.id)}
                          className="focus-ring"
                        />
                      </label>
                    )
                  }
                  actions={
                    on.isDemo ? undefined : (
                      <MatterActions
                        email={email}
                        on={on}
                        sections={sections}
                        side={index >= rows.length - MENU_UP_ROWS && index > 2 ? "top" : "bottom"}
                      />
                    )
                  }
                />
              </SwipeRow>
            </ContextMenu>
          </li>
        );
      })}
    </ul>
  );
}

/** What stands beside the four states, under what is mine: its first page, and the way to all. */
function SideGroup({
  state,
  count,
  view,
  context,
  onAll,
}: {
  state: "later" | "unsorted";
  count: number;
  view: ListView;
  context: RowsContext;
  onAll: () => void;
}) {
  const { t, locale } = useT();
  const list = useMailList({ ...view, state }, false, true);
  const rows = list.emails.slice(0, 5);
  return (
    <section aria-labelledby={`ms-${state}`}>
      <h2 id={`ms-${state}`} className="ms-group">
        {t(STATE_NAME_KEY[state])} {new Intl.NumberFormat(locale).format(count)}
      </h2>
      <Rows rows={rows} context={context} />
      {count > rows.length && rows.length > 0 && (
        <button type="button" onClick={onAll} className="ms-more focus-ring">
          {t("state.group.all")}
        </button>
      )}
    </section>
  );
}

/** Adverts or parcels: one line, which opens in place. */
function Pile({
  id,
  rows,
  context,
}: {
  id: "ads" | "parcels";
  rows: EmailListItem[];
  context: RowsContext;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="ms-pile focus-ring"
      >
        <span>{t(`state.pile.${id}`, { count: String(rows.length) })}</span>
        <Icon icon={open ? Icons.expand : Icons.disclosure} size={20} />
      </button>
      {open && <Rows rows={rows} context={context} />}
    </section>
  );
}

function Empty({
  view,
  counts,
  onState,
  onClear,
}: {
  view: ListView;
  counts: MailStateCounts | null;
  onState: (state: MailState) => void;
  onClear: () => void;
}) {
  const { t } = useT();
  const narrowed =
    view.search.trim() !== "" || view.filter !== "none" || view.account !== ALL_ACCOUNTS;
  const state = view.state ?? "all";
  return (
    <div className="ms-empty">
      <p>{t(narrowed ? "mailV2.empty.narrowed.title" : `state.empty.${state}`)}</p>
      {narrowed ? (
        <Button variant="secondary" onClick={onClear}>
          {t("mailV2.clearFilters")}
        </Button>
      ) : (
        state === "mine" &&
        (counts?.waiting ?? 0) > 0 && (
          <Button variant="secondary" onClick={() => onState("waiting")}>
            {t("state.empty.seeWaiting", { count: String(counts?.waiting) })}
          </Button>
        )
      )}
    </div>
  );
}

export function StatesMail({ pane }: { pane?: { selectedId: string | null } } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const client = useQueryClient();
  const { t, locale } = useT();
  const { toast } = useToast();
  const { user } = useAuth();
  const timeZone = useDisplayTimeZone();
  const keyboardTriage = useKeyboardTriage();
  const laneName = useLaneName();
  const clock = { now: new Date(), timeZone };
  const readerOpen = Boolean(pane?.selectedId);

  const root = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useStatesView();
  const [draft, setDraft] = useState("");
  const [searching, setSearching] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeRound, setComposeRound] = useState(0);
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<EmailListItem | null>(null);
  const [recentOpen, setRecentOpen] = useState(false);
  const [blockId, setBlockId] = useState<string | null>(null);
  const [unsubscribe, setUnsubscribe] = useState<SenderRef | null>(null);
  const [back, setBack] = useState(peekListReturn);

  const state = view.state ?? "mine";
  const { account, filter, search } = view;
  const list = useMailList(view, false, true);
  const counts = useStateCounts(account);
  const actions = useMailActions(list);
  const cleanup = useMailCleanup({ list, setError: actions.setError });
  const flags = cleanupFlags(user);
  const { emails, isDemo } = list;
  const busy = actions.busy !== null || cleanup.busy !== null;
  const { refresh } = list;
  const settle = useCallback(() => void refresh(), [refresh]);
  const apply = useCallback(
    (ids: ReadonlySet<string>, to: MailState) => {
      setPickedIds(new Set());
      return patchStates(client, ids, to);
    },
    [client],
  );
  const mover = useStateMove({ apply, onError: actions.setError, onSettled: settle });

  const change = (patch: Partial<ListView>) => {
    actions.setError(null);
    setPickedIds(new Set());
    setView((prev) => ({ ...prev, ...patch }));
  };
  const runSearch = (query: string) => change({ search: query });
  const toState = (next: NonNullable<ListView["state"]>) => {
    setDraft("");
    setSearching(false);
    change({ state: next, search: "" });
  };
  const clear = () => {
    setDraft("");
    change({ search: "", filter: "none", account: ALL_ACCOUNTS });
  };

  // `?q=` opens a search (the palette, a shared link).
  const urlQuery = searchParams?.get("q") ?? null;
  useEffect(() => {
    if (urlQuery === null) return;
    const q = urlQuery.trim().slice(0, SEARCH_MAX_CHARS);
    setDraft(q);
    setSearching(true);
    setView((prev) => ({ ...prev, search: q }));
  }, [urlQuery, setView]);

  // An account that is gone must not leave the list scoped to nothing.
  useEffect(() => {
    if (account === ALL_ACCOUNTS || list.accounts.length === 0) return;
    if (!list.accounts.some((option) => option.scope === account)) {
      setView((prev) => ({ ...prev, account: ALL_ACCOUNTS }));
    }
  }, [account, list.accounts, setView]);

  // The reader walks to the next mail in the view it was opened from.
  useEffect(() => saveListContext(view), [view]);
  const scroller = useCallback(
    () =>
      root.current?.closest<HTMLElement>("[data-mail-scroll]") ??
      root.current?.closest<HTMLElement>("main") ??
      null,
    [],
  );
  useEffect(() => {
    const box = scroller();
    if (!box) return;
    const onScroll = () => saveListScroll(box.scrollTop);
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => box.removeEventListener("scroll", onScroll);
  }, [scroller]);
  const hasRows = !list.loading && emails.length > 0;
  useEffect(() => {
    if (!back || !hasRows) return;
    const box = scroller();
    if (box) box.scrollTop = back.scrollTop;
    const row = document.querySelector(`[${TRIAGE_ROW_ATTR}="${CSS.escape(back.emailId)}"]`);
    row?.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    clearListReturn();
    setBack(null);
  }, [back, hasRows, scroller]);

  const on: MatterHandlers = {
    move: (picks, to) => {
      actions.setError(null);
      if (isDemo) toast(t("keys.reason.demo"), "info");
      else mover.move(picks, to);
    },
    later: (email, key) => void actions.remind(email, key).then(settle),
    setRead: (picks, isRead) => void actions.setRead(picks, isRead),
    archive: (picks) =>
      void (flags.cleanup ? cleanup.act("archive", picks) : actions.archive(picks)),
    entriesFor: (email) => (flags.cleanup ? mailEntries(email, flags) : []),
    runEntry: (entry, email) => {
      if (entry.kind !== "sheet") void cleanup.runEntry(entry, [email]);
      else if (entry.id === "block_sender") setBlockId(email.id);
      else setUnsubscribe({ emailId: email.id });
    },
    isDemo,
    busy,
  };
  const sectionsOf = useMatterSections(on);
  const stateItems = useStateItems();

  // One state's list in groups; in a search, what was found, in its own order.
  const shown = search.trim() ? "all" : state;
  const piled = shown === "see" ? pileRows(emails) : { rows: emails, piles: [] };
  const groups = groupRows(shown, piled.rows, clock);
  // The keys walk the rows as they stand on the screen.
  const ordered = groups.flatMap((group) => group.rows);
  const hrefOf = (email: EmailListItem) =>
    `/email/${email.id}?markRead=false&queue=${readerQueue(filter)}`;

  const { cursorId } = useListTriage({
    active: keyboardTriage && !readerOpen,
    emails: ordered,
    setSelectedIds: setPickedIds,
    open: (email, intent) => router.push(hrefOf(email) + (intent ? `&focus=${intent}` : "")),
    archive: (email) => on.move([email], "done"),
    archiveBlockedReason: () => (isDemo ? t("keys.reason.demo") : null),
    laneBlockedReason: () => null,
    moveState: (email, to) => on.move([email], to),
    undo: () => {
      if (mover.notice) void mover.undo();
      else if (actions.archived) void actions.undoArchive();
      else void cleanup.undo();
    },
    canUndo: Boolean(mover.notice || actions.archived || cleanup.notice?.phase === "done"),
    undoBusy: mover.busy || busy,
    compose: () => setComposeOpen(true),
    focusSearch: () => openSearch(),
    extra: {
      later: (email) => on.later(email, QUICK_LATER),
      setRead: (email, isRead) => on.setRead([email], isRead),
      deleteMail: flags.cleanup ? (email) => void cleanup.act("trash", [email]) : undefined,
      spam: flags.cleanup && flags.spam ? (email) => void cleanup.act("spam", [email]) : undefined,
    },
  });

  const openSearch = () => {
    setSearching(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  };
  const picked = ordered.filter((email) => pickedIds.has(email.id));
  const context: RowsContext = {
    clock,
    selectedId: pane?.selectedId ?? cursorId,
    pickedIds,
    on,
    sectionsOf,
    onPick: (id) =>
      setPickedIds((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    onSheet: setSheet,
    hrefOf,
    named: shown === "all",
  };
  const stateNames = useMemo(
    () => ({
      mine: t(STATE_NAME_KEY.mine),
      waiting: t(STATE_NAME_KEY.waiting),
      see: t(STATE_NAME_KEY.see),
      done: t(STATE_NAME_KEY.done),
    }),
    [t],
  );
  const searchAccounts = useMemo(
    () => list.inboxes.flatMap((inbox) => inbox.label?.trim() || inbox.email || []),
    [list.inboxes],
  );

  const moreSections: MenuSection[] = [
    {
      id: "view",
      items: [
        {
          id: "all",
          label: t("state.name.all"),
          kind: "checkbox",
          checked: state === "all",
          onSelect: () => toState(state === "all" ? "mine" : "all"),
        },
      ],
    },
    {
      id: "filter",
      heading: t("mailV2.filter.label"),
      items: FILTERS.map(({ id, key }) => ({
        id,
        label: t(key),
        kind: "radio" as const,
        checked: filter === id,
        onSelect: () => change({ filter: id }),
      })),
    },
    ...(list.accounts.length > 1
      ? [
          {
            id: "accounts",
            heading: t("mailV2.accounts.label"),
            items: [
              { scope: ALL_ACCOUNTS, label: t("mailV2.accounts.all"), hint: undefined },
              ...list.accounts.map((option) => ({
                scope: option.scope,
                label: option.email ?? sourceGlyph(option.provider).name,
                hint: option.needsReconnect ? t("mailV2.accounts.needsReconnect") : undefined,
              })),
            ].map(({ scope, label, hint }) => ({
              id: scope,
              label,
              hint,
              kind: "radio" as const,
              checked: account === scope,
              onSelect: () => change({ account: scope }),
            })),
          },
        ]
      : []),
    {
      id: "tools",
      items: [
        ...(flags.cleanup
          ? [
              {
                id: "recent",
                label: t("mailClean.recent.title"),
                onSelect: () => setRecentOpen(true),
              },
            ]
          : []),
        {
          id: "sync",
          label: t(actions.busy === "sync" ? "common.syncing" : "common.syncNow"),
          disabled: busy || isDemo,
          onSelect: () => void actions.sync(),
        },
      ],
    },
  ];

  const narrowed = [
    ...(filter !== "none"
      ? [{ id: "filter", key: FILTERS.find((entry) => entry.id === filter)?.key }]
      : []),
  ];
  const scopedTo = list.accounts.find((option) => option.scope === account);

  let body: ReactNode;
  if (list.loading) {
    body = (
      <div role="status" aria-label={t("mailV2.loading")} className="ms-rows">
        {SKELETON_ROWS.map((id) => (
          <div key={id} className="ms-still">
            <span />
            <span>
              <i />
              <i />
              <i />
            </span>
          </div>
        ))}
      </div>
    );
  } else if (list.failed) {
    body = null;
  } else {
    body = (
      <>
        {ordered.length === 0 && piled.piles.length === 0 && list.sent.length === 0 && (
          <Empty view={view} counts={counts} onState={toState} onClear={clear} />
        )}
        {groups.map((group) => (
          <section key={group.id} aria-labelledby={group.heading ? `ms-${group.id}` : undefined}>
            {group.heading && (
              <h2 id={`ms-${group.id}`} className="ms-group">
                {t(group.heading.key, group.heading.vars)}
              </h2>
            )}
            <Rows rows={group.rows} context={context} />
          </section>
        ))}
        {list.sent.length > 0 && (
          <ul className="ms-rows">
            {list.sent.map((mail) => (
              <li key={mail.gmailId}>
                <SentRow
                  mail={mail}
                  clock={clock}
                  onMove={(to) => mover.move([{ id: mail.id, subject: mail.subject }], to)}
                />
              </li>
            ))}
          </ul>
        )}
        {piled.piles.map((pile) => (
          <Pile key={pile.id} id={pile.id} rows={pile.rows} context={context} />
        ))}
        {list.hasMore && (
          <LoadMore
            shown={emails.length}
            total={list.total}
            hasMore
            loading={list.loadingMore}
            onLoadMore={list.loadMore}
          />
        )}
        {shown === "mine" &&
          (["later", "unsorted"] as const).map(
            (side) =>
              (counts?.[side] ?? 0) > 0 && (
                <SideGroup
                  key={side}
                  state={side}
                  count={counts?.[side] ?? 0}
                  view={view}
                  context={context}
                  onAll={() => toState(side)}
                />
              ),
          )}
      </>
    );
  }

  return (
    <>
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
      <div ref={root} className="ms-mail" data-testid="states-mail">
        <header className="ms-head">
          <h1>{t("nav.mail")}</h1>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("mail.searchMail")}
            aria-expanded={searching}
            onClick={() => (searching && !search ? setSearching(false) : openSearch())}
          >
            <Icon icon={Icons.search} size={24} />
          </Button>
          <Menu
            label={t("mailV2.more.label")}
            variant="icon"
            align="end"
            scroll
            sections={moreSections}
          >
            <Icon icon={Icons.more} size={24} />
          </Menu>
          <button
            type="button"
            disabled={isDemo}
            onClick={() => setComposeOpen(true)}
            className="ms-new focus-ring"
          >
            <Icon icon={Icons.compose} size={20} />
            <span>{t("mail.compose")}</span>
          </button>
        </header>

        {searching && (
          <div className="ms-search">
            <MailSearchBar
              draft={draft}
              onDraft={setDraft}
              onSearch={runSearch}
              inputRef={searchRef}
              accounts={searchAccounts}
              onAsk={askAssistant}
              stateNames={stateNames}
            />
            {search && (
              <SearchChipRow
                query={search}
                onQuery={(query) => {
                  setDraft(query);
                  runSearch(query);
                }}
                accounts={searchAccounts.map((value) => ({ value, label: value }))}
                laneName={(lane) => laneName(lane.toUpperCase() as never)}
                stateNames={stateNames}
                ignored={list.searchIgnored}
              />
            )}
          </div>
        )}

        <div className="ms-bar-rail">
          {picked.length > 0 ? (
            <div
              role="toolbar"
              aria-label={t("mailV2.reader.actions")}
              className="ms-bar ms-picked"
            >
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("mailV2.bulk.clear")}
                onClick={() => setPickedIds(new Set())}
              >
                <Icon icon={Icons.close} size={20} />
              </Button>
              <p aria-live="polite">
                {t("mailV2.bulk.selected", { count: String(picked.length) })}
              </p>
              <Button variant="ghost" onClick={() => on.move(picked, "done")}>
                {t(STATE_NAME_KEY.done)}
              </Button>
              <Menu
                label={t("state.move")}
                variant="chip"
                align="end"
                sections={[stateItems(null, (to) => on.move(picked, to))]}
              />
              <Menu
                label={t("mailV2.more.label")}
                variant="icon"
                align="end"
                sections={[
                  {
                    id: "bulk",
                    items: [
                      {
                        id: "read",
                        label: t("mailV2.row.markRead"),
                        onSelect: () => on.setRead(picked, true),
                      },
                      {
                        id: "archive",
                        label: t("mailV2.row.archive"),
                        onSelect: () => on.archive(picked),
                      },
                      ...(flags.cleanup
                        ? [
                            {
                              id: "trash",
                              label: t("mailClean.entry.trash"),
                              destructive: true,
                              onSelect: () => void cleanup.act("trash", picked),
                            },
                          ]
                        : []),
                    ],
                  },
                ]}
              >
                <Icon icon={Icons.more} size={20} />
              </Menu>
            </div>
          ) : (
            <StateBar value={search ? null : state} counts={counts} onChange={toState} />
          )}
        </div>

        {(state === "all" || state === "later" || state === "unsorted") && !search && (
          <p className="ms-where">
            {t(STATE_NAME_KEY[state])}
            <button type="button" onClick={() => toState("mine")} className="focus-ring">
              {t("state.backToMine")}
            </button>
          </p>
        )}
        {(narrowed.length > 0 || scopedTo) && (
          <p className="ms-where">
            {[
              ...narrowed.map((entry) => t(entry.key ?? "")),
              ...(scopedTo ? [scopedTo.email ?? sourceGlyph(scopedTo.provider).name] : []),
            ].join(" · ")}
            <button type="button" onClick={clear} className="focus-ring">
              {t("mailV2.clearFilters")}
            </button>
          </p>
        )}
        {isDemo && (
          <p className="ms-where">
            {t(list.needsConnection ? "mailV2.noSource" : "mailV2.demo")}
            <Link href="/settings/accounts" className="focus-ring">
              {t("mailV2.demo.connect")}
            </Link>
          </p>
        )}
        {(actions.error || list.failed) && (
          <p role="alert" className="ms-where" data-wrong="">
            {actions.error ?? t("state.error")}
            <button
              type="button"
              onClick={actions.error ? () => actions.setError(null) : list.retry}
              className="focus-ring"
            >
              {t(actions.error ? "mailV2.dismiss" : "mailV2.retry")}
            </button>
          </p>
        )}

        <div aria-busy={list.loading}>{body}</div>
      </div>

      {mover.notice ? (
        <UndoBar
          title={t(STATE_MOVED_KEY[mover.notice.state])}
          detail={
            mover.notice.subject ??
            (mover.notice.count > 1
              ? t("state.row.matters", { count: String(mover.notice.count) })
              : undefined)
          }
          undoLabel={t("state.undo")}
          busy={mover.busy}
          onUndo={() => void mover.undo()}
          onDismiss={mover.dismiss}
          onHold={mover.hold}
        />
      ) : (
        <MailNotices
          actions={actions}
          undoLabel={t("state.undo")}
          reader={null}
          cleanup={flags.cleanup ? cleanup : null}
        />
      )}
      <MatterSheet
        email={sheet}
        sections={sheet ? sectionsOf(sheet) : []}
        onClose={() => setSheet(null)}
      />
      {flags.cleanup && (
        <RecentlyCleaned
          open={recentOpen}
          onClose={() => setRecentOpen(false)}
          onRestored={settle}
        />
      )}
      {flags.senderBlock && (
        <BlockSenderSheet emailId={blockId} onClose={() => setBlockId(null)} onBlocked={settle} />
      )}
      {flags.unsubscribe && (
        <UnsubscribeSheet
          target={unsubscribe}
          onClose={() => setUnsubscribe(null)}
          onDone={(result) => {
            setUnsubscribe(null);
            const message = unsubscribeToast(result);
            toast(
              joinToastParts(
                message.parts.map((part) => t(part.key, part.vars)),
                locale,
              ),
              message.tone,
            );
            settle();
          }}
        />
      )}
    </>
  );
}

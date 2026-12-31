"use client";

/**
 * Mail v2 header (productization plan §1, P5): the lane control is the primary
 * filter; the account facet, the legacy filters and "Show silenced" are
 * secondary menus. Presentation only — the view state lives in mail-v2.tsx.
 *
 * A phone on its side (under 500px tall, from 600px wide; the phone-landscape
 * variant in globals.css) gets one 52px row instead: the title, the lane as a
 * select with its counts, and a search button that opens the field in the
 * row. The account and filter menus and Sync move into More there, so
 * nothing the taller header offers is lost.
 *
 * Below 600px (mobile redesign PR3, MB1) the lane control is a row of chips
 * under the header instead (lane-chips.tsx): all five lanes and All, each
 * with its count, scrolling sideways with a fade at the edge.
 *
 * MAIL_CLEANUP (mail-cleanup-actions PR3): on the INFO and SILENT lanes a
 * "Clean up…" chip sits with the lane's other controls — beside the account
 * and filter menus, outside the scrolling chip track, 44px on a phone — and in
 * More, with "Recently cleaned". Absent while the flag is off.
 */

import type { EmailLaneCounts, LiveTier } from "@klorn/contract";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useViewName } from "../../../components/mail/use-view-name";
import Button from "../../../components/ui/button";
import { LANE_INK_CLASS, useLaneName } from "../../../components/ui/lane-chip";
import { Menu, type MenuSection } from "../../../components/ui/menu";
import { type Segment, SegmentedControl } from "../../../components/ui/segmented-control";
import { SourceBadge } from "../../../components/ui/source-badge";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { sourceGlyph } from "../../../lib/source-provider";
import { useMailSubscriptionsAvailable } from "../../../lib/use-mail-subscriptions";
import { useMediaQuery } from "../../../lib/use-media-query";
import { ComposeIcon, MoreIcon, SearchIcon, SyncIcon } from "./icons";
import { LaneChips } from "./lane-chips";
import {
  type AccountOption,
  ALL_ACCOUNTS,
  DEFAULT_LANE,
  type LaneView,
  type ListView,
  laneSegments,
  SECONDARY_FILTERS,
  type SecondaryFilter,
  type ViewTally,
} from "./model";
import { useLowHead } from "./use-low-head";

export const LANE_DOT: Record<LiveTier, string> = {
  PUSH: "bg-tier-push-ink",
  MEETING: "bg-tier-meeting-ink",
  QUEUE: "bg-tier-queue-ink",
  INFO: "bg-tier-info-ink",
  SILENT: "bg-tier-silent-ink",
};

/** Same query as the phone-landscape variant in globals.css. */
export const PHONE_LANDSCAPE_QUERY =
  "(orientation: landscape) and (max-height: 499px) and (min-width: 37.5rem)";

const FILTER_LABEL_KEYS: Record<SecondaryFilter, string> = {
  none: "mailV2.filter.none",
  "reply-needed": "mail.filterReplyNeeded",
  unread: "mail.filterUnread",
  attachments: "mail.filterAttachments",
  threads: "mail.filterThreads",
};

interface MailHeaderProps {
  view: ListView;
  onChange: (patch: Partial<ListView>) => void;
  searchDraft: string;
  onSearchDraft: (value: string) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  counts: EmailLaneCounts | null;
  /** The numbers under the lane control; null while the list is loading. */
  tally: ViewTally | null;
  /** The list shows one row per conversation, so the total counts conversations, not mails. */
  tallyConversations?: boolean;
  accounts: readonly AccountOption[];
  isDemo: boolean;
  /** Recruiting intake: shown only when a loaded row carries a candidate, as Mail v1 does. */
  hasCandidates: boolean;
  syncing: boolean;
  onCompose: () => void;
  onSync: () => void;
  onReanalyze: () => void;
  /** The list column of the split view (280–440px): smaller title, stacked controls. */
  compact?: boolean;
  /** MAIL_CLEANUP (PR3); absent while the flag is off. */
  cleanup?: HeaderCleanup | null;
  /**
   * MAIL_V3 (mail.md §7.2): the lane switcher in place of the chips / the
   * segmented control, More's extra entries (conversation view, Sync), and
   * Sync out of the header row. Absent while the flag is off.
   */
  v3?: HeaderV3 | null;
  /** PEOPLE_HOME's mail table: one line, with the filters and the account in More. */
  table?: boolean;
}

export interface HeaderV3 {
  laneControl: ReactNode;
  moreSection: MenuSection;
  /**
   * W7 (mail.md §7.5): the operator search field (components/mail/search-bar)
   * in place of the plain one. Absent = the plain field, as before.
   */
  search?: ReactNode;
}

export interface HeaderCleanup {
  /** The lane in view is INFO or SILENT. */
  canCleanLane: boolean;
  onCleanLane: () => void;
  onRecent: () => void;
}

export function MailHeader(props: MailHeaderProps) {
  const { view, onChange, counts, accounts, isDemo } = props;
  const compact = props.compact === true;
  const table = props.table === true;
  const { t, locale } = useT();
  const laneName = useLaneName();
  const viewName = useViewName();
  const threads = view.filter === "threads";
  const subscriptionsAvailable = useMailSubscriptionsAvailable();
  const number = new Intl.NumberFormat(locale);
  const landscape = useMediaQuery(PHONE_LANDSCAPE_QUERY);
  const head = useRef<HTMLElement>(null);
  const glass = useAuth().user?.liquidGlass === true && !table && !landscape;
  const { low, openSearch, props: lowProps } = useLowHead(head, glass);
  // Phone landscape only: the search field opens in the header row.
  const [searchOpen, setSearchOpen] = useState(() => view.search !== "");
  const { searchRef } = props;
  useEffect(() => {
    if (searchOpen && landscape) searchRef.current?.focus();
  }, [searchOpen, landscape, searchRef]);

  const segments = laneSegments(view.lane).map((lane): Segment<LaneView> => {
    if (lane === "ALL") return { id: lane, label: t("mailV2.lane.all") };
    const name = laneName(lane);
    // Null while the counts are unknown: no number, never a made-up zero.
    const total = counts?.[lane].total ?? null;
    const unread = counts?.[lane].unread ?? 0;
    const spoken =
      total === null ? name : t("mailV2.list.laneCount", { lane: name, count: String(total) });
    const withUnread =
      unread > 0
        ? `${spoken}, ${t("mailV2.list.laneUnread", { lane: name, count: String(unread) })}`
        : spoken;
    return {
      id: lane,
      label: name,
      leading: <span aria-hidden="true" className={`size-1.5 rounded-full ${LANE_DOT[lane]}`} />,
      // Same meaning as the tally under the control and the list itself: the
      // mail in the lane. Unread rides along in the spoken name and the title.
      count: total ?? undefined,
      checkedClass: LANE_INK_CLASS[lane],
      ariaLabel: withUnread,
      title: withUnread,
    };
  });

  const current = accounts.find((account) => account.scope === view.account) ?? null;
  const accountName = (account: AccountOption) =>
    account.email ?? sourceGlyph(account.provider).name;
  const accountSections: MenuSection[] = [
    {
      id: "accounts",
      items: [
        {
          id: ALL_ACCOUNTS,
          label: t("mailV2.accounts.all"),
          kind: "radio",
          checked: view.account === ALL_ACCOUNTS,
          onSelect: () => onChange({ account: ALL_ACCOUNTS }),
        },
        ...accounts.map((account) => ({
          id: account.scope,
          label: accountName(account),
          leading: <SourceBadge provider={account.provider} />,
          hint: account.needsReconnect ? t("mailV2.accounts.needsReconnect") : undefined,
          kind: "radio" as const,
          checked: view.account === account.scope,
          onSelect: () => onChange({ account: account.scope }),
        })),
      ],
    },
  ];

  const filterSections: MenuSection[] = [
    {
      id: "filter",
      items: SECONDARY_FILTERS.map((filter) => ({
        id: filter,
        label: t(FILTER_LABEL_KEYS[filter]),
        kind: "radio" as const,
        checked: view.filter === filter,
        onSelect: () => onChange({ filter }),
      })),
    },
  ];

  // Phone landscape: the header's second row is gone, so More carries the
  // account and filter choices and Sync.
  const landscapeSections: MenuSection[] =
    landscape || table
      ? [
          ...(accounts.length > 1
            ? [
                {
                  ...accountSections[0],
                  id: "landscape-accounts",
                  heading: t("mailV2.accounts.label"),
                },
              ]
            : []),
          { ...filterSections[0], id: "landscape-filter", heading: t("mailV2.filter.label") },
          // The v3 section below has its own Sync.
          ...(table
            ? []
            : [
                {
                  id: "landscape-sync",
                  items: [
                    {
                      id: "sync",
                      label: props.syncing ? t("common.syncing") : t("common.syncNow"),
                      disabled: props.syncing || isDemo,
                      onSelect: props.onSync,
                    },
                  ],
                },
              ]),
        ]
      : [];

  const silenced = view.lane === "SILENT";
  const { cleanup } = props;
  const cleanLane = cleanup?.canCleanLane === true && !threads && !isDemo;
  const cleanupItems = cleanup
    ? [
        ...(cleanLane
          ? [{ id: "clean-lane", label: t("mailClean.laneAction"), onSelect: cleanup.onCleanLane }]
          : []),
        { id: "recently-cleaned", label: t("mailClean.recent.title"), onSelect: cleanup.onRecent },
      ]
    : [];
  const moreSections: MenuSection[] = [
    ...landscapeSections,
    {
      id: "lanes",
      items: [
        {
          id: "silenced",
          label: t("mailV2.more.showSilenced"),
          kind: "checkbox",
          checked: silenced,
          disabled: threads,
          onSelect: () => onChange({ lane: silenced ? DEFAULT_LANE : "SILENT" }),
        },
      ],
    },
    {
      id: "tools",
      items: [
        ...(props.hasCandidates
          ? [{ id: "candidates", label: t("mail.filterCandidates"), href: "/email/candidates" }]
          : []),
        // Only once the list has loaded: absent while BULK_UNSUBSCRIBE_ENABLED is off.
        ...(subscriptionsAvailable
          ? [
              {
                id: "subscriptions",
                label: t("mailSubscriptions.entry"),
                href: "/email/subscriptions",
              },
            ]
          : []),
        {
          id: "reanalyze",
          label: t("mailV2.more.reanalyze"),
          disabled: isDemo,
          onSelect: props.onReanalyze,
        },
      ],
    },
    ...(cleanupItems.length > 0 ? [{ id: "cleanup", items: cleanupItems }] : []),
    ...(props.v3 ? [props.v3.moreSection] : []),
  ];

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onChange({ search: props.searchDraft.trim() });
  };
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    // Escape leaves the field; a second Escape (now empty) is the list's own.
    event.preventDefault();
    props.onSearchDraft("");
    onChange({ search: "" });
    setSearchOpen(false);
    event.currentTarget.blur();
  };
  const laneOptionLabel = (segment: Segment<LaneView>) =>
    segment.count === undefined
      ? segment.label
      : `${segment.label} · ${number.format(segment.count)}`;

  const more = (
    <Menu
      label={t("mailV2.more.label")}
      variant="icon"
      align="end"
      scroll={landscape || table}
      sections={moreSections}
    >
      <MoreIcon />
    </Menu>
  );
  if (table && props.v3) {
    const narrowed = view.filter !== "none" || view.account !== ALL_ACCOUNTS;
    return (
      <header className="ph-mail-head" data-float="head">
        <h1 className="sr-only">{t("nav.mail")}</h1>
        <div className="min-w-0 flex-1">{props.v3.laneControl}</div>
        {narrowed && (
          <Button
            variant="chip"
            onClick={() => onChange({ filter: "none", account: ALL_ACCOUNTS })}
            aria-label={`${t("mailV2.clearFilters")}: ${viewName(view, true)}`}
          >
            <span className="max-w-48 truncate">{viewName(view, true)}</span>
            <span aria-hidden="true">×</span>
          </Button>
        )}
        <div className="ph-mail-search" data-used={props.searchDraft || view.search || undefined}>
          {props.v3.search}
        </div>
        {more}
        <Button
          variant="link"
          className="ph-mail-new"
          data-new=""
          onClick={props.onCompose}
          disabled={isDemo}
        >
          {t("mail.compose")}
        </Button>
      </header>
    );
  }

  return (
    <header ref={head} className="flex flex-col gap-2" data-float="head" {...lowProps}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-3 phone-landscape:h-13 phone-landscape:flex-nowrap">
        <h1
          className={`mr-auto shrink-0 text-ink phone-landscape:mr-0 phone-landscape:text-role-title ${
            compact ? "text-role-title" : "text-role-page"
          } ${searchOpen ? "phone-landscape:hidden" : ""}`}
        >
          {t("nav.mail")}
          {low && ` · ${viewName(view, Boolean(props.v3))}`}
        </h1>
        {glass && (
          <span data-when-low="">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("mail.searchMail")}
              onClick={openSearch}
              className={view.search ? "text-accent-deep" : ""}
            >
              <SearchIcon />
            </Button>
          </span>
        )}
        {!searchOpen && (
          <select
            aria-label={t("mailV2.lanes.label")}
            value={view.lane}
            onChange={(event) => onChange({ lane: event.target.value as LaneView })}
            disabled={threads}
            className="focus-ring mr-auto hidden h-11 min-w-0 max-w-48 truncate rounded-control border border-line-strong bg-surface-panel px-3 text-role-label text-ink disabled:opacity-50 phone-landscape:block"
          >
            {segments.map((segment) => (
              <option key={segment.id} value={segment.id}>
                {laneOptionLabel(segment)}
              </option>
            ))}
          </select>
        )}
        <span className="hidden phone-landscape:contents">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("mail.searchMail")}
            aria-expanded={searchOpen}
            onClick={() => setSearchOpen((open) => !open)}
            className="size-11"
          >
            <SearchIcon />
          </Button>
        </span>
        {props.v3?.search ? (
          <div
            data-when-whole=""
            className={`relative max-md:order-last max-md:basis-full ${compact ? "order-last basis-full" : "md:w-80"} ${
              searchOpen
                ? "phone-landscape:order-none! phone-landscape:min-w-0 phone-landscape:flex-1 phone-landscape:basis-auto!"
                : "phone-landscape:hidden"
            }`}
          >
            {props.v3.search}
          </div>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: <search> is not yet in the JSX types this repo targets; role="search" names the same landmark
          <form
            role="search"
            data-when-whole=""
            onSubmit={submitSearch}
            className={`relative max-md:order-last max-md:basis-full ${compact ? "order-last basis-full" : "md:w-72"} ${
              searchOpen
                ? "phone-landscape:order-none! phone-landscape:min-w-0 phone-landscape:flex-1 phone-landscape:basis-auto!"
                : "phone-landscape:hidden"
            }`}
          >
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-muted" />
            <input
              ref={props.searchRef}
              type="search"
              value={props.searchDraft}
              onChange={(event) => {
                props.onSearchDraft(event.target.value);
                if (event.target.value === "") onChange({ search: "" });
              }}
              onKeyDown={onSearchKeyDown}
              placeholder={t("mail.searchMail")}
              aria-label={t("mail.searchMail")}
              className="focus-ring h-9 w-full rounded-control border border-line-strong bg-surface-panel pl-9 pr-3 text-role-meta text-ink placeholder:text-ink-muted pointer-coarse:h-11 pointer-coarse:text-field"
            />
          </form>
        )}
        {!compact && (
          <Button
            variant="primary"
            size="sm"
            icon={<ComposeIcon />}
            data-new=""
            onClick={props.onCompose}
            disabled={isDemo}
            className="max-md:hidden"
          >
            {t("mail.compose")}
          </Button>
        )}
        <Button
          variant="primary"
          size="icon"
          data-new=""
          aria-label={t("mail.compose")}
          onClick={props.onCompose}
          disabled={isDemo}
          className={compact ? "" : "md:hidden"}
        >
          <ComposeIcon />
        </Button>
        {!props.v3 && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={props.syncing ? t("common.syncing") : t("common.syncNow")}
            title={t("common.syncNow")}
            onClick={props.onSync}
            disabled={props.syncing || isDemo}
            className="phone-landscape:hidden"
          >
            <SyncIcon spinning={props.syncing} />
          </Button>
        )}
        {more}
      </div>

      <div
        data-when-whole=""
        className={`flex items-center gap-2 max-md:flex-col max-md:items-stretch max-md:gap-0 phone-landscape:hidden ${compact ? "flex-col items-stretch" : ""}`}
      >
        {props.v3 ? (
          <div className="min-w-0 flex-1">{props.v3.laneControl}</div>
        ) : (
          <>
            <LaneChips
              value={view.lane}
              counts={counts}
              onChange={(lane) => onChange({ lane })}
              disabled={threads}
              className="rail:hidden"
            />
            <SegmentedControl
              ariaLabel={t("mailV2.lanes.label")}
              segments={segments}
              // Threads are not a lane view, so no segment claims to be the current one.
              value={threads ? null : view.lane}
              onChange={(lane) => onChange({ lane })}
              disabled={threads}
              className="flex-1 max-rail:hidden max-md:-mx-4 max-md:scroll-px-4 max-md:px-4"
            />
          </>
        )}
        <div className={`flex items-center gap-2 ${compact ? "justify-end" : ""}`}>
          {cleanLane && cleanup && (
            <Button
              variant="chip"
              onClick={cleanup.onCleanLane}
              className="max-rail:min-h-11 max-rail:px-3.5"
            >
              {t("mailClean.laneAction")}
            </Button>
          )}
          {accounts.length > 1 && (
            <Menu
              label={t("mailV2.accounts.label")}
              sections={accountSections}
              active={view.account !== ALL_ACCOUNTS}
              disabled={threads}
              align="end-from-md"
            >
              <AccountChip account={current} fallback={t("mailV2.accounts.all")} />
            </Menu>
          )}
          <Menu
            label={t("mailV2.filter.label")}
            sections={filterSections}
            active={view.filter !== "none"}
            align="end-from-md"
          >
            {view.filter === "none" ? t("mailV2.filter.label") : t(FILTER_LABEL_KEYS[view.filter])}
          </Menu>
        </div>
      </div>
      {threads && <p className="text-role-caption text-ink-muted">{t("mailV2.threads.note")}</p>}
      {!threads && props.tally && (
        <p
          data-when-whole=""
          className="px-1 text-role-caption tabular-nums text-ink-muted phone-landscape:hidden"
        >
          <span className="font-medium text-ink-soft">{viewName(view, Boolean(props.v3))}</span>
          {" · "}
          {props.tally.total === 1
            ? t(`mailV2.list.tally.${props.tallyConversations ? "oneConversation" : "one"}`)
            : t(`mailV2.list.tally.${props.tallyConversations ? "manyConversations" : "many"}`, {
                count: number.format(props.tally.total),
              })}
          {props.tally.unread !== null && props.tally.unread > 0 && (
            <>
              {" · "}
              {t("mailV2.list.tally.unread", { count: number.format(props.tally.unread) })}
            </>
          )}
        </p>
      )}
    </header>
  );
}

function AccountChip({ account, fallback }: { account: AccountOption | null; fallback: string }) {
  if (!account) return <>{fallback}</>;
  return (
    <>
      <SourceBadge provider={account.provider} />
      <span className="truncate">{account.email ?? sourceGlyph(account.provider).name}</span>
    </>
  );
}

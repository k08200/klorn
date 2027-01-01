"use client";

/**
 * Mail search (MAIL_V3, mail.md §7.5 / §12 W7): one field that understands
 * the API's operators (from:, to:, has:attachment, is:unread, before: /
 * after:, lane:, account:), suggestions while typing, and — once a search is
 * applied — a chip row that edits the same query (search-model.ts).
 *
 * The field is an ARIA combobox (WAI-ARIA 1.2 list autocomplete): focus stays
 * in the input, ↓/↑ move the active suggestion (aria-activedescendant),
 * Enter takes it (or searches), Escape closes the list and then clears. The
 * list ends with "Ask Klorn: …" when the Assistant panel can take it (handed
 * over, never sent). Ctrl/⌘+F and `/` focus the field (lib/hotkeys
 * `mail.search`), and a second Ctrl/⌘+F from inside it is the browser's
 * own find again.
 */

import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { useT } from "../../lib/i18n";
import { MAIL_STATES } from "../../lib/mail-state";
import { Icon, Icons } from "../icons";
import { Menu, type MenuSection } from "../ui/menu";
import {
  DATE_PRESETS,
  moveSuggestion,
  parseRecent,
  pushRecent,
  RECENT_SEARCHES_KEY,
  SEARCH_LANES,
  SEARCH_MAX_CHARS,
  type SearchSuggestion,
  type StateNames,
  searchChips,
  searchedState,
  searchSuggestions,
  setFlag,
  setOperator,
  setSearchedState,
} from "./search-model";

export interface MailSearchBarProps {
  draft: string;
  onDraft: (value: string) => void;
  /** Run a search ("" clears it). */
  onSearch: (query: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** account: values the user has (labels or addresses). */
  accounts: readonly string[];
  /** Hand the text to the Assistant; null hides the row. */
  onAsk: ((text: string) => void) | null;
  /** With the four states: search by them, never by lane. */
  stateNames?: StateNames;
  className?: string;
}

function useRecentSearches(): [string[], (query: string) => void] {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    try {
      setRecent(parseRecent(window.localStorage.getItem(RECENT_SEARCHES_KEY)));
    } catch {
      // Storage blocked: no recent searches.
    }
  }, []);
  const remember = (query: string) =>
    setRecent((prev) => {
      const next = pushRecent(prev, query);
      try {
        window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
      } catch {
        // Storage blocked: kept for this page view only.
      }
      return next;
    });
  return [recent, remember];
}

export function MailSearchBar(props: MailSearchBarProps) {
  const { draft, onDraft, onSearch, inputRef, onAsk } = props;
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [recent, remember] = useRecentSearches();
  const listId = useId();
  const optionId = useId();

  const suggestions = useMemo(
    () =>
      searchSuggestions(draft, { accounts: props.accounts, recent, stateNames: props.stateNames }),
    [draft, props.accounts, recent, props.stateNames],
  );
  const askText = draft.trim();
  const rows: Array<SearchSuggestion | { id: "ask"; kind: "ask" }> = [
    ...suggestions,
    ...(onAsk && askText ? [{ id: "ask" as const, kind: "ask" as const }] : []),
  ];
  const expanded = open && rows.length > 0;
  const current = expanded && active >= 0 ? rows[active] : undefined;

  const run = (query: string) => {
    const clean = query.trim().slice(0, SEARCH_MAX_CHARS);
    if (clean) remember(clean);
    onDraft(clean);
    onSearch(clean);
    setOpen(false);
    setActive(-1);
  };

  const choose = (row: (typeof rows)[number]) => {
    if (row.kind === "ask") {
      setOpen(false);
      onAsk?.(askText);
      return;
    }
    if (row.submit) {
      run(row.next);
      return;
    }
    onDraft(row.next);
    setActive(-1);
    setOpen(true);
    inputRef.current?.focus();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (current) choose(current);
    else run(draft);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (rows.length === 0) return;
      event.preventDefault();
      setOpen(true);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((prev) => moveSuggestion(prev, step, rows.length));
      return;
    }
    if (event.key === "Escape") {
      // Escape closes the list first; then it clears and leaves the field.
      event.preventDefault();
      if (expanded) {
        setOpen(false);
        setActive(-1);
        return;
      }
      onDraft("");
      onSearch("");
      event.currentTarget.blur();
      return;
    }
    if (event.key === "Tab") setOpen(false);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: <search> is not yet in the JSX types this repo targets; role="search" names the same landmark
    <form role="search" onSubmit={onSubmit} className={`relative ${props.className ?? ""}`}>
      <Icon
        icon={Icons.search}
        size={16}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
      />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={current ? `${optionId}-${active}` : undefined}
        aria-label={t("mail.searchMail")}
        placeholder={t("mailV3.search.placeholder")}
        maxLength={SEARCH_MAX_CHARS}
        value={draft}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          onDraft(event.target.value);
          setOpen(true);
          setActive(-1);
          if (event.target.value === "") onSearch("");
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className="focus-ring h-control w-full rounded-control border border-hairline-control bg-surface-panel pl-9 pr-3 text-role-meta text-ink placeholder:text-ink-3 pointer-coarse:h-11 pointer-coarse:text-field"
      />
      <div
        id={listId}
        role="listbox"
        aria-label={t("mailV3.search.suggestions")}
        hidden={!expanded}
        className="absolute inset-x-0 top-full z-40 mt-1 max-h-80 overflow-y-auto rounded-control border border-hairline-control bg-surface-elevated p-1 shadow-menu"
      >
        {rows.map((row, index) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input owns the keyboard (aria-activedescendant); options are pointer targets
          <div
            key={row.id}
            id={`${optionId}-${index}`}
            role="option"
            aria-selected={index === active}
            tabIndex={-1}
            // Keep focus in the input: a press on an option must not blur it first.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(row)}
            className={`flex min-h-row-list cursor-pointer items-center gap-2 rounded-chip px-2 text-role-body text-ink ${
              index === active ? "bg-hover" : "hover:bg-hover"
            } ${row.kind === "ask" ? "mt-1 border-t border-hairline pt-1" : ""}`}
          >
            {row.kind === "ask" ? (
              <>
                <Icon icon={Icons.assistant} size={16} className="shrink-0 text-nav-assistant" />
                <span className="truncate">{t("mailV3.search.ask", { query: askText })}</span>
              </>
            ) : (
              <>
                <span className="truncate font-mono text-role-meta">{row.label}</span>
                {row.kind === "recent" ? (
                  <span className="ml-auto shrink-0 text-role-caption text-ink-3">
                    {t("mailV3.search.recent")}
                  </span>
                ) : (
                  row.hintKey && (
                    <span className="ml-auto shrink-0 truncate text-role-caption text-ink-3">
                      {t(row.hintKey)}
                    </span>
                  )
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </form>
  );
}

export interface SearchChipRowProps {
  /** The applied query. */
  query: string;
  onQuery: (query: string) => void;
  accounts: ReadonlyArray<{ value: string; label: string }>;
  laneName: (lane: (typeof SEARCH_LANES)[number]) => string;
  stateNames?: StateNames;
  /** Operators the server did not understand (`searchIgnored`). */
  ignored: readonly string[];
}

/**
 * The chips above the results (§7.5): each reads its state from the query and
 * rewrites it, so typing `has:attachment` lights the chip and pressing the
 * chip types it.
 */
export function SearchChipRow(props: SearchChipRowProps) {
  const { query, onQuery, accounts, laneName, stateNames, ignored } = props;
  const { t } = useT();
  const chips = searchChips(query);
  const any = t("mailV3.search.any");

  const accountSection: MenuSection = {
    id: "account",
    items: [
      {
        id: "any",
        label: any,
        kind: "radio",
        checked: chips.account === null,
        onSelect: () => onQuery(setOperator(query, "account", null)),
      },
      ...accounts.map((account) => ({
        id: account.value,
        label: account.label,
        kind: "radio" as const,
        checked: chips.account?.toLowerCase() === account.value.toLowerCase(),
        onSelect: () => onQuery(setOperator(query, "account", account.value)),
      })),
    ],
  };
  const state = stateNames ? searchedState(query, stateNames) : null;
  const named = stateNames ? state && stateNames[state] : chips.lane && laneName(chips.lane);
  const choices = stateNames
    ? MAIL_STATES.map((id) => ({
        id,
        label: stateNames[id],
        checked: state === id,
        next: setSearchedState(query, stateNames[id]),
      }))
    : SEARCH_LANES.map((id) => ({
        id,
        label: laneName(id),
        checked: chips.lane === id,
        next: setOperator(query, "lane", id),
      }));
  const laneSection: MenuSection = {
    id: "lane",
    items: [
      {
        id: "any",
        label: any,
        kind: "radio",
        checked: !named,
        onSelect: () =>
          onQuery(stateNames ? setSearchedState(query, null) : setOperator(query, "lane", null)),
      },
      ...choices.map(({ next, ...choice }) => ({
        ...choice,
        kind: "radio" as const,
        onSelect: () => onQuery(next),
      })),
    ],
  };
  const dateSection: MenuSection = {
    id: "date",
    items: [
      {
        id: "any",
        label: any,
        kind: "radio",
        checked: chips.date === null,
        onSelect: () => onQuery(setOperator(query, "newer_than", null)),
      },
      ...DATE_PRESETS.map((preset) => ({
        id: preset.value,
        label: t(preset.labelKey),
        kind: "radio" as const,
        checked: chips.date === preset.value,
        onSelect: () => onQuery(setOperator(query, "newer_than", preset.value)),
      })),
    ],
  };
  const datePreset = DATE_PRESETS.find((preset) => preset.value === chips.date);
  const accountLabel =
    accounts.find((account) => account.value.toLowerCase() === chips.account?.toLowerCase())
      ?.label ?? chips.account;

  const toggleClass = (on: boolean) =>
    `focus-ring inline-flex h-7 shrink-0 items-center rounded-chip border px-2.5 text-role-label pointer-coarse:min-h-11 ${
      on
        ? "border-accent-line bg-selected-strong font-medium text-ink"
        : "border-hairline-control text-ink-2 hover:bg-hover"
    }`;

  return (
    <div className="flex flex-col gap-1.5">
      <fieldset
        aria-label={t("mailV3.search.filters")}
        className="flex flex-wrap items-center gap-1.5"
      >
        {accounts.length > 1 && (
          <Menu
            label={t("mailV3.search.chip.account")}
            sections={[accountSection]}
            active={chips.account !== null}
          >
            {chips.account ? accountLabel : t("mailV3.search.chip.account")}
          </Menu>
        )}
        <Menu label={t("mailV3.search.chip.lane")} sections={[laneSection]} active={Boolean(named)}>
          {named || t("mailV3.search.chip.lane")}
        </Menu>
        <button
          type="button"
          aria-pressed={chips.hasAttachment}
          onClick={() => onQuery(setFlag(query, "has:attachment", !chips.hasAttachment))}
          className={toggleClass(chips.hasAttachment)}
        >
          {t("mailV3.search.chip.attachment")}
        </button>
        <button
          type="button"
          aria-pressed={chips.unread}
          onClick={() => onQuery(setFlag(query, "is:unread", !chips.unread))}
          className={toggleClass(chips.unread)}
        >
          {t("mailV3.search.chip.unread")}
        </button>
        <Menu
          label={t("mailV3.search.chip.date")}
          sections={[dateSection]}
          active={chips.date !== null}
        >
          {datePreset
            ? t(datePreset.labelKey)
            : chips.date
              ? chips.date
              : t("mailV3.search.chip.date")}
        </Menu>
      </fieldset>
      {ignored.length > 0 && (
        <p className="text-role-caption text-state-warn-ink">
          {t("mailV3.search.ignored", { operators: ignored.join(" ") })}
        </p>
      )}
      <p className="text-role-caption text-ink-3">{t("mailV3.search.scope")}</p>
    </div>
  );
}

export default MailSearchBar;

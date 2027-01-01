"use client";

import { useRouter } from "next/navigation";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { askAssistant } from "../../lib/assistant-ask";
import { useAuth } from "../../lib/auth";
import { trapTab } from "../../lib/focusable";
import { hotkeyCaps, hotkeyRegistry, liveHotkeys } from "../../lib/hotkeys";
import { useT } from "../../lib/i18n";
import {
  flattenSections,
  moveActive,
  type PaletteAction,
  type PaletteEntry,
  paletteSections,
} from "../../lib/palette";
import { isApplePlatform } from "../../lib/platform";
import { stateWordsOn } from "../../lib/state-words";
import { useHotkeys, useKeyboardTriage } from "../../lib/use-hotkeys";
import { useMailSubscriptionsAvailable } from "../../lib/use-mail-subscriptions";
import { useToast } from "../toast";

const GROUP_LABEL_KEY: Record<PaletteEntry["group"], string> = {
  go: "shellV3.palette.group.go",
  actions: "shellV3.palette.group.actions",
  settings: "shellV3.palette.group.settings",
  search: "shellV3.palette.group.search",
  ask: "shellV3.palette.group.ask",
};

/**
 * The SHELL_V3 command palette frame (shell-ia.md §2.3, D8): Ctrl/⌘+K opens
 * one box for going places, the current screen's actions, Settings sections
 * and "Ask Klorn: …". Rows come from lib/palette sources; this component only
 * ranks, renders and runs them — later tracks add sources, not code here.
 *
 * ARIA combobox with a grouped listbox: focus stays in the input, ↑/↓ move
 * the active option (aria-activedescendant), Enter runs it, Esc closes and
 * returns focus. The result count is announced politely.
 */
export default function CommandPaletteV3() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const listboxId = useId();
  const optionPrefix = useId();
  const router = useRouter();
  const triage = useKeyboardTriage();
  const { user } = useAuth();
  const { t } = useT();
  const { toast } = useToast();
  const subscriptionsAvailable = useMailSubscriptionsAvailable(open && !!user);

  useHotkeys(
    "global",
    {
      "palette.toggle": {
        run: () => {
          setOpen((prev) => !prev);
          setQuery("");
          setActive(0);
        },
      },
    },
    true,
  );

  // The current screen's actions, read from the hotkey table while open
  // (handlers mount and unmount with pages). Each runs after the palette has
  // closed and handed focus back.
  const isMac = isApplePlatform();
  const actions: PaletteAction[] = open
    ? liveHotkeys({
        triage,
        scopes: hotkeyRegistry.activeScopes(),
        unifiedHome: user?.unifiedHome === true,
        states: stateWordsOn(),
      })
        .filter(({ def }) => def.palette)
        .map(({ def, handler }) => ({
          id: def.id,
          label: t(def.labelKey),
          // An action with no key of its own (Ask about this) shows none.
          sublabel: def.keys[0] ? hotkeyCaps(def.keys[0], isMac).join(" ") : undefined,
          run: () => {
            const reason = handler.disabledReason?.() ?? null;
            if (reason) toast(reason, "info");
            else handler.run();
          },
        }))
    : [];

  const sections = open ? paletteSections({ query, t, user, actions, subscriptionsAvailable }) : [];
  const flat = flattenSections(sections);
  const indexOf = useMemo(() => new Map(flat.map((entry, index) => [entry.id, index])), [flat]);
  const current = flat[Math.min(active, flat.length - 1)] as PaletteEntry | undefined;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(focusTimer);
      previousFocusRef.current?.focus();
    };
  }, [open]);

  const close = () => setOpen(false);

  const choose = (entry: PaletteEntry) => {
    close();
    const { target } = entry;
    if (target.kind === "route") {
      router.push(target.href);
      return;
    }
    // After the palette has handed focus back, so the panel (or the action)
    // starts from the element the user was on.
    window.setTimeout(() => {
      if (target.kind === "ask") askAssistant(target.text);
      else target.run();
    }, 0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = moveActive(Math.min(active, flat.length - 1), event.key, flat.length);
      if (next === null) return;
      event.preventDefault();
      setActive(next);
      document.getElementById(`${optionPrefix}-${next}`)?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "Enter" && current) {
      event.preventDefault();
      choose(current);
      return;
    }
    if (event.key === "Tab") trapTab(event.nativeEvent, dialogRef.current);
  };

  if (!open) return null;

  const count = flat.length;
  return (
    <div
      data-overlay
      data-testid="command-palette-v3"
      className="fixed inset-0 z-[120] flex items-start justify-center px-4 pt-[16vh]"
    >
      <button
        type="button"
        tabIndex={-1}
        className="absolute inset-0 bg-scrim"
        aria-label={t("palette.close")}
        onClick={close}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.label")}
        onKeyDown={onKeyDown}
        className="relative flex max-h-[min(32rem,70vh)] w-full max-w-xl flex-col overflow-hidden rounded-sheet border border-hairline bg-surface-panel shadow-sheet"
      >
        <div className="border-b border-hairline p-3">
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            placeholder={t("shellV3.searchOrAsk")}
            aria-label={t("palette.search")}
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              current ? `${optionPrefix}-${indexOf.get(current.id) ?? 0}` : undefined
            }
            className="w-full bg-transparent text-role-body text-ink placeholder-ink-3 focus:outline-none"
          />
        </div>
        <div aria-live="polite" className="sr-only">
          {count === 0
            ? t("palette.noMatches")
            : count === 1
              ? t("palette.availableOne")
              : t("palette.availableMany", { count: String(count) })}
        </div>
        <div
          id={listboxId}
          role="listbox"
          aria-label={t("palette.label")}
          className="flex-1 overflow-y-auto py-1"
        >
          {count === 0 ? (
            <p className="px-4 py-3 text-role-body text-ink-3">{t("palette.noMatchesSentence")}</p>
          ) : (
            sections.map((section) => {
              const headingId = `${listboxId}-${section.group}`;
              return (
                <div key={section.group} role="group" aria-labelledby={headingId}>
                  <div
                    id={headingId}
                    role="presentation"
                    className="px-4 pt-2 pb-1 text-role-caption font-semibold uppercase tracking-wider text-ink-3 [:lang(ko)_&]:tracking-wide"
                  >
                    {t(GROUP_LABEL_KEY[section.group])}
                  </div>
                  {section.entries.map((entry) => {
                    const index = indexOf.get(entry.id) ?? 0;
                    const selected = current?.id === entry.id;
                    return (
                      // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the combobox input (aria-activedescendant)
                      <div
                        key={entry.id}
                        id={`${optionPrefix}-${index}`}
                        role="option"
                        aria-selected={selected}
                        tabIndex={-1}
                        onClick={() => choose(entry)}
                        onMouseMove={() => {
                          if (!selected) setActive(index);
                        }}
                        className={`mx-1 flex min-h-row-list cursor-pointer items-center justify-between gap-3 rounded-control px-3 text-role-body ${
                          selected ? "bg-selected text-ink" : "text-ink-2"
                        }`}
                      >
                        <span className="truncate">{entry.label}</span>
                        {entry.sublabel && (
                          <span className="shrink-0 text-role-caption text-ink-3">
                            {entry.sublabel}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between border-t border-hairline px-4 py-2 text-role-caption text-ink-2">
          <span>{t("palette.hintMove")}</span>
          <span>{t("palette.hintClose")}</span>
        </div>
      </div>
    </div>
  );
}

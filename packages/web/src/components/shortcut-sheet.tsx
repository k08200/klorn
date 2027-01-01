"use client";

/**
 * The `?` shortcut sheet (productization plan §3, P4). It renders the HOTKEYS
 * table itself, filtered to what is live on the current screen: an entry shows
 * only when it is enabled and a surface has mounted a handler for it, so the
 * sheet can never advertise a key that does nothing here.
 *
 * Keys are drawn with the v3 `Kbd` primitive (mail.md §12 W5): ⌘ ⇧ ⌥ on a
 * Mac and Ctrl / Shift / Alt elsewhere, from `usePlatform()`, with a spoken
 * form for screen readers. An action without a key (Ask about this) is a
 * palette entry, not a shortcut, and is not listed.
 */

import { useMemo } from "react";
import { type HotkeyGroup, hotkeyRegistry, type LiveHotkey, liveHotkeys } from "../lib/hotkeys";
import { useT } from "../lib/i18n";
import { stateWordsOn } from "../lib/state-words";
import { Kbd } from "./ui/kbd";
import { Sheet } from "./ui/sheet";

const GROUP_ORDER: readonly HotkeyGroup[] = [
  "navigate",
  "triage",
  "lane",
  "select",
  "go",
  "assistant",
  "general",
];

/** One row per action: legacy and flag-gated entries that share a label merge. */
function rowsOf(live: readonly LiveHotkey[], group: HotkeyGroup) {
  const rows = new Map<string, string[]>();
  for (const { def } of live) {
    if (def.group !== group || def.keys.length === 0) continue;
    rows.set(def.labelKey, [...(rows.get(def.labelKey) ?? []), ...def.keys]);
  }
  return [...rows.entries()].map(([labelKey, keys]) => ({ labelKey, keys }));
}

interface ShortcutSheetProps {
  open: boolean;
  onClose: () => void;
  /** UNIFIED_HOME: lists `g t` and names `g a` as Assistant. */
  unifiedHome?: boolean;
}

export function ShortcutSheet({ open, onClose, unifiedHome = false }: ShortcutSheetProps) {
  const { t } = useT();
  // Read the registry when the sheet opens: handlers mount and unmount with pages.
  const live = useMemo(
    () =>
      open
        ? liveHotkeys({
            triage: true,
            scopes: hotkeyRegistry.activeScopes(),
            unifiedHome,
            states: stateWordsOn(),
          })
        : [],
    [open, unifiedHome],
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("keys.sheet.title")}
      description={t("keys.sheet.description")}
      closeLabel={t("keys.sheet.close")}
    >
      <div className="space-y-6">
        {GROUP_ORDER.map((group) => {
          const rows = rowsOf(live, group);
          if (rows.length === 0) return null;
          return (
            <section key={group} aria-labelledby={`shortcut-group-${group}`}>
              <h3 id={`shortcut-group-${group}`} className="mb-2 text-role-label text-ink-mid">
                {t(`keys.group.${group}`)}
              </h3>
              <dl className="divide-y divide-line-soft">
                {rows.map((row) => (
                  <div key={row.labelKey} className="flex items-center justify-between gap-4 py-2">
                    <dt className="text-role-body text-ink [word-break:keep-all]">
                      {t(row.labelKey)}
                    </dt>
                    <dd className="flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
                      {row.keys.map((keys, index) => (
                        <span key={keys} className="flex items-center gap-1">
                          {index > 0 && (
                            <span className="text-role-caption text-ink-dim">
                              {t("keys.sheet.or")}
                            </span>
                          )}
                          <Kbd keys={keys} />
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          );
        })}
      </div>
    </Sheet>
  );
}

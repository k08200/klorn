"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import {
  SIDEBAR_SCOPE_STORAGE_KEY,
  SIDEBAR_SCOPES,
  type SidebarScope,
  scopeForKey,
} from "../../lib/sidebar-v3";

const SCOPE_LABEL_KEY: Record<SidebarScope, string> = {
  me: "shellV3.sidebar.scope.me",
  team: "shellV3.sidebar.scope.team",
};

/** The stored Me / Team choice, kept on this device. */
export function useStoredScope(): [unknown, (scope: SidebarScope) => void] {
  const [stored, setStored] = useState<unknown>(null);
  useEffect(() => {
    try {
      setStored(window.localStorage.getItem(SIDEBAR_SCOPE_STORAGE_KEY));
    } catch {
      // Storage unavailable: Me.
    }
  }, []);
  const save = (scope: SidebarScope) => {
    setStored(scope);
    try {
      window.localStorage.setItem(SIDEBAR_SCOPE_STORAGE_KEY, scope);
    } catch {
      // Not remembered; still switched.
    }
  };
  return [stored, save];
}

/**
 * Me / Team (sidebar v2; Roster's "Hiring · People", Accord's "My deals ·
 * Team"): a two-tab switch for the sidebar's lower half, shown only to a
 * member of an organization. ARIA tabs with automatic activation; arrows move
 * between the two, Home and End jump.
 */
export function SidebarScopeTabs({
  scope,
  onChange,
  panelId,
  teamName,
}: {
  scope: SidebarScope;
  onChange: (scope: SidebarScope) => void;
  panelId: string;
  /** The organization's name, read after "Team" by a screen reader. */
  teamName: string;
}) {
  const { t } = useT();
  const refs = useRef<Record<SidebarScope, HTMLButtonElement | null>>({ me: null, team: null });

  return (
    <div
      role="tablist"
      aria-label={t("shellV3.sidebar.scope.label")}
      className="mx-2 mb-1 flex rounded-control bg-hover p-0.5"
    >
      {SIDEBAR_SCOPES.map((id) => {
        const selected = scope === id;
        return (
          <button
            key={id}
            ref={(node) => {
              refs.current[id] = node;
            }}
            type="button"
            role="tab"
            id={`sidebar-scope-${id}`}
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            data-testid={`sidebar-scope-${id}`}
            onClick={() => onChange(id)}
            onKeyDown={(event) => {
              const next = scopeForKey(scope, event.key);
              if (!next) return;
              event.preventDefault();
              onChange(next);
              refs.current[next]?.focus();
            }}
            className={`focus-ring flex min-h-7 flex-1 items-center justify-center rounded-chip px-2 text-role-caption font-medium transition-colors duration-120 ease-fluid pointer-coarse:min-h-11 ${
              selected
                ? "bg-surface-panel text-ink shadow-[0_1px_2px_rgba(10,14,20,0.08)]"
                : "text-ink-3 hover:text-ink"
            }`}
          >
            {t(SCOPE_LABEL_KEY[id])}
            {id === "team" && <span className="sr-only">: {teamName}</span>}
          </button>
        );
      })}
    </div>
  );
}

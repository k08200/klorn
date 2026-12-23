"use client";

import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";
import { Kbd } from "../ui/kbd";
import { Tooltip } from "../ui/tooltip";
import { navTone } from "./nav-tone";
import { useRightPanel } from "./right-panel";

/**
 * The Assistant panel's toolbar button (sidebar header, rail): the pointer
 * way to what Ctrl/⌘+J does. A toggle button — `aria-expanded` says whether
 * the panel is open and `aria-controls` names it while it is.
 */
export function AssistantToggle({ size = "default" }: { size?: "default" | "rail" }) {
  const { t } = useT();
  const panel = useRightPanel();
  if (!panel) return null;
  const label = t("shellV3.assistant.toggle");
  return (
    <Tooltip label={label} shortcut="mod+j" side="bottom" align="end">
      <button
        type="button"
        onClick={panel.toggle}
        aria-label={label}
        aria-expanded={panel.open}
        aria-controls={panel.open ? panel.panelId : undefined}
        data-testid="assistant-toggle"
        className={`focus-ring inline-flex items-center justify-center rounded-control transition-colors duration-120 ease-fluid ${
          size === "rail" ? "size-11" : "size-8 pointer-coarse:size-11"
        } ${panel.open ? "bg-selected text-accent-deep" : "text-ink-2 hover:bg-hover hover:text-ink"}`}
      >
        <Icon
          icon={Icons.assistant}
          size={size === "rail" ? 20 : 16}
          className={navTone("assistant")}
        />
      </button>
    </Tooltip>
  );
}

/**
 * The Assistant as a labelled sidebar row under Calendar (founder report
 * 2026-12-18: the header's icon-only toggle was not found). Same toggle as
 * the icon: it opens and closes the right panel, never a page.
 */
export function AssistantNavItem() {
  const { t } = useT();
  const panel = useRightPanel();
  if (!panel) return null;
  return (
    <button
      type="button"
      onClick={panel.toggle}
      aria-expanded={panel.open}
      aria-controls={panel.open ? panel.panelId : undefined}
      data-testid="assistant-nav"
      className={`focus-ring relative flex h-sidebar-item min-h-9 w-full items-center gap-3 rounded-control px-3 text-left text-role-label transition-colors duration-120 ease-fluid pointer-coarse:min-h-11 ${
        panel.open ? "bg-selected font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"
      }`}
    >
      <Icon icon={Icons.assistant} size={16} className={navTone("assistant")} />
      <span className="flex-1 truncate">{t("shellV3.assistant.toggle")}</span>
      <Kbd keys="mod+j" />
    </button>
  );
}

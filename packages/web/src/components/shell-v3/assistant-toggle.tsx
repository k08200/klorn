"use client";

import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";
import { Tooltip } from "../ui/tooltip";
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
        } ${panel.open ? "bg-selected text-accent-deep" : "text-ink-mid hover:bg-hover hover:text-ink"}`}
      >
        <Icon icon={Icons.assistant} size={size === "rail" ? 20 : 16} />
      </button>
    </Tooltip>
  );
}

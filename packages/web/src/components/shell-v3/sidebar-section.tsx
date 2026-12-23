import type { ReactNode } from "react";

/**
 * One titled group of the SHELL_V3 sidebar (sidebar v2, 2026-12-21): a small
 * monospaced caps label, an optional trailing action (a link or an icon
 * button) and the rows. The label is a real heading the section is named by,
 * so a screen reader can jump between groups.
 */
export function SidebarSection({
  id,
  title,
  meta,
  action,
  children,
}: {
  id: string;
  title: string;
  /** Quiet text after the title ("Mon, Dec 21"). */
  meta?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="px-2 pt-4">
      <div className="flex min-h-7 items-center gap-2 px-3">
        <h2
          id={id}
          className="min-w-0 truncate text-role-caption font-semibold uppercase tracking-wider text-ink-3 [:lang(ko)_&]:tracking-wide"
        >
          {title}
          {meta && <span className="ml-1.5 normal-case tracking-normal text-ink-3">· {meta}</span>}
        </h2>
        {action && <div className="ml-auto flex shrink-0 items-center">{action}</div>}
      </div>
      {children}
    </section>
  );
}

const ROW_SHAPE =
  "focus-ring flex min-h-9 w-full gap-2.5 rounded-control px-3 text-left text-role-label transition-colors duration-120 ease-fluid pointer-coarse:min-h-11";

/** What every sidebar row shares: one hover, one focus, one hit floor. */
export const SIDEBAR_ROW_BASE = `${ROW_SHAPE} text-ink-2 hover:bg-hover hover:text-ink`;

/** A one-line sidebar row. */
export const SIDEBAR_ROW = `${SIDEBAR_ROW_BASE} items-center`;

/** The one-line row of the page on screen, drawn like the selected destination. */
export const SIDEBAR_ROW_SELECTED = `${ROW_SHAPE} items-center bg-selected font-medium text-ink`;

/** A small square icon action in a section header. */
export const SIDEBAR_HEADER_ACTION =
  "focus-ring flex size-7 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink pointer-coarse:size-11";

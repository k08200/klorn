"use client";

/**
 * Undo notice for the mail list (productization plan §3: optimistic actions
 * with an undo). One at a time, floating above the list so it never shifts the
 * rows; it clears the bottom tab bar on a phone. Without `onUndo` / `onDismiss`
 * it is a progress notice (a clean-up running in the background, PR3): no
 * button that would do nothing.
 *
 * Drawn at the end of <body>, above the cards that share its place at the
 * bottom (notifications z-90, install / update z-100) and below the compose
 * window (z-105): inside the shell's <main> those cards hide the Undo button.
 */

import Button from "../../../components/ui/button";
import { OverlayPortal } from "../../../components/ui/overlay-portal";
import { useT } from "../../../lib/i18n";

interface UndoBarProps {
  title: string;
  /** What it happened to (a subject); truncated to one line. */
  detail?: string;
  undoLabel?: string;
  busy: boolean;
  onUndo?: () => void;
  onDismiss?: () => void;
  /** Sit above a phone bottom action bar (the reader's) as well as the tab bar. */
  raised?: boolean;
  /** The pointer or the keyboard is on it, or has left: a notice that times out waits. */
  onHold?: (held: boolean) => void;
}

export function UndoBar(props: UndoBarProps) {
  const { title, detail, undoLabel, busy, onUndo, onDismiss, raised = false, onHold } = props;
  const { t } = useT();
  return (
    <OverlayPortal>
      <div
        className={`pointer-events-none fixed inset-x-0 z-[102] flex justify-center px-4 max-rail:pr-20 rail:bottom-[calc(24px+var(--notice-room,0px))] ${
          raised
            ? "bottom-[calc(158px+env(safe-area-inset-bottom)+var(--notice-room,0px))]"
            : "bottom-[calc(74px+env(safe-area-inset-bottom)+var(--notice-room,0px))]"
        }`}
      >
        <div
          role="status"
          onPointerEnter={onHold && (() => onHold(true))}
          onPointerLeave={onHold && (() => onHold(false))}
          onFocus={onHold && (() => onHold(true))}
          onBlur={onHold && (() => onHold(false))}
          className="pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-control border border-line bg-surface-elevated py-1 pl-4 pr-1 shadow-menu"
        >
          <p className="min-w-0 flex-1 truncate text-role-body text-ink">
            <span className="font-medium">{title}</span>
            {detail && <span className="text-ink-muted"> · {detail}</span>}
          </p>
          {onUndo && undoLabel && (
            <Button variant="ghost" size="sm" onClick={onUndo} loading={busy} className="shrink-0">
              {undoLabel}
            </Button>
          )}
          {onDismiss && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("mailV2.dismiss")}
              onClick={onDismiss}
              className="shrink-0"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                className="size-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              >
                <path d="m4 4 8 8M12 4l-8 8" />
              </svg>
            </Button>
          )}
        </div>
      </div>
    </OverlayPortal>
  );
}

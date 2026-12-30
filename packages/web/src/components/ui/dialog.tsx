"use client";

/**
 * Dialog (Design System v3, platform-design-system.md §3.8) — a centred modal
 * for a short decision or form: confirm, rename, a destructive "are you
 * sure". The one dialog primitive new code uses (the per-screen modals and
 * confirm-dialog.tsx migrate onto it). Sheet stays the side/bottom panel.
 *
 * Accessibility: role="dialog" (or "alertdialog" for a destructive
 * confirmation, `alert`), aria-modal, labelled by its title and described by
 * `description` when given. Focus moves into the dialog on open (to
 * `initialFocusRef`, else the first focusable control), Tab / Shift+Tab are
 * trapped inside (lib/focusable), Escape and a scrim press close it unless
 * `dismissible` is false, and focus returns to the element that opened it.
 * Escape that ends an IME composition is ignored. Registered in the shared
 * lib/modal-stack, so only the top overlay owns the keyboard, and the body
 * scroll lock is shared and ref-counted.
 *
 * Look: shadow-sheet over the scrim token, rounded-sheet (24), raised
 * surface; it fades and lifts in on --motion-move (reduced motion: instant).
 */

import { type ReactNode, type RefObject, useEffect, useId, useRef } from "react";
import { getFocusableElements, trapTab } from "../../lib/focusable";
import { bodyScrollLock, isPlainEscape, modalStack } from "../../lib/modal-stack";
import { OverlayPortal } from "./overlay-portal";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Visible heading; also the dialog's accessible name. */
  title: string;
  description?: string;
  children?: ReactNode;
  /** Buttons row, end-aligned (secondary first, primary last). */
  footer?: ReactNode;
  /** A destructive confirmation: role="alertdialog". */
  alert?: boolean;
  /** Escape and the scrim close the dialog (default). False while a step must finish. */
  dismissible?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** `sm` 384px (confirm) · `md` 512px (form) · `lg` 1024px (something to look at). */
  size?: "sm" | "md" | "lg";
}

const SIZE_CLASS = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-5xl" } as const;

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  alert = false,
  dismissible = true,
  initialFocusRef,
  size = "sm",
}: DialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const tokenRef = useRef<symbol>(Symbol("dialog"));
  // Read through refs so a re-render with a new onClose does not re-run the
  // open effect (which would steal focus back to the first control).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const token = tokenRef.current;
    modalStack.push(token);
    const releaseScroll = bodyScrollLock.acquire();
    const focusTimer = window.setTimeout(() => {
      (
        initialFocusRef?.current ??
        getFocusableElements(panelRef.current)[0] ??
        panelRef.current
      )?.focus();
    }, 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!modalStack.isTop(token)) return;
      if (isPlainEscape(event)) {
        // Capture phase + stop: an overlay underneath must not also close.
        event.stopImmediatePropagation();
        if (dismissibleRef.current) onCloseRef.current();
        return;
      }
      trapTab(event, panelRef.current);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      modalStack.remove(token);
      releaseScroll();
      if (opener?.isConnected) opener.focus();
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  return (
    <OverlayPortal>
      <div
        data-overlay
        className="fixed inset-0 z-[130] flex items-center justify-center bg-scrim px-4 animate-fade-in"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget && dismissibleRef.current) onCloseRef.current();
        }}
      >
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is always dialog or alertdialog, both of which support aria-modal; Biome cannot read a conditional role. */}
        <div
          ref={panelRef}
          role={alert ? "alertdialog" : "dialog"}
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          tabIndex={-1}
          className={`w-full ${SIZE_CLASS[size]} max-h-[calc(100dvh-var(--klorn-titlebar-h)-2rem)] overflow-y-auto rounded-sheet border border-hairline bg-surface-elevated p-6 shadow-sheet outline-none animate-slide-up`}
        >
          <h2 id={titleId} className="wrap-anywhere text-role-head text-ink">
            {title}
          </h2>
          {description && (
            <p id={descriptionId} className="mt-2 text-role-body text-ink-2">
              {description}
            </p>
          )}
          {children && <div className="mt-4">{children}</div>}
          {footer && <div className="mt-6 flex flex-wrap justify-end gap-2">{footer}</div>}
        </div>
      </div>
    </OverlayPortal>
  );
}

export default Dialog;

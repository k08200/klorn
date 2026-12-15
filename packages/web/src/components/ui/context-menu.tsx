"use client";

/**
 * ContextMenu (Design System v3, platform-design-system.md §3.8 and §5) — the
 * right-click menu of a row or a surface. It is the same list, in the same
 * order and with the same shortcut keys, as the row's keyboard actions: the
 * caller passes the sections a Menu would take (ui/menu `MenuSection`), each
 * item with its `shortcut`, destructive actions last.
 *
 * Opening: a right-click (or a long press, which browsers report as
 * `contextmenu`) at the pointer; Shift+F10 or the Menu key while focus is
 * inside the target, under the focused element. The browser's own menu is
 * suppressed only where this one opens.
 *
 * Semantics and keyboard are Menu's (handleMenuKeyDown): role="menu" holding
 * menuitem / menuitemradio / menuitemcheckbox rows, focus on the first item,
 * Up/Down/Home/End, Escape or Tab closes and returns focus to where it was.
 * An outside press, scrolling, resizing or the window losing focus closes it.
 * The popover sits at the end of <body> (OverlayPortal) and is kept inside
 * the viewport.
 */

import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { handleMenuKeyDown, MENU_ITEM_SELECTOR, MenuRow, type MenuSection } from "./menu";
import { OverlayPortal } from "./overlay-portal";
import { clampToViewport, isContextMenuKey, type Point } from "./primitive-logic";

export { clampToViewport, isContextMenuKey };

export interface ContextMenuProps {
  /** Accessible name of the menu ("Message actions"). */
  label: string;
  sections: ReadonlyArray<MenuSection>;
  /** The target: a row, a card, a pane. */
  children: ReactNode;
  /** A heading shown on top, e.g. "3 selected" for a multi-selection. */
  heading?: string;
  disabled?: boolean;
  className?: string;
}

export function ContextMenu({
  label,
  sections,
  children,
  heading,
  disabled = false,
  className = "",
}: ContextMenuProps) {
  const [at, setAt] = useState<Point | null>(null);
  const [placed, setPlaced] = useState<Point | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const headingId = useId();

  const items = useCallback(
    () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []),
    [],
  );

  const close = useCallback((restoreFocus: boolean) => {
    setAt(null);
    setPlaced(null);
    if (restoreFocus) returnFocusRef.current?.focus();
  }, []);

  const openAt = (point: Point) => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPlaced(null);
    setAt(point);
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    openAt({ x: event.clientX, y: event.clientY });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !isContextMenuKey(event)) return;
    event.preventDefault();
    const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
    const rect = target.getBoundingClientRect();
    openAt({ x: rect.left + 8, y: rect.top + Math.min(rect.height, 32) });
  };

  // Measure, then clamp into the viewport before the menu is shown.
  useLayoutEffect(() => {
    if (!at || !menuRef.current) return;
    const { width, height } = menuRef.current.getBoundingClientRect();
    setPlaced(
      clampToViewport(
        at,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [at]);

  useEffect(() => {
    if (!placed) return;
    items()[0]?.focus();
  }, [placed, items]);

  useEffect(() => {
    if (!at) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) close(false);
    };
    const dismiss = () => close(false);
    // A long menu scrolls inside itself; only a scroll of the page closes it.
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      close(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [at, close]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the target's own controls stay the interactive elements; this only adds the context-menu entry points
    <div className={className} onContextMenu={onContextMenu} onKeyDown={onKeyDown}>
      {children}
      {at && (
        <OverlayPortal>
          <div
            ref={menuRef}
            role="menu"
            aria-label={heading ? undefined : label}
            aria-labelledby={heading ? headingId : undefined}
            // React events bubble out of a portal to the target's ancestors: a
            // click or key in the menu must not also reach the row under it
            // (opening the mail, firing its own shortcuts, reopening here).
            onKeyDown={(event) => {
              event.stopPropagation();
              handleMenuKeyDown(event, items(), close);
            }}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            style={{
              left: (placed ?? at).x,
              top: (placed ?? at).y,
              visibility: placed ? "visible" : "hidden",
            }}
            className="fixed z-[125] w-max min-w-56 max-w-[min(20rem,calc(100vw-1rem))] max-h-[min(32rem,80dvh)] overflow-y-auto overscroll-contain rounded-control border border-hairline-control bg-surface-elevated p-1 shadow-menu"
          >
            {heading && (
              <p id={headingId} className="px-2 pb-1 pt-1.5 text-role-caption text-ink-3">
                {heading}
              </p>
            )}
            {sections.map((section, index) => (
              // biome-ignore lint/a11y/useSemanticElements: a menu's groups are role="group" by the ARIA menu pattern; <fieldset> is for form controls
              <div
                key={section.id}
                role="group"
                aria-label={section.heading}
                className={index > 0 ? "mt-1 border-t border-hairline pt-1" : undefined}
              >
                {section.heading && (
                  <p aria-hidden="true" className="px-2 pb-1 pt-2 text-role-caption text-ink-3">
                    {section.heading}
                  </p>
                )}
                {section.items.map((item) => (
                  <MenuRow key={item.id} item={item} onDone={() => close(true)} />
                ))}
              </div>
            ))}
          </div>
        </OverlayPortal>
      )}
    </div>
  );
}

export default ContextMenu;

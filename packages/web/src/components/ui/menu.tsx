"use client";

/**
 * Menu (productization plan §1, P5) — a button that opens a short list of
 * choices or actions: Mail's account facet, its secondary filters and its
 * overflow menu.
 *
 * Semantics: the trigger is a button with aria-haspopup="menu"; the popover is
 * role="menu" holding menuitemradio / menuitemcheckbox / menuitem (a link item
 * is an anchor with role="menuitem"). Opening moves focus to the checked item,
 * or the first. Up/Down move, Home/End jump, Escape closes and returns focus
 * to the trigger, Tab and an outside press close. Every key the menu handles —
 * and any plain character typed while it is open — is `preventDefault`ed, so
 * the app hotkeys never act on a key meant for the menu. Items follow the
 * density tokens (v3): 40px by default, 28px in compact, 44px on any coarse
 * pointer (globals.css `--row-h-list`) — no longer 44px everywhere. An item
 * with a `shortcut` shows it on the right as a Kbd; a `destructive` item is
 * drawn in the danger ink. ContextMenu (./context-menu) reuses the rows and
 * the keyboard handling exported here.
 */

import Link from "next/link";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Kbd } from "./kbd";
import { type MenuEdge, menuEdgeFix } from "./menu-edge";

export interface MenuItem {
  id: string;
  label: string;
  /** Decorative or self-labelled node before the label (a SourceBadge). */
  leading?: ReactNode;
  /** Secondary text after the label ("Needs reconnecting"). */
  hint?: string;
  /** radio / checkbox items show a check mark when `checked`. */
  kind?: "action" | "radio" | "checkbox";
  checked?: boolean;
  disabled?: boolean;
  /** HOTKEYS notation of the item's keyboard shortcut, shown on the right. */
  shortcut?: string;
  /** A destructive action (delete, block): danger ink. Put it last. */
  destructive?: boolean;
  /** Navigate instead of acting. */
  href?: string;
  onSelect?: () => void;
}

export interface MenuSection {
  id: string;
  /** Visible group heading; also names the group for assistive tech. */
  heading?: string;
  items: ReadonlyArray<MenuItem>;
}

interface MenuProps {
  /** Accessible name of the trigger (and of the menu). */
  label: string;
  /** What the trigger shows. Defaults to `label`. */
  children?: ReactNode;
  sections: ReadonlyArray<MenuSection>;
  /**
   * `chip` (default): 28px neutral chip with a caret. `secondary`: 36px
   * outlined. `icon` / `secondaryIcon`: a 36px square, plain or outlined.
   */
  variant?: MenuVariant;
  /**
   * Which trigger edge the popover lines up with. `end-from-md` is for a
   * trigger that sits at the right on desktop and at the left on a phone.
   */
  align?: "start" | "end" | "end-from-md";
  /** Which way the popover opens. `top` is for a trigger in a bottom bar. */
  side?: "bottom" | "top";
  /** Marks the chip as holding a non-default choice. */
  active?: boolean;
  /** A long list: cap the popover's height and scroll inside it. */
  scroll?: boolean;
  disabled?: boolean;
  /**
   * A 44px trigger (WCAG 2.5.8) on every pointer (`true`) or below the rail
   * step, on a phone (`"phone"`); otherwise it grows only on a coarse pointer.
   */
  tall?: boolean | "phone";
  className?: string;
}

export const MENU_ITEM_SELECTOR = '[role^="menuitem"]:not([aria-disabled="true"])';
const ITEM_CLASS =
  "focus-ring flex min-h-row-list w-full cursor-pointer items-center gap-2 rounded-chip px-2 text-left text-role-body hover:bg-hover focus-visible:bg-hover aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

const ALIGN_CLASS = {
  start: "left-0",
  end: "right-0",
  "end-from-md": "left-0 md:left-auto md:right-0",
} as const;

const EDGE_CLASS: Record<MenuEdge, string> = {
  left: "left-0 right-auto",
  right: "right-0 left-auto",
};

/** What the popover must stay inside: the nearest scrolling or clipping box, and the window. */
function visibleSpan(from: HTMLElement): { left: number; right: number } {
  const span = { left: 0, right: document.documentElement.clientWidth };
  for (let el = from.parentElement; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).overflowX === "visible") continue;
    const box = el.getBoundingClientRect();
    span.left = Math.max(span.left, box.left);
    span.right = Math.min(span.right, box.right);
  }
  return span;
}

function Caret() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 shrink-0 text-ink-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

function CheckMark({ shown }: { shown: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`size-4 shrink-0 text-accent-solid ${shown ? "" : "invisible"}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m3.5 8.5 3 3 6-7" />
    </svg>
  );
}

/** One menu row: shared by Menu and ContextMenu. */
export function MenuRow({ item, onDone }: { item: MenuItem; onDone: () => void }) {
  const checkable = item.kind === "radio" || item.kind === "checkbox";
  const itemClass = `${ITEM_CLASS} ${item.destructive ? "text-state-danger-ink" : "text-ink"}`;
  const content = (
    <>
      {checkable && <CheckMark shown={item.checked === true} />}
      {item.leading}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.hint && <span className="shrink-0 text-role-caption text-ink-3">{item.hint}</span>}
      {item.shortcut && <Kbd keys={item.shortcut} className="ml-4" />}
    </>
  );
  if (item.href && !item.disabled) {
    return (
      <Link href={item.href} role="menuitem" tabIndex={-1} onClick={onDone} className={itemClass}>
        {content}
      </Link>
    );
  }
  const common = {
    type: "button" as const,
    "aria-disabled": item.disabled || undefined,
    tabIndex: -1,
    onClick: () => {
      if (item.disabled) return;
      item.onSelect?.();
      onDone();
    },
    className: itemClass,
  };
  const checked = item.checked === true;
  // One literal role per branch, so the role / aria-checked pairing is checkable.
  if (item.kind === "radio") {
    return (
      <button {...common} role="menuitemradio" aria-checked={checked}>
        {content}
      </button>
    );
  }
  if (item.kind === "checkbox") {
    return (
      <button {...common} role="menuitemcheckbox" aria-checked={checked}>
        {content}
      </button>
    );
  }
  return (
    <button {...common} role="menuitem">
      {content}
    </button>
  );
}

/**
 * Keyboard handling for an open role="menu": Tab closes (focus back to the
 * trigger first), Escape closes, Up/Down/Home/End move, and any plain
 * character is prevented so an app hotkey never acts on it. Shared by Menu
 * and ContextMenu.
 */
export function handleMenuKeyDown(
  event: KeyboardEvent<HTMLElement>,
  items: HTMLElement[],
  close: (restoreFocus: boolean) => void,
): void {
  if (event.key === "Tab") {
    // Not prevented: focus goes back to the trigger first, so Tab continues
    // from there instead of from the top of the page once the menu unmounts.
    close(true);
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    close(true);
    return;
  }
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const moves: Record<string, number> = {
    ArrowDown: (at + 1) % items.length,
    ArrowUp: (at - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  };
  if (event.key in moves) {
    event.preventDefault();
    items[moves[event.key]]?.focus();
    return;
  }
  // A plain character belongs to the open menu, not to an app hotkey.
  if (event.key.length === 1 && event.key !== " " && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
  }
}

type MenuVariant = "chip" | "secondary" | "icon" | "secondaryIcon";

const TALL_CLASS: Record<MenuVariant, { always: string; phone: string }> = {
  chip: { always: "h-11", phone: "max-rail:h-11" },
  secondary: { always: "h-11", phone: "max-rail:h-11" },
  icon: { always: "size-11", phone: "max-rail:size-11" },
  secondaryIcon: { always: "size-11", phone: "max-rail:size-11" },
};

const TRIGGER_CLASS: Record<MenuVariant, string> = {
  chip: "h-8 rounded-chip pointer-coarse:h-11",
  secondary: "h-9 rounded-control pointer-coarse:h-11",
  icon: "size-9 justify-center rounded-control text-ink-mid hover:bg-surface-hover hover:text-ink pointer-coarse:size-11",
  secondaryIcon:
    "size-9 justify-center rounded-control border border-line-strong bg-surface-panel text-ink-mid hover:bg-surface-hover hover:text-ink pointer-coarse:size-11",
};

export function Menu({
  label,
  children,
  sections,
  variant = "chip",
  align = "start",
  side = "bottom",
  active = false,
  scroll = false,
  disabled = false,
  tall = false,
  className = "",
}: MenuProps) {
  const [open, setOpen] = useState(false);
  // The edge the popover moved to because its own side had no room (null: as asked).
  const [edge, setEdge] = useState<MenuEdge | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const items = useCallback(
    () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR) ?? []),
    [],
  );

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // A trigger that wrapped to the other side of its row would open its menu
  // under the pane beside it: measured before paint, the menu takes the other edge.
  useLayoutEffect(() => {
    if (!open) {
      setEdge(null);
      return;
    }
    const menu = menuRef.current;
    const root = rootRef.current;
    if (!menu || !root) return;
    const { left, right } = root.getBoundingClientRect();
    setEdge(menuEdgeFix(menu.getBoundingClientRect(), { left, right }, visibleSpan(root)));
  }, [open]);

  // Opening lands on the current choice, so Enter-then-Escape changes nothing.
  useEffect(() => {
    if (!open) return;
    const all = items();
    (all.find((el) => el.getAttribute("aria-checked") === "true") ?? all[0])?.focus();
  }, [open, items]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) =>
    handleMenuKeyDown(event, items(), close);

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
  };

  // Trigger roles follow ui/button (design detail pass W3): `chip` draws 28px
  // in a 32px hit area, `secondary` and the icon variants are 36px; all grow
  // to 44px on a coarse pointer.
  const tallClass = tall ? TALL_CLASS[variant][tall === true ? "always" : "phone"] : "";
  const triggerClass = `${TRIGGER_CLASS[variant]} ${tallClass}`;
  const faceOpen = active || open;

  return (
    <div ref={rootRef} className={`relative shrink-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={onTriggerKeyDown}
        className={`group/trigger focus-ring flex cursor-pointer items-center transition-colors duration-120 ease-fluid disabled:cursor-not-allowed disabled:opacity-50 ${triggerClass}`}
      >
        {variant === "icon" || variant === "secondaryIcon" ? (
          children
        ) : (
          <span
            className={`flex max-w-56 items-center gap-1.5 transition-colors duration-120 ease-fluid ${
              variant === "secondary"
                ? `h-9 rounded-control border px-3 text-role-label group-hover/trigger:bg-surface-hover ${
                    faceOpen
                      ? "border-ink-dim bg-surface-hover text-ink"
                      : "border-line-strong bg-surface-panel text-ink"
                  }`
                : `h-7 rounded-chip px-2.5 text-role-caption font-medium group-hover/trigger:bg-surface-inset ${
                    faceOpen ? "bg-surface-inset text-ink" : "bg-surface-hover text-ink-strong"
                  }`
            }`}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">{children ?? label}</span>
            <Caret />
          </span>
        )}
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={`absolute z-30 w-max min-w-56 max-w-[min(20rem,calc(100vw-2rem))] rounded-control border border-line bg-surface-elevated p-1 shadow-menu ${
            side === "top" ? "bottom-full mb-1" : "top-full mt-1"
          } ${scroll ? "max-h-[min(32rem,70dvh)] overflow-y-auto overscroll-contain" : ""} ${edge ? EDGE_CLASS[edge] : ALIGN_CLASS[align]}`}
        >
          {sections.map((section, index) => (
            // biome-ignore lint/a11y/useSemanticElements: a menu's groups are role="group" by the ARIA menu pattern; <fieldset> is for form controls
            <div
              key={section.id}
              role="group"
              aria-label={section.heading}
              className={index > 0 ? "mt-1 border-t border-line-soft pt-1" : undefined}
            >
              {section.heading && (
                <p aria-hidden="true" className="px-2 pb-1 pt-2 text-role-caption text-ink-muted">
                  {section.heading}
                </p>
              )}
              {section.items.map((item) => (
                <MenuRow key={item.id} item={item} onDone={() => close(true)} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default Menu;

"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useT } from "../../lib/i18n";

interface Toast {
  id: string;
  message: string;
  type: "success" | "error" | "info";
  action?: ToastAction;
}

/** One way on from the message: a page to open. */
interface ToastAction {
  label: string;
  href: string;
}

interface ToastContextType {
  toast: (message: string, type?: Toast["type"], action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextType>({ toast: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

// Success/info auto-dismiss quickly. Errors persist much longer so the user
// isn't rushed while reading a failure they may need to act on (WCAG 2.2.1).
const DEFAULT_DURATION_MS = 3500;
const ERROR_DURATION_MS = 12_000;

function toastDuration(type: Toast["type"]): number {
  return type === "error" ? ERROR_DURATION_MS : DEFAULT_DURATION_MS;
}

const TOAST_REGION =
  "fixed z-[100] flex flex-col pointer-events-none inset-x-4 items-center bottom-[calc(max(134px+env(safe-area-inset-bottom),152px)+var(--notice-room,0px))] rail:inset-x-auto rail:items-stretch rail:bottom-[calc(24px+var(--notice-room,0px))] rail:right-6 rail:pb-safe rail:pr-safe";
// One stack per urgency, errors below. The error stack keeps 8px from the
// other while it shows something; with the other empty, that margin is at the
// top of a region anchored at the bottom, where it moves nothing.
const TOAST_STACK = "flex flex-col gap-2 items-center rail:items-stretch";
const TOAST_STACK_AFTER = `${TOAST_STACK} not-empty:mt-2`;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Live dismiss timers keyed by toast id, so hover can pause and dismiss can
  // cancel them. Cleared on unmount so a stale timer never fires later.
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const scheduleDismiss = useCallback(
    (id: string, type: Toast["type"]) => {
      const existing = timersRef.current.get(id);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => dismiss(id), toastDuration(type));
      timersRef.current.set(id, timer);
    },
    [dismiss],
  );

  // Pause-on-hover: cancel the pending timer while the pointer is over a toast.
  const pause = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const toast = useCallback(
    (message: string, type: Toast["type"] = "info", action?: ToastAction) => {
      const id = Math.random().toString(36).slice(2);
      setToasts((prev) => [...prev, { id, message, type, ...(action ? { action } : {}) }]);
      scheduleDismiss(id, type);
    },
    [scheduleDismiss],
  );

  // Clear every outstanding timer on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const item = (t: Toast) => (
    <ToastItem
      key={t.id}
      toast={t}
      onDismiss={() => dismiss(t.id)}
      onPause={() => pause(t.id)}
      onResume={() => scheduleDismiss(t.id, t.type)}
    />
  );

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      {/* Two live regions, mounted with the page and empty until a toast
          lands in one: a region added together with its text is often not
          read out at all. role="status" (polite) takes success and info,
          role="alert" (assertive) takes errors; no aria-live next to the
          role, which VoiceOver on iOS has been reported to read twice. Both
          roles imply aria-atomic="true", so it is set to false: only the toast
          just added is read, never the whole stack again (#669). A toast has
          no live role of its own.
          Below 600px the stack is centred and sits above the bottom tab bar
          and the assistant button: the same floor as <main>'s clearance
          (app-shell.tsx, DOCK_CLEARANCE: 62px bar + 72px button + the home
          indicator, at least 152px for the flag-off button). From 600px it
          stays bottom-right. */}
      <div data-testid="toast-region" className={TOAST_REGION}>
        <div role="status" aria-atomic="false" className={TOAST_STACK}>
          {toasts.filter((t) => t.type !== "error").map(item)}
        </div>
        <div role="alert" aria-atomic="false" className={TOAST_STACK_AFTER}>
          {toasts.filter((t) => t.type === "error").map(item)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({
  toast,
  onDismiss,
  onPause,
  onResume,
}: {
  toast: Toast;
  onDismiss: () => void;
  onPause: () => void;
  onResume: () => void;
}) {
  const { t } = useT();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover and focus only pause the auto-dismiss timer; the dismiss button is the control.
    <div
      onMouseEnter={onPause}
      onMouseLeave={onResume}
      onFocus={onPause}
      onBlur={onResume}
      className={`pointer-events-auto flex items-start gap-3 px-4 py-3 rounded-control text-role-label shadow-menu animate-slide-up ${
        toast.type === "success"
          ? "border border-state-ok-line bg-state-ok-bg text-state-ok-ink"
          : toast.type === "error"
            ? "bg-danger-solid text-danger-solid-ink"
            : "border border-hairline-control bg-surface-elevated text-ink"
      }`}
    >
      <span className="min-w-0 flex-1">{toast.message}</span>
      {toast.action && (
        <Link
          href={toast.action.href}
          onClick={onDismiss}
          className="focus-ring focus-ring-on-fill -my-3 flex min-h-11 shrink-0 items-center rounded-chip px-1 font-semibold underline"
        >
          {toast.action.label}
        </Link>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("toast.dismiss")}
        className="focus-ring focus-ring-on-fill group/dismiss -my-3 -mr-3 flex size-11 shrink-0 items-center justify-center rounded-chip"
      >
        {/* The glyph fades, not the button, so the focus ring stays at full
            strength. 80%, not less: at 70% it fell under 3:1 on the dark error toast. */}
        <svg
          aria-hidden="true"
          className="opacity-80 transition-opacity group-hover/dismiss:opacity-100 group-focus-visible/dismiss:opacity-100"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}

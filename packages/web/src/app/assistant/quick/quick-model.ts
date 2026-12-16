/**
 * Quick Ask (/assistant/quick) — the pure half: what the Windows shell's
 * small Ask window may show, and how the page talks to the shell.
 *
 * Quick Ask answers and never approves (founder decision F3/F5): an answer
 * that carries anything to approve — a send draft (`pendingActionIds`), a
 * calendar event draft (`eventDraft`), a mail clean-up plan
 * (`mailActionDraft`) — is shown as text with "Open in Klorn to review"
 * instead of its card, and the review happens in the main window.
 *
 * Import-free so the api vitest suite can pin it.
 */

export const QUICK_ASK_PATH = "/assistant/quick";

/** True when an answer carries something only the main window may review. */
export function needsAppReview(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const meta = metadata as {
    pendingActionIds?: unknown;
    eventDraft?: unknown;
    mailActionDraft?: unknown;
  };
  const ids = Array.isArray(meta.pendingActionIds)
    ? meta.pendingActionIds.filter((id) => typeof id === "string" && id !== "")
    : [];
  return (
    ids.length > 0 ||
    (meta.eventDraft !== null && typeof meta.eventDraft === "object") ||
    (meta.mailActionDraft !== null && typeof meta.mailActionDraft === "object")
  );
}

/** The part of the shell bridge (`window.__klornShell`) Quick Ask uses. */
export interface QuickShell {
  quickHide: () => Promise<unknown>;
  quickHandoff: (conversationId?: string | null) => Promise<unknown>;
  on: (name: string, fn: (detail: unknown) => void) => () => void;
}

/**
 * The shell bridge when this page runs in the Quick Ask window, else null (a
 * browser tab, the main window): the page then works as a plain compact
 * Assistant page and "Open in Klorn" navigates in place.
 */
export function quickShell(scope: unknown): QuickShell | null {
  if (!scope || typeof scope !== "object") return null;
  const shell = (scope as { __klornShell?: unknown }).__klornShell;
  if (!shell || typeof shell !== "object") return null;
  const s = shell as Partial<QuickShell> & { role?: unknown };
  if (s.role !== "quick") return null;
  if (
    typeof s.quickHide !== "function" ||
    typeof s.quickHandoff !== "function" ||
    typeof s.on !== "function"
  ) {
    return null;
  }
  return s as QuickShell;
}

/** Where "Open in Klorn" goes outside the shell: the Assistant page. */
export const HANDOFF_PATH = "/chat";

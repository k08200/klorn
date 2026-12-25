/**
 * Build-time configuration. The API base is resolved once:
 *
 *   VITE_KLORN_API_URL (build env) → dev default http://localhost:3001 → prod.
 */
import { DEV_API_BASE, PROD_API_BASE, validateApiBase } from "./config-shared";

export { DEV_API_BASE, NATIVE_OAUTH_SCHEME, PROD_API_BASE, validateApiBase } from "./config-shared";

export function resolveApiBase(raw: string | undefined, isDev: boolean): string {
  return validateApiBase(raw) ?? (isDev ? DEV_API_BASE : PROD_API_BASE);
}

export const API_BASE = resolveApiBase(import.meta.env.VITE_KLORN_API_URL, import.meta.env.DEV);

/** `vite --mode mock`: the API is the in-app fetch shim (src/api/mock). */
export const MOCK_API = import.meta.env.VITE_KLORN_MOCK === "1";

/**
 * Accounts → This device → Device calendar. Off until the feature exists: the
 * row only opens "Coming soon", which store review can refuse.
 */
export const DEVICE_CALENDAR = import.meta.env.VITE_DEVICE_CALENDAR === "1";

/** Assistant → earlier conversations (screens/assistant/ChatHistorySheet.tsx). Off until switched on. */
export const CHAT_HISTORY = import.meta.env.VITE_CHAT_HISTORY === "1";

/**
 * Edit and Delete on a calendar event (screens/calendar/EventActions.tsx). They
 * change the user's real calendar, so they ship off until tried on one.
 */
export const EVENT_EDIT = import.meta.env.VITE_EVENT_EDIT === "1";

/**
 * Star, Archive and Move to trash in Mail's menus (screens/mail/mailbox-actions.ts).
 * They change the user's real mailbox, so they ship off until switched on;
 * archive and trash also need MAIL_CLEANUP_ENABLED on the server.
 */
export const MAILBOX_ACTIONS = import.meta.env.VITE_MAILBOX_ACTIONS === "1";

/**
 * Report spam and Block sender in the same menus, and Settings → Blocked
 * senders. Off until tried on a real mailbox; each also needs its server flag
 * (MAIL_SPAM_ACTIONS_ENABLED, SENDER_BLOCK_ENABLED).
 */
export const SPAM_BLOCK = import.meta.env.VITE_SPAM_BLOCK === "1";

export const APP_VERSION = "1.0.0";

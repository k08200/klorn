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

/** Settings → Profile and data: name, password, a copy of the data. Off until tried on a real phone. */
export const PROFILE_DATA = import.meta.env.VITE_PROFILE_DATA === "1";

/** Assistant → earlier conversations (screens/assistant/ChatHistorySheet.tsx). Off until switched on. */
export const CHAT_HISTORY = import.meta.env.VITE_CHAT_HISTORY === "1";

/** A prepared mail can be sent from the chat (screens/assistant/SendCards.tsx). Off until switched on. */
export const CHAT_SEND = import.meta.env.VITE_CHAT_SEND === "1";

/**
 * The first run for a user with no mail account (screens/first-run): connect,
 * then see the lanes fill. Off until tried with a real new account.
 */
export const FIRST_RUN = import.meta.env.VITE_FIRST_RUN === "1";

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

/**
 * Settings → Team: invites, members, sharing free/busy and leaving, in the app.
 * Off: the team's settings open on the web, as before.
 */
export const TEAM_ADMIN = import.meta.env.VITE_TEAM_ADMIN === "1";

/**
 * Settings → Connected apps: the apps that can read the user's mail through
 * Klorn. Also needs MCP OAuth on the server, or the row stays hidden.
 */
export const CONNECTED_APPS = import.meta.env.VITE_CONNECTED_APPS === "1";

/**
 * Settings → Lane rules: always put mail from an address or a domain in one
 * lane. Off until tried with a real mailbox.
 */
export const LANE_RULES = import.meta.env.VITE_LANE_RULES === "1";

/**
 * Today's "Customers to reply to" block with "Mark as done"
 * (screens/today/CustomerReplies.tsx). On in the store builds
 * (mobile-release.yml), off by default: without it Today is as before and the
 * list is never requested.
 */
export const CUSTOMER_REPLIES = import.meta.env.VITE_CUSTOMER_REPLIES === "1";

/**
 * Settings → what the assistant may do (screens/settings/AgentModeScreen.tsx).
 * It changes what Klorn does on its own, so it ships off until tried for real.
 */
export const AGENT_MODE = import.meta.env.VITE_AGENT_MODE === "1";

/**
 * Calendar's Day and Week time grids, the List / Day / Week switch and the year
 * (screens/calendar/TimeGrid.tsx, YearGrid.tsx). Reading only; off until tried on a phone.
 */
export const CALENDAR_GRID = import.meta.env.VITE_CALENDAR_GRID === "1";

export const APP_VERSION = "1.0.0";

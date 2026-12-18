/**
 * The chat card types this web app renders, sent as `cards` with every turn
 * (POST /api/chat/conversations/:id/messages). A type left out is replaced by
 * a line in the reply saying where to confirm (routes/chat-conversations.ts).
 */
import { MAIL_ACTION_CARD } from "./chat-mail-card";

/** An edit / delete calendar card (`eventDraft` with a `kind`), rendered by EventDraftCard. */
export const EVENT_CHANGE_CARD = "eventChange";

export const CHAT_CARDS: string[] = [MAIL_ACTION_CARD, EVENT_CHANGE_CARD];

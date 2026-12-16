/**
 * Chat assistant wire contract (docs/design/redesign-2026-12/chat-assistant.md
 * §12 Phase A): the turn event stream, the sources and steps stored on an
 * assistant message, the conversation list, and the pending-draft edit.
 *
 * Every field here is additive. A client that sends none of the new request
 * fields and no `Accept: text/event-stream` gets exactly the responses it got
 * before.
 */

/** What a step of a turn did, for the step trace (StepTrace) icon and copy. */
export type ChatStepKind =
  | "search"
  | "read"
  | "read_thread"
  | "calendar"
  | "draft"
  | "cleanup"
  | "other";

/** One tool step of a turn, as stored in `metadata.steps` (CHAT_STEPS_ENABLED). */
export interface ChatStep {
  /** Unique within the turn ("t1", "t2", …). */
  id: string;
  kind: ChatStepKind;
  /** English fallback label ("Searched mail"); clients localize by `kind`. */
  label: string;
  /** Results the step returned (mails found, messages in a thread), when countable. */
  count?: number;
  /** The inbox the step was limited to, when the model named one. */
  account?: string;
  /** Wall-clock duration of the step. */
  ms: number;
}

/**
 * A mail the turn read, as stored in `metadata.sources` (CHAT_SOURCES_ENABLED).
 * The reply cites it inline as `[S1]`; clients number the cited ones in order
 * of first appearance. `cited: false` = read but not cited (the Sources "+N").
 */
export interface ChatSource {
  /** "S1" … "S20". Stable within the message. */
  ref: string;
  /** The id the tool returned (Klorn's EmailMessage id, or the provider id for an unsynced mail). */
  emailId: string;
  threadId: string | null;
  /** The connected inbox the mail is in, when known. */
  account: string | null;
  from: string;
  subject: string;
  /** ISO 8601 (or the raw Date header for a live provider read). */
  date: string;
  cited: boolean;
}

/** Turn event stream (`Accept: text/event-stream` on POST …/messages, CHAT_STEPS_ENABLED). */
export type ChatTurnEvent =
  | {
      type: "step.start";
      data: {
        id: string;
        kind: ChatStepKind;
        label: string;
        count?: number;
        account?: string;
      };
    }
  | { type: "step.end"; data: { id: string; count?: number; ms: number } }
  | { type: "sources"; data: { items: ChatSource[] } }
  | { type: "card"; data: { kind: "event" | "mailAction" | "send"; id: string } }
  | { type: "done"; data: ChatDoneEventData }
  | { type: "error"; data: { code: string; message?: string } };

/** The `done` event: the stored reply's id plus the same body the JSON route answers. */
export interface ChatDoneEventData extends ChatSendMessageResponse {
  /** The stored ASSISTANT message, or null when persisting it failed. */
  messageId: string | null;
}

/** One SSE frame as the client parses it: `id: <seq>`, `event: <type>`, `data: <json>`. */
export interface ChatTurnEventFrame {
  seq: number;
  event: ChatTurnEvent;
}

/** Extra context a question can carry (A7). `emailId` stays accepted. */
export interface ChatMessageContext {
  emailId?: string;
  /** Up to 20 mails (multi-select "Ask about n selected"). */
  emailIds?: string[];
  threadId?: string;
  eventId?: string;
  /** Ask about today's briefing. */
  briefing?: boolean;
}

export interface ChatSendMessageRequest {
  text: string;
  context?: ChatMessageContext | null;
  /** Card types the client renders (`mailAction`). */
  cards?: string[];
}

/** The JSON body of POST …/messages (unchanged; also `done`'s payload). */
export interface ChatSendMessageResponse {
  reply: string;
  eventDraft: unknown;
  mailActionDraft?: unknown;
  pendingActionIds: string[];
  sources?: ChatSource[];
  steps?: ChatStep[];
  /** True when the user stopped the turn (POST …/turn/cancel). */
  cancelled?: boolean;
  error?: string;
  errorCode?: string;
}

/** The chat-owned keys of a stored ASSISTANT message's `metadata`. */
export interface ChatAssistantMessageMetadata {
  source: "chat";
  eventDraft?: unknown;
  mailActionDraft?: unknown;
  pendingActionIds?: string[];
  sources?: ChatSource[];
  steps?: ChatStep[];
  cancelled?: boolean;
  turnError?: string;
  turnErrorCode?: string;
}

export interface ChatConversationSummary {
  id: string;
  title: string | null;
  pinned: boolean;
  updatedAt: string;
}

/** GET /api/chat/conversations?q=&cursor=&pinned= */
export interface ChatConversationListResponse {
  conversations: ChatConversationSummary[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

/** PATCH /api/chat/conversations/:id (CHAT_PANEL_V2). */
export interface ChatConversationPatchRequest {
  /** 1–120 characters; null clears it (the next turn sets an auto title again). */
  title?: string | null;
  pinned?: boolean;
}

/** POST /api/chat/conversations/:id/turn/cancel (CHAT_STEPS_ENABLED). */
export interface ChatTurnCancelResponse {
  /** False when no turn was running. */
  cancelled: boolean;
}

/** PATCH /api/chat/pending-actions/:id (CHAT_DRAFT_EDIT_ENABLED; PENDING send_email only). */
export interface ChatPendingDraftPatchRequest {
  to?: string;
  subject?: string;
  body?: string;
}

export interface ChatPendingDraftPatchResponse {
  id: string;
  toolArgs: { to: string; subject: string; body: string; in_reply_to_email_id?: string };
  reasoning: string;
}

/**
 * GET /api/chat/features: the chat redesign flags open to the caller
 * (CHAT_PANEL_V2, CHAT_STEPS_ENABLED, CHAT_SOURCES_ENABLED,
 * CHAT_DRAFT_EDIT_ENABLED). A client that gets a 404 (an older API) treats
 * every one as off.
 */
export interface ChatFeaturesResponse {
  panelV2: boolean;
  steps: boolean;
  sources: boolean;
  draftEdit: boolean;
}

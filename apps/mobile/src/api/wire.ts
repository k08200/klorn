/**
 * Wire shapes the mobile app reads that are NOT (yet) in @klorn/contract.
 * Each mirrors a server response field-for-field for the fields read here,
 * with the route it comes from. They are candidates to move into
 * packages/contract (open question in apps/mobile/README.md) — until then a
 * server change here is not caught by the compiler, so keep them minimal.
 */
import type { LiveTier, SendReceiptWire } from "@klorn/contract";

/** `user` on POST /api/auth/login, /register and GET /api/auth/me. */
export interface MeUser {
  id: string;
  email: string;
  name: string | null;
  plan: string;
  role?: string;
  entitled?: boolean;
  paywalled?: boolean;
  /** GET /me only — the user's IANA zone (AutomationConfig.timezone). */
  timezone?: string;
  hasAnyMailSource?: boolean;
  googleConnected?: boolean;
  googleNeedsReconnect?: boolean;
  /** Server flag (P12): the drive and at least one of its sources are on. */
  files?: boolean;
  /** Server flag (TEAM_MODE_ENABLED): /api/teams answers; else 403 TEAM_REQUIRED. */
  teamMode?: boolean;
  /**
   * Server flag (TEAMS_ENABLED, cohort-aware): the /api/orgs routes answer
   * this user; else they 404. The sidebar's Me / Team switch needs it.
   */
  teams?: boolean;
  /**
   * Server flag (SHELL_V3 on UNIFIED_HOME, cohort-aware): GET
   * /api/today/needs-you answers this user — the app's one number badge.
   */
  shellV3?: boolean;
  /**
   * Server flag (MAIL_CLEANUP_ENABLED, cohort-aware): /api/email/actions answers
   * this user — recorded archive / trash with a server-side undo.
   */
  mailCleanup?: boolean;
  /** Server flag (MAIL_SPAM_ACTIONS_ENABLED on MAIL_CLEANUP_ENABLED): `spam` is an action too. */
  mailSpamActions?: boolean;
  /** Server flag (SENDER_BLOCK_ENABLED on both above): /api/email/senders/blocks answers this user. */
  senderBlock?: boolean;
}

export type SenderBlockScope = "SENDER" | "DOMAIN";
export type SenderBlockMode = "SPAM" | "TRASH" | "ARCHIVE";

/** routes/email-sender-blocks.ts — one block; it covers every connected account. */
export interface SenderBlockWire {
  id: string;
  scope: SenderBlockScope;
  /** The bare address, or the bare domain. */
  value: string;
  mode: SenderBlockMode;
  appliedCount: number;
}

/** How much mail already in Klorn a block would move (`truncated`: only the newest). */
export interface BlockPreviewSide {
  value: string;
  count: number;
  truncated: boolean;
}

export interface BlockPreviewWire {
  sender: BlockPreviewSide;
  /** Null when the domain cannot be blocked (a public mailbox domain, or the user's own). */
  domain: BlockPreviewSide | null;
}

export interface BlockCreatedWire {
  block: SenderBlockWire;
  /** What happened to the mail already here; null when that was not asked. */
  existing:
    | { status: "DONE" | "PARTIAL" | "FAILED" | "RUNNING"; requested: number; succeeded: number }
    | { status: "NONE" | "BUSY" | "ERROR" }
    | null;
}

/** POST /api/email/actions for one mail (mail/mail-actions.ts ExecuteResult). */
export interface MailMoveAnswer {
  success: boolean;
  data?: {
    batchId: string | null;
    /** RUNNING: accepted, but the server could not confirm the mailbox yet. */
    status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED";
    succeeded: number;
    failed: Array<{ id: string; code: string }>;
  };
}

/** POST /api/email/actions/:batchId/undo — `restored` is absent while it still runs (202). */
export interface MailUndoAnswer {
  success: boolean;
  data?: { restored?: number };
}

/** POST /api/auth/login (200) and /register (201). */
export interface LoginResponse {
  token: string;
  user: MeUser;
}

/** GET /api/auth/me. */
export interface MeResponse {
  user: MeUser;
}

/** GET /api/auth/desktop-nonce?challenge= */
export interface DesktopNonceResponse {
  nonce: string;
}

/** GET /api/auth/desktop-token/:nonce — 202 {status:"pending"} or 200 {status:"ok", token}. */
export type DesktopTokenResponse = { status: "pending" } | { status: "ok"; token: string };

/** POST /api/auth/exchange-code */
export interface ExchangeCodeResponse {
  token: string;
}

/**
 * One row of GET /api/calendar?start=&end= (`events`). Same fields the web
 * Today reads (packages/web/src/app/today/model.ts CalendarEventWire), plus
 * meetingLink, which the "Join" button opens.
 */
export interface CalendarEventWire {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  location: string | null;
  meetingLink?: string | null;
  description?: string | null;
  allDay: boolean;
  color?: string | null;
  /** CalendarProvider: GOOGLE, OUTLOOK, ICLOUD, NAVER, DEVICE, LOCAL. */
  provider?: string;
  /** Which LinkedCalendarAccount the row was synced from; null = the primary calendar. */
  sourceAccountId?: string | null;
  /** The linked account's label, on a linked calendar's event only. */
  sourceLabel?: string;
  readOnly?: true;
}

export interface CalendarEventsResponse {
  events: CalendarEventWire[];
}

/** One row of GET /api/chat/pending-actions (routes/chat-pending-actions.ts). */
export interface PendingActionWire {
  id: string;
  conversationId: string;
  conversationTitle: string | null;
  status: string;
  toolName: string;
  /** Tool arguments: an object (JSONB), or a JSON string on older rows. */
  toolArgs: unknown;
  targetLabel: string | null;
  reasoning: string | null;
  result: string | null;
  createdAt: string;
  /** How it ended (agentcore/approval-outcome.ts). These three are absent on an older server. */
  outcome?: string;
  /** The version of a prepared mail; sent back with the approval. */
  draftVersion?: string | null;
  /** The account a mail leaves from: "primary", a linked inbox id, or null when unknown. */
  fromInbox?: string | null;
}

export interface PendingActionsResponse {
  actions: PendingActionWire[];
}

/** The fields of GET /api/email/:id the reader will read (routes/email.ts). */
export interface EmailDetailWire {
  id: string;
  gmailId: string;
  threadId: string | null;
  from: string;
  senderEmail: string | null;
  to: string;
  cc?: string | null;
  subject: string;
  snippet: string | null;
  /** Plain-text body as served (serveBody). */
  body: string | null;
  date: string;
  isRead: boolean;
  isStarred: boolean;
  summary: string | null;
  keyPoints: string[];
  needsReply: boolean;
  needsReplyReason?: string | null;
  attachmentCount: number;
  tier?: LiveTier | null;
  /**
   * Sanitized HTML (server sanitize-html allowlist) for clients that render
   * mail as designed; null for genuinely plain mail. The reader sanitizes it
   * again (screens/mail/mail-html.ts) and shows it in a script-less frame.
   */
  renderHtml?: string | null;
  /** Stored attachment rows (mail/email-attachments.ts EmailAttachmentView). */
  attachments?: EmailAttachmentWire[];
  /** A reply written ahead of time (proactive drafts); null once answered. */
  proactiveDraft?: string | null;
  labels?: string[];
  /** This mail can be forwarded (WEB_FORWARD); absent or false = no Forward button. */
  canForward?: boolean;
}

/** GET /api/email/:id/forward (routes/email-forward.ts): what leaves under the note. */
export interface ForwardPreviewWire {
  subject: string;
  text: string;
  /** False when Klorn holds only the start of the mail, so `text` is cut. */
  complete: boolean;
  textHash: string;
}

// ── Calendar · Assistant · Files · Accounts · Settings · Push · Plans ─────

/**
 * An event the user confirms before anything is written: the body of
 * POST /api/calendar (routes/calendar.ts — Pro-gated, the approval gate that
 * also sends invitations), and the assistant's `eventDraft`
 * (agentcore/chat-engine.ts EventDraft).
 */
export interface EventDraftWire {
  title: string;
  startTime: string;
  endTime: string;
  location?: string;
  description?: string;
  /** Invitees; saving the draft is what sends the invitations. */
  attendees?: string[];
  /**
   * All-day: true. Then startTime/endTime may be dates ("2027-06-01", end
   * exclusive) rather than instants (calendar plan 2026-12-18, D2).
   */
  allDay?: boolean;
  /** Minutes before the start to remind (0 = at the start); absent = none. */
  reminderMinutes?: number;
  /**
   * Chat cards only: the id the API minted with the message. Posting it back
   * saves the card at most once, however often Save is tapped.
   */
  draftId?: string;
  /** Chat cards only: set once the card was saved (it reads Saved after a reload). */
  savedEventId?: string;
}

/**
 * The assistant's `eventDraft` slot also carries edit and delete cards
 * (`kind: "update" | "delete"`, agentcore/chat-engine.ts EventChangeDraft),
 * which this app does not apply. Only a create draft is offered for saving:
 * anything else, or a shape that is missing its times, is no card.
 */
export function createDraftOf(value: unknown): EventDraftWire | null {
  if (typeof value !== "object" || value === null) return null;
  const draft = value as Record<string, unknown>;
  if ("kind" in draft) return null;
  if (
    typeof draft.title !== "string" ||
    typeof draft.startTime !== "string" ||
    typeof draft.endTime !== "string"
  ) {
    return null;
  }
  return value as EventDraftWire;
}

/**
 * The POST /api/calendar body for a draft: only the fields the save route
 * reads. A stored chat card also carries the server's `timeZone` (and
 * `savedEventId` / `savedAt`); `timeZone` is a CALENDAR_V2 field
 * (routes/calendar-v2-writes.ts V2_FIELDS), so sending the whole card routed a
 * V2 user's save to the path that ignores `draftId` and the reminder — a second
 * tap wrote a second event. The web card sends the same allow-list.
 */
export function saveBodyOf(draft: EventDraftWire): EventDraftWire {
  const body: EventDraftWire = {
    title: draft.title,
    startTime: draft.startTime,
    endTime: draft.endTime,
  };
  if (typeof draft.location === "string" && draft.location) body.location = draft.location;
  if (typeof draft.description === "string" && draft.description) {
    body.description = draft.description;
  }
  if (Array.isArray(draft.attendees)) {
    const attendees = draft.attendees.filter((a): a is string => typeof a === "string");
    if (attendees.length > 0) body.attendees = attendees;
  }
  if (draft.allDay === true) body.allDay = true;
  if (typeof draft.reminderMinutes === "number") body.reminderMinutes = draft.reminderMinutes;
  if (typeof draft.draftId === "string" && draft.draftId) body.draftId = draft.draftId;
  return body;
}

/** GET /api/chat/conversations (routes/chat-conversations.ts), newest first. */
export interface ConversationWire {
  id: string;
  title: string | null;
  updatedAt: string;
}

export interface ConversationsResponse {
  conversations: ConversationWire[];
}

/** One row of GET /api/chat/conversations/:id/messages. */
export interface ChatMessageWire {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  metadata: {
    /** A create draft, or an edit/delete card this app skips: read it through createDraftOf. */
    eventDraft?: unknown;
    /** A mail clean-up to confirm or undo: read it through readMailCard (screens/assistant). */
    mailActionDraft?: unknown;
    /** The mail this reply proposes to send: read through pendingActionIdsOf. */
    pendingActionIds?: unknown;
    turnError?: string;
    /** Why the turn stopped, as ChatTurnResponse.errorCode (stored by the API; absent on older servers). */
    turnErrorCode?: string;
    source?: string;
    actionRejected?: boolean;
  } | null;
  createdAt: string;
}

export interface ChatMessagesResponse {
  messages: ChatMessageWire[];
}

/** POST /api/chat/conversations/:id/messages — one model turn. */
export interface ChatTurnResponse {
  reply: string;
  eventDraft: EventDraftWire | null;
  error?: string;
  /**
   * Why the turn ended without an answer, when the server says so:
   * DAILY_COST_CAP_FREE (free allowance used up) or DAILY_COST_CAP. `reply`
   * then holds the server's English text; the app shows its own line
   * (screens/assistant/model.ts chatCapNotice). Absent on older servers.
   */
  errorCode?: string;
}

/** POST /api/chat/pending-actions/:id/approve (routes/chat-pending-actions.ts). */
export interface ApproveActionResponse {
  success: boolean;
  result?: string;
  queued?: boolean;
}

/** Any account-link start: POST …/link-inbox, /google/start, /drive/google/link. */
export interface LinkStartResponse {
  url: string;
}

/** POST /api/auth/link/complete — the web path the old callback redirected to. */
export interface LinkCompleteResponse {
  next: string;
}

/** GET /api/{naver,icloud,generic}-imap/status (routes/imap-connect.ts). */
export interface ImapStatusWire {
  canConnect: boolean;
  connected: boolean;
  accounts: Array<{
    email: string;
    host: string | null;
    connectedAt: string;
    lastSyncedAt: string | null;
    needsReconnect: boolean;
  }>;
}

/** POST /api/{naver,icloud,generic}-imap/connect — 400 carries `{ ok:false, message }`. */
export interface ImapConnectResponse {
  ok: boolean;
  message?: string;
  email?: string;
  host?: string;
  firstSync?: boolean;
}

/** GET /api/auth/{google,outlook}/linked-calendars, /api/caldav-calendar/linked-calendars. */
export interface LinkedCalendarsResponse {
  accounts: Array<{
    id: string;
    email: string;
    displayName?: string | null;
    provider?: string;
    createdAt?: string;
    needsReconnect?: boolean;
  }>;
}

/** The notification fields of GET / PATCH /api/automations (routes/automations.ts). */
export interface NotificationSettingsWire {
  notifyEmailUrgent: boolean;
  notifyMeeting: boolean;
  notifyAgentProposal: boolean;
  notifyDailyBriefing: boolean;
  notifyTaskDue: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  /** The language Klorn writes its own notifications in — not the app language. */
  notificationLanguage: string;
  notificationLanguages: string[];
  timezone: string;
  /**
   * Attention engine v3 daily interrupt budget — present only for a user under
   * the policy (routes/automations.ts interruptBudgetFields). null = default.
   */
  interruptBudget?: number | null;
  interruptBudgetDefault?: number | null;
  interruptBudgetMax?: number;
  /** The background assistant, and SHADOW | SUGGEST | AUTO (agentcore/agent-mode.ts). */
  autonomousAgent?: boolean;
  agentMode?: string;
}

/** GET /api/billing/status (routes/billing.ts) — the fields Plans reads. */
export interface BillingStatusWire {
  plan: string;
  planName: string;
  subscriptionStatus: string | null;
  renewsAt: string | null;
  cancelAt: string | null;
  messageLimit?: number | null;
  messageCount?: number;
  /** MOBILE_PURCHASES_ENABLED reaches this user. Absent on an older server = closed. */
  mobilePurchasesOpen?: boolean;
}

/** One attachment on GET /api/email/:id (mail/email-attachments.ts EmailAttachmentView). */
export interface EmailAttachmentWire {
  id: string;
  emailId: string;
  filename: string;
  mimeType: string;
  size: number | null;
  /** The AI summary of the file, when analysis ran. Model output: render as text, never markup. */
  summary: string | null;
  category: string | null;
  analysisStatus: string;
}

/** GET /api/email/:id/thread-brief (routes/email.ts, mail/thread-brief.ts). */
export interface ThreadBriefWire {
  whyNow: string;
  asks: string[];
  weOwe: string | null;
  theyOwe: string | null;
  stance: string | null;
  messageCount: number;
  lastMessageAt: string | null;
}

export interface ThreadBriefResponse {
  brief: ThreadBriefWire | null;
}

/** GET /api/email/:id/sender-dossier (routes/email.ts, mail/sender-dossier.ts). */
export interface SenderDossierWire {
  summary: string;
  openThreads: string[];
  lastPromise: string | null;
  emailCount: number;
  lastEmailAt: string | null;
}

/** POST /api/email/:id/reply-draft (routes/email-replies.ts). */
export interface ReplyDraftResponse {
  to: string;
  subject: string;
  body: string;
}

/**
 * POST /api/email/:id/reply and POST /api/email/send — the provider's answer
 * (mail/providers/types.ts SendMailResult, success branch). `to` is echoed by
 * /reply only: the address the server actually sent to.
 */
export interface SendMailResponse {
  success: true;
  messageId?: string | null;
  threadId?: string | null;
  to?: string;
  threaded?: boolean;
  /**
   * The server's deterministic-floor receipt (mail/send-receipt.ts): present
   * only while MANUAL_SEND_RECEIPTS_ENABLED is on. Absent = the app shows the
   * hash it computed itself on the device.
   */
  receipt?: SendReceiptWire;
}

/** POST /api/email/:id/gmail-draft — the draft saved in the mail account. */
export interface SavedDraftResponse {
  success?: boolean;
  draftId?: string | null;
}

/** GET /api/email/:id/reader-context (routes/email-lanes.ts; dark unless MAIL_V2). */
export type { EmailReaderContextResponse } from "@klorn/contract";

/**
 * Subscriptions (routes/email-subscriptions.ts, dark unless
 * BULK_UNSUBSCRIBE_ENABLED). Not on main's contract yet — mirrored from the
 * branch that adds the route, field for field.
 */
export type EmailUnsubscribeMethod = "one-click" | "mailto" | "link";

export interface EmailSubscriptionWire {
  /** Normalized sender address. */
  sender: string;
  displayName: string | null;
  /** null = the primary account. Never merged across accounts. */
  linkedInboxAccountId: string | null;
  accountLabel: string | null;
  count: number;
  unreadCount: number;
  lastReceivedAt: string;
  method: EmailUnsubscribeMethod;
}

export interface EmailSubscriptionsResponse {
  subscriptions: EmailSubscriptionWire[];
  windowDays: number;
}

export type EmailSubscriptionUnsubscribeResponse = (
  | { method: "one-click" | "mailto"; done: true }
  | { method: "link"; done: false; url: string }
) & {
  archived: number;
  archiveFailed: number;
};

/** The fields of GET /api/email/:id that Files reads for the "Mail attachments" source. */
export interface AttachmentMailWire {
  id: string;
  from: string;
  subject: string;
  date: string;
  attachments?: EmailAttachmentWire[];
}

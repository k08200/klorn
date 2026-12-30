/**
 * Typed endpoints — every route the mobile app calls, in one place, with the
 * server file that answers it. Shapes come from @klorn/contract where the
 * contract has them, else from ./wire.ts.
 */
import type {
  ApplyTierPinsRequest,
  ApplyTierPinsResponse,
  AttentionByEmailDismissResponse,
  AttentionByEmailSnoozeResponse,
  AuthProvidersResponse,
  BriefingStatus,
  CalendarBusyDaysResponse,
  CalendarRsvpAnswer,
  CalendarRsvpStatus,
  CancelHeldSendResponse,
  ChatConversationListResponse,
  ComposeDraftRequest,
  ComposeDraftResponse,
  ConnectedAppsResponse,
  CustomerRepliesResponse,
  CustomerReplyDoneRequest,
  CustomerReplyDoneResponse,
  DailyReceipt,
  DisconnectAppResponse,
  DriveDownloadResponse,
  DriveFileResponse,
  DriveFilesListResponse,
  DriveLimitsResponse,
  DriveProviderWire,
  DriveSummarizeResponse,
  DriveUploadResponse,
  EmailLaneCountsResponse,
  EmailListResponse,
  EmailReaderContextResponse,
  FirewallResponse,
  ForwardEmailRequest,
  ForwardEmailResponse,
  GoogleDriveAccountsResponse,
  HeldSendResponse,
  HeldSendStatusResponse,
  InboxesResponse,
  LaneOverrideByEmailResponse,
  LaneOverrideUndoResponse,
  LiveTier,
  MobileUpdateResponse,
  NeedsYouResponse,
  OrgInvitesResponse,
  OrgMembersResponse,
  OrgViewResponse,
  RecipientsResponse,
  SendEmailRequest,
  TeamAvailabilityResponse,
  TeamsListResponse,
  TierPinInput,
  TierPinsListResponse,
} from "@klorn/contract";
import { NATIVE_OAUTH_SCHEME } from "../config";
import {
  type ConfirmAnswer,
  MAIL_ACTION_CARD,
  type UndoAnswer,
} from "../screens/assistant/mail-card-model";
import type { EventPatch } from "../screens/calendar/edit-model";
import { type ApiClient, ApiError, type RequestOptions } from "./client";
import type {
  ApproveActionResponse,
  AttachmentMailWire,
  BillingStatusWire,
  BlockCreatedWire,
  BlockPreviewWire,
  CalendarEventsResponse,
  CalendarEventWire,
  ChatMessagesResponse,
  ChatTurnResponse,
  ConversationsResponse,
  ConversationWire,
  DesktopNonceResponse,
  DesktopTokenResponse,
  EmailDetailWire,
  EmailSubscriptionsResponse,
  EmailSubscriptionUnsubscribeResponse,
  EventDraftWire,
  ExchangeCodeResponse,
  ForwardPreviewWire,
  ImapConnectResponse,
  ImapStatusWire,
  LinkCompleteResponse,
  LinkedCalendarsResponse,
  LinkStartResponse,
  LoginResponse,
  MailMoveAnswer,
  MailUndoAnswer,
  MeResponse,
  NotificationSettingsWire,
  PendingActionsResponse,
  ReplyDraftResponse,
  SavedDraftResponse,
  SenderBlockMode,
  SenderBlockScope,
  SenderBlockWire,
  SenderDossierWire,
  SendMailResponse,
  ThreadBriefResponse,
} from "./wire";
import { saveBodyOf } from "./wire";

/** The IMAP-connected providers and their route prefixes (routes/imap-connect.ts). */
export type ImapKind = "naver" | "icloud" | "generic";

/** Every account-link start asks the callback to relay to the app (routes/link-handoff.ts). */
const LINK_RELAY = `?appScheme=${encodeURIComponent(NATIVE_OAUTH_SCHEME)}`;

/** A lane filter as Mail's list takes it (`tier=`): a live lane or ALL. */
export type LaneFilter = LiveTier | "ALL";

/** `inbox=` scope: every account, the primary one, or a linked inbox id. */
export type InboxScope = "all" | "primary" | (string & {});

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const s = search.toString();
  return s ? `?${s}` : "";
}

export function endpoints(api: ApiClient) {
  return {
    auth: {
      /** routes/auth.ts GET /providers — which sign-in buttons this deployment has. */
      providers: (o?: RequestOptions) =>
        api.get<AuthProvidersResponse>("/api/auth/providers", { anonymous: true, ...o }),
      /** routes/mobile-update.ts GET /update — is this installed version too old? */
      mobileUpdate: () => api.get<MobileUpdateResponse>("/api/mobile/update", { anonymous: true }),
      /** routes/auth.ts POST /login */
      login: (email: string, password: string) =>
        api.post<LoginResponse>("/api/auth/login", { email, password }, { anonymous: true }),
      /**
       * routes/auth.ts POST /register — email sign-up (201 { token, user }).
       * 403 while BETA_GATE_ENABLED keeps sign-up to approved waitlist
       * addresses, 409 for a registered address, 400 for a short password,
       * 429 after 5 tries in 15 minutes.
       */
      register: (email: string, password: string, name?: string) =>
        api.post<LoginResponse>(
          "/api/auth/register",
          { email, password, ...(name ? { name } : {}) },
          { anonymous: true },
        ),
      /** routes/auth.ts GET /signup-status — false while sign-up is invite-only (BETA_GATE). */
      signupStatus: (o?: RequestOptions) =>
        api.get<{ open: boolean }>("/api/auth/signup-status", { anonymous: true, ...o }),
      /** routes/auth.ts GET /me */
      me: (o?: RequestOptions) => api.get<MeResponse>("/api/auth/me", o),
      /**
       * routes/auth.ts POST /init-sync — the first Gmail and calendar sync right
       * after connecting Google (the web calls it too); { synced: false } without Google.
       */
      initSync: () => api.post<{ synced: boolean }>("/api/auth/init-sync"),
      /** routes/auth.ts POST /logout — drops this device's session row. */
      logout: () => api.post<{ success: boolean }>("/api/auth/logout"),
      /** routes/auth.ts GET /desktop-nonce — PKCE challenge required. */
      desktopNonce: (challenge: string) =>
        api.get<DesktopNonceResponse>(`/api/auth/desktop-nonce${query({ challenge })}`, {
          anonymous: true,
        }),
      /** routes/auth.ts GET /desktop-token/:nonce — the PKCE-bound poll (browser fallback). */
      desktopToken: async (nonce: string, verifier: string) => {
        const { data } = await api.request<DesktopTokenResponse>(
          "GET",
          `/api/auth/desktop-token/${encodeURIComponent(nonce)}`,
          undefined,
          { anonymous: true, headers: { "x-desktop-verifier": verifier } },
        );
        return data;
      },
      /** routes/auth.ts POST /exchange-code — the relay's one-time code → JWT. */
      exchangeCode: (code: string) =>
        api.post<ExchangeCodeResponse>("/api/auth/exchange-code", { code }, { anonymous: true }),
      /**
       * The URL the system browser opens for a social login (routes/auth.ts
       * GET /google/login, routes/social-auth.ts GET /apple/login). The
       * `appScheme` asks the callback to relay to the app's custom scheme.
       */
      socialLoginUrl: (provider: "google" | "apple", nonce: string, appScheme?: string) =>
        `${api.baseUrl}/api/auth/${provider}/login${query({ source: "desktop", nonce, appScheme })}`,
    },
    mail: {
      /** routes/inbox/firewall GET / — open attention items by lane, with reasons. */
      firewall: (inbox?: InboxScope, o?: RequestOptions) =>
        api.get<FirewallResponse>(`/api/inbox/firewall${query({ inbox })}`, o),
      /** routes/email-lanes.ts GET /lane-counts (dark unless MAIL_V2 or UNIFIED_HOME). */
      laneCounts: (inbox?: InboxScope, o?: RequestOptions) =>
        api.get<EmailLaneCountsResponse>(`/api/email/lane-counts${query({ inbox })}`, o),
      /**
       * routes/email.ts GET / — the paged list; `tier` honoured while a lane
       * reader is on. Always `hideHandled=1`: mail whose attention item is Done
       * (DISMISSED) or still under a Later (SNOOZED) is left out by the server,
       * so a Done on one device is gone on the others too.
       */
      list: (
        params: { tier?: LaneFilter; page?: number; inbox?: InboxScope; search?: string },
        o?: RequestOptions,
      ) =>
        api.get<EmailListResponse>(
          `/api/email${query({
            search: params.search?.trim(),
            page: params.page ?? 1,
            inbox: params.inbox === "all" ? undefined : params.inbox,
            tier: params.tier,
            hideHandled: 1,
          })}`,
          o,
        ),
      /** routes/email.ts GET /:id */
      detail: async (id: string, o?: RequestOptions) => {
        const path = `/api/email/${encodeURIComponent(id)}`;
        const mail = await api.get<EmailDetailWire | { error: string }>(path, o);
        // A mail that is gone is answered 200 { error }, not 404.
        if (!("id" in mail) && "error" in mail)
          throw new ApiError("http", 404, `HTTP 404: ${path}`, mail.error);
        return mail;
      },
      /** routes/email.ts GET /inboxes — the connected accounts ("inboxes"). */
      inboxes: (o?: RequestOptions) => api.get<InboxesResponse>("/api/email/inboxes", o),
      /**
       * routes/email-lanes.ts GET /:id/reader-context — lane + tierReason + the
       * mail's neighbours in the list view (dark 404 unless MAIL_V2; the reader
       * then falls back to the firewall item and the cached list).
       */
      readerContext: (
        id: string,
        view: { tier: LaneFilter; inbox: InboxScope; search?: string },
        o?: RequestOptions,
      ) =>
        api.get<EmailReaderContextResponse>(
          `/api/email/${encodeURIComponent(id)}/reader-context${query({
            tier: view.tier,
            inbox: view.inbox === "all" ? undefined : view.inbox,
            search: view.search?.trim(),
          })}`,
          o,
        ),
      /**
       * routes/email.ts POST /sync — pull-to-refresh: new mail from the primary
       * account and every linked inbox. Answers 200 with `{ error }` on a dead
       * token, so the caller treats `error` as a failure.
       */
      sync: () =>
        api.post<{ newCount?: number; synced?: number; error?: string }>("/api/email/sync"),
      /**
       * routes/email-mutations.ts PATCH /:id/read — reading is a GET and side-effect
       * free; marking read is this explicit write (synced to the mail's own account).
       */
      markRead: (id: string, isRead = true) =>
        api.request<{ success?: boolean }>("PATCH", `/api/email/${encodeURIComponent(id)}/read`, {
          isRead,
        }),
      /**
       * Star, move and undoMove change the user's own mailbox; the server
       * resolves the mail's account from its row. Star is
       * routes/email-mutations.ts PATCH /:id/star, 501 = the provider cannot.
       */
      star: (id: string, isStarred: boolean) =>
        api.request<{ success?: boolean }>("PATCH", `/api/email/${encodeURIComponent(id)}/star`, {
          isStarred,
        }),
      /**
       * routes/email-actions.ts (MAIL_CLEANUP_ENABLED, /me `mailCleanup`): the
       * server records the move and can undo it. A 200 can still be a refusal:
       * read `succeeded` and `failed[].code`. Trash is never a permanent delete.
       */
      move: (id: string, action: "archive" | "trash" | "spam") =>
        api.post<MailMoveAnswer>("/api/email/actions", { action, ids: [id] }),
      undoMove: (batchId: string) =>
        api.post<MailUndoAnswer>(`/api/email/actions/${encodeURIComponent(batchId)}/undo`),
      /** routes/email.ts GET /:id/thread-brief — "why did they write now" ({brief:null} for IMAP). */
      threadBrief: (id: string, lang: "ko" | "en", o?: RequestOptions) =>
        api.get<ThreadBriefResponse>(
          `/api/email/${encodeURIComponent(id)}/thread-brief${query({ lang })}`,
          o,
        ),
      /** routes/email.ts GET /:id/sender-dossier — relationship context (503 without an AI key). */
      senderDossier: (id: string, lang: "ko" | "en", o?: RequestOptions) =>
        api.get<SenderDossierWire>(
          `/api/email/${encodeURIComponent(id)}/sender-dossier${query({ lang })}`,
          o,
        ),
      /**
       * routes/email-attachments.ts GET /:id/attachments/:attachmentId/download —
       * bytes from the mail's OWN account (linked inbox included). Authenticated,
       * so the reader fetches it and hands the blob to the OS.
       */
      attachmentPath: (id: string, attachmentId: string) =>
        `/api/email/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}/download`,
    },
    /**
     * routes/email-sender-blocks.ts (SENDER_BLOCK_ENABLED, /me `senderBlock`).
     * The mail id names the sender: an address never goes in a URL.
     */
    senderBlocks: {
      list: async (o?: RequestOptions) =>
        (await api.get<{ data: { blocks: SenderBlockWire[] } }>("/api/email/senders/blocks", o))
          .data.blocks,
      preview: async (emailId: string, o?: RequestOptions) =>
        (
          await api.post<{ data: BlockPreviewWire }>(
            "/api/email/senders/blocks/preview",
            { emailId },
            o,
          )
        ).data,
      create: async (block: {
        emailId: string;
        scope: SenderBlockScope;
        mode: SenderBlockMode;
        applyToExisting: boolean;
      }) => (await api.post<{ data: BlockCreatedWire }>("/api/email/senders/blocks", block)).data,
      /** `restoreMoved` also brings back what this block moved in the last 30 days. */
      remove: async (id: string, restoreMoved: boolean) =>
        (
          await api.del<{ data: { restoring: number } }>(
            `/api/email/senders/blocks/${encodeURIComponent(id)}${query({ restoreMoved: restoreMoved ? "true" : undefined })}`,
          )
        ).data,
    },
    /** routes/mcp-oauth-grants.ts — a plain 404 while MCP OAuth is off on the server. */
    connectedApps: {
      list: (o?: RequestOptions) => api.get<ConnectedAppsResponse>("/api/mcp-oauth/grants", o),
      disconnect: (id: string) =>
        api.del<DisconnectAppResponse>(`/api/mcp-oauth/grants/${encodeURIComponent(id)}`),
    },
    /** routes/email-rules.ts — one lane for one address or domain; no plan needed. */
    laneRules: {
      list: async (o?: RequestOptions) =>
        (await api.get<TierPinsListResponse>("/api/email/rules/pins", o)).pins,
      /** Replaces the rule for the same address or domain, if there is one. */
      save: (pin: TierPinInput) =>
        api.post<ApplyTierPinsResponse>("/api/email/rules/pins", {
          pins: [pin],
        } satisfies ApplyTierPinsRequest),
      /** A rule that is already gone answers 200 with `error`. */
      remove: (id: string) =>
        api.del<{ success?: boolean; error?: string }>(
          `/api/email/rules/${encodeURIComponent(id)}`,
        ),
    },
    /**
     * Replies and new mail. Sending is one of the three real-world actions
     * (deterministic floor): it only ever happens from the confirm sheet, on
     * an explicit tap, with exactly the bytes shown there.
     */
    compose: {
      /** routes/email-replies.ts POST /:id/reply-draft — `intent` steers a regeneration. */
      replyDraft: (id: string, intent?: string) =>
        api.post<ReplyDraftResponse>(
          `/api/email/${encodeURIComponent(id)}/reply-draft`,
          intent ? { intent } : {},
        ),
      /**
       * routes/email-replies.ts POST /:id/reply — sends from the mail's own
       * account (the server reads linkedInboxAccountId from the row), threaded.
       */
      sendReply: (id: string, body: string) =>
        api.post<SendMailResponse | HeldSendResponse>(
          `/api/email/${encodeURIComponent(id)}/reply`,
          { body },
        ),
      /** routes/email-replies.ts POST /:id/gmail-draft — keep it as a draft in the account. */
      saveReplyDraft: (id: string, draft: { to: string; subject: string; body: string }) =>
        api.post<SavedDraftResponse>(`/api/email/${encodeURIComponent(id)}/gmail-draft`, draft),
      /**
       * routes/email-mutations.ts POST /send — a new mail, from the account the
       * user picked: `linkedInboxAccountId` null = the primary inbox, else one of
       * the caller's linked inboxes (404 if it is not theirs, never a silent
       * primary send; 501 when that provider cannot send from Klorn).
       */
      send: (mail: SendEmailRequest) =>
        api.post<SendMailResponse | HeldSendResponse>("/api/email/send", mail),
      /**
       * routes/email-mutations.ts POST /compose — a mail with files
       * (multipart: to, subject, body, linkedInboxAccountId | inReplyToEmailId,
       * cc / bcc as JSON lists, confirmedHash; `files` parts). The files are in
       * the hash (sha256 each): 409 when what arrived is not what was shown.
       */
      sendWithFiles: (form: FormData) =>
        api.post<SendMailResponse | HeldSendResponse>("/api/email/compose", form),
      /**
       * routes/email-compose-draft.ts POST /compose-draft (COMPOSE_V2) — an AI
       * draft for a new mail from the user's request. Drafts only, sends nothing.
       */
      newDraft: (req: ComposeDraftRequest) =>
        api.post<ComposeDraftResponse>("/api/email/compose-draft", req),
      /**
       * routes/email-forward.ts POST /:id/forward (COMPOSE_V2; dark 404 while
       * off) — from the mail's own inbox, always against a forward_external
       * receipt; 409 when the server's hash differs from `confirmedHash`,
       * or the stored text from `confirmedTextHash`.
       */
      forward: (id: string, body: ForwardEmailRequest & { confirmedTextHash?: string }) =>
        api.post<ForwardEmailResponse | HeldSendResponse>(
          `/api/email/${encodeURIComponent(id)}/forward`,
          body,
        ),
      /** GET on the same path (WEB_FORWARD): the subject and text that would leave, and their hash. */
      forwardPreview: (id: string, o?: RequestOptions) =>
        api.get<ForwardPreviewWire>(`/api/email/${encodeURIComponent(id)}/forward`, o),
      /**
       * routes/email-outbox.ts (MAIL_V3) — a send answered 202 is held for the
       * user's delay: where it is, and taking it back (409 once it is leaving).
       */
      held: {
        status: (id: string) =>
          api.get<HeldSendStatusResponse>(`/api/email/outbox/${encodeURIComponent(id)}`),
        cancel: (id: string) =>
          api.post<CancelHeldSendResponse>(`/api/email/outbox/${encodeURIComponent(id)}/cancel`),
      },
      /**
       * routes/email-recipients.ts GET /recipients — the composer's address
       * suggestions. Dark (404) unless COMPOSE_V2_ENABLED; the composer then
       * hides Cc / Bcc and reply-all.
       */
      recipients: (q: string, limit = 6, o?: RequestOptions) =>
        api.get<RecipientsResponse>(`/api/email/recipients${query({ q, limit })}`, o),
    },
    /**
     * routes/email-subscriptions.ts — dark (404) unless BULK_UNSUBSCRIBE_ENABLED;
     * Mail hides its entry point on 404.
     */
    subscriptions: {
      list: (o?: RequestOptions) =>
        api.get<EmailSubscriptionsResponse>("/api/email/subscriptions", o),
      /** `archive` clears that sender's recent mail from the lists too; nothing is deleted. */
      unsubscribe: (sub: {
        sender: string;
        linkedInboxAccountId: string | null;
        archive: boolean;
      }) =>
        api.post<EmailSubscriptionUnsubscribeResponse>("/api/email/subscriptions/unsubscribe", sub),
    },
    /**
     * Row triage (founder decision 2026-10-16: there is no archive gesture).
     * None of these touch the mailbox itself (mail.archive / mail.trash do, from
     * a menu); a lane is a classification,
     * never an action.
     */
    triage: {
      /**
       * Swipe right, "Done": routes/firewall.ts POST /email/:emailId/dismiss —
       * keyed by the EmailMessage id, so it works for any mail in any account,
       * not only the firewall's newest-200 window. The mail's attention item
       * becomes DISMISSED; the source email is untouched. `alreadyClear` = nothing
       * changed (already done, resolved, or not classified yet — `itemId: null`).
       * The server has no un-dismiss, so the 5 s undo is client-side: hide
       * optimistically, send this only once the window ends.
       */
      doneByEmail: (emailId: string) =>
        api.post<AttentionByEmailDismissResponse>(
          `/api/inbox/firewall/email/${encodeURIComponent(emailId)}/dismiss`,
        ),
      /** "Later" by email id: POST /email/:emailId/snooze — back in the lists at `until`. */
      snoozeByEmail: (emailId: string, until: Date) =>
        api.post<AttentionByEmailSnoozeResponse>(
          `/api/inbox/firewall/email/${encodeURIComponent(emailId)}/snooze`,
          { snoozeUntil: until.toISOString() },
        ),
      /**
       * Done by attention item id (routes/firewall.ts POST /:id/dismiss): the
       * Flip cover (it holds firewall items) and a notification that carries
       * only an `attentionItemId`.
       */
      done: (attentionItemId: string) =>
        api.post<{ ok: true }>(
          `/api/inbox/firewall/${encodeURIComponent(attentionItemId)}/dismiss`,
        ),
      /** "Later" by attention item id: routes/firewall.ts POST /:id/snooze — back to OPEN at `until`. */
      snooze: (attentionItemId: string, until: Date) =>
        api.post<{ ok: true; snoozedUntil: string }>(
          `/api/inbox/firewall/${encodeURIComponent(attentionItemId)}/snooze`,
          { snoozeUntil: until.toISOString() },
        ),
      /**
       * Swipe left → lane sheet → "Move to <LANE>": routes/firewall.ts
       * POST /email/:emailId. Reversible: the answer carries `itemId` +
       * `undoToken` (+ `undoExpiresAt`) for `undoMove`. The server learns from
       * the correction (two identical moves auto-pin the sender,
       * learning/sender-policy.ts).
       */
      moveLane: (emailId: string, tier: LiveTier) =>
        api.post<LaneOverrideByEmailResponse>(
          `/api/inbox/firewall/email/${encodeURIComponent(emailId)}`,
          { tier },
        ),
      /**
       * routes/firewall.ts POST /:id — the older, irreversible override by
       * attention item id. Only used while KEYBOARD_TRIAGE keeps the by-email
       * route dark (Fastify's bare 404).
       */
      moveLaneByItem: (attentionItemId: string, tier: LiveTier) =>
        api.post<{ ok: true; tier: LiveTier }>(
          `/api/inbox/firewall/${encodeURIComponent(attentionItemId)}`,
          { tier },
        ),
      /** routes/firewall.ts POST /:id/undo — 409 undo_expired / undo_conflict change nothing. */
      undoMove: (attentionItemId: string, undoToken: string) =>
        api.post<LaneOverrideUndoResponse>(
          `/api/inbox/firewall/${encodeURIComponent(attentionItemId)}/undo`,
          { undoToken },
        ),
      /** "Keep this sender here": routes/email.ts POST /:id/pin-tier (sender scope). */
      pinSender: (emailId: string, tier: LiveTier) =>
        api.post<{ pinned: true; sender: string; tier: LiveTier }>(
          `/api/email/${encodeURIComponent(emailId)}/pin-tier`,
          { tier, scope: "sender" },
        ),
      /** routes/email.ts DELETE /:id/pin-tier */
      unpinSender: (emailId: string) =>
        api.del<{ pinned: false; sender: string }>(
          `/api/email/${encodeURIComponent(emailId)}/pin-tier`,
        ),
    },
    calendar: {
      /** routes/calendar.ts GET /?start=&end= — every connected calendar, merged. */
      events: (start: Date, end: Date, o?: RequestOptions) =>
        api.get<CalendarEventsResponse>(
          `/api/calendar${query({ start: start.toISOString(), end: end.toISOString() })}`,
          o,
        ),
      /** routes/calendar.ts GET /busy-days — dates and counts, `to` exclusive. */
      busyDays: (from: string, to: string, timeZone: string, o?: RequestOptions) =>
        api.get<CalendarBusyDaysResponse>(
          `/api/calendar/busy-days${query({ from, to, timeZone })}`,
          o,
        ),
      /** routes/calendar.ts GET /:id — one event (404 for a hidden or foreign row). */
      event: (id: string, o?: RequestOptions) =>
        api.get<CalendarEventWire>(`/api/calendar/${encodeURIComponent(id)}`, o),
      /**
       * routes/calendar.ts POST / — a new event, sent after the user confirms the draft card (Pro-gated: 403 ENTITLEMENT_REQUIRED → Plans).
       */
      create: (draft: EventDraftWire) =>
        api.post<CalendarEventWire>("/api/calendar", saveBodyOf(draft)),
      /** routes/calendar.ts PATCH /:id — only the changed fields; emails no guests (Pro). */
      update: (id: string, patch: EventPatch) =>
        api
          .request<CalendarEventWire>("PATCH", `/api/calendar/${encodeURIComponent(id)}`, patch)
          .then((r) => r.data),
      /** routes/calendar.ts DELETE /:id — from the Google calendar too (Pro). */
      remove: (id: string) => api.del<null>(`/api/calendar/${encodeURIComponent(id)}`),
      /**
       * routes/calendar-rsvp.ts GET /:id/rsvp — whether the event takes an answer
       * and the user's current one (404 while CALENDAR_RSVP_ENABLED is off).
       */
      rsvp: (id: string, o?: RequestOptions) =>
        api.get<CalendarRsvpStatus>(`/api/calendar/${encodeURIComponent(id)}/rsvp`, o),
      /**
       * routes/calendar-rsvp.ts POST /:id/rsvp — Accept / Maybe / Decline. Sets only
       * the user's own answer; nobody is emailed. A decline may remove the event
       * (`removed`).
       */
      answer: (id: string, response: CalendarRsvpAnswer) =>
        api.post<CalendarRsvpStatus>(`/api/calendar/${encodeURIComponent(id)}/rsvp`, {
          response,
        }),
      /** routes/calendar.ts POST /parse-event — free text → a draft; writes nothing. */
      parseEvent: (text: string) =>
        api.post<{ event: Partial<EventDraftWire> | null }>("/api/calendar/parse-event", { text }),
    },
    assistant: {
      /** routes/chat-pending-actions.ts GET /pending-actions — Approvals. */
      pendingActions: (o?: RequestOptions) =>
        api.get<PendingActionsResponse>("/api/chat/pending-actions", o),
      /** routes/chat-pending-actions.ts GET /conversations/:id/pending-actions — decided ones too. */
      conversationActions: (id: string, o?: RequestOptions) =>
        api.get<PendingActionsResponse>(
          `/api/chat/conversations/${encodeURIComponent(id)}/pending-actions`,
          o,
        ),
      /** routes/briefing GET /status — the stored briefing; reading it runs no model. */
      briefingStatus: (o?: RequestOptions) => api.get<BriefingStatus>("/api/briefing/status", o),
      /**
       * routes/chat-pending-actions.ts POST /:id/approve — runs the action (a send
       * mints a receipt). With the version that was shown, 409 DRAFT_CHANGED when
       * the stored draft is another one.
       */
      approve: (id: string, draftVersion?: string | null) =>
        api.post<ApproveActionResponse>(
          `/api/chat/pending-actions/${encodeURIComponent(id)}/approve`,
          draftVersion ? { draftVersion } : undefined,
        ),
      /** routes/chat-pending-actions.ts POST /:id/reject — nothing runs; the reason teaches. */
      reject: (id: string, reason?: string) =>
        api.post<{ success: boolean }>(
          `/api/chat/pending-actions/${encodeURIComponent(id)}/reject`,
          reason?.trim() ? { reason: reason.trim() } : {},
        ),
      /**
       * routes/chat-pending-actions.ts POST /:id/edited-sent — the user changed the
       * draft and sent it themselves (manual send, own confirm + receipt); closes
       * the proposal so it cannot also be approved. Records EDITED, not a rejection.
       */
      editedSent: (id: string) =>
        api.post<{ success: boolean }>(
          `/api/chat/pending-actions/${encodeURIComponent(id)}/edited-sent`,
        ),
      /** routes/chat-pending-actions.ts POST /:id/snooze */
      snooze: (id: string, until: Date) =>
        api.post<{ success: boolean; snoozedUntil: string }>(
          `/api/chat/pending-actions/${encodeURIComponent(id)}/snooze`,
          { snoozeUntil: until.toISOString() },
        ),
      /** routes/chat-conversations.ts GET /conversations — newest first. */
      conversations: (o?: RequestOptions) =>
        api.get<ConversationsResponse>("/api/chat/conversations", o),
      /** The same route, searched and paged (`cursor` = the last page's `nextCursor`). */
      history: (q: string, cursor: string | null, o?: RequestOptions) =>
        api.get<ChatConversationListResponse>(
          `/api/chat/conversations${query({ q: q || undefined, cursor: cursor ?? undefined })}`,
          o,
        ),
      /** routes/chat-conversations.ts POST /conversations */
      createConversation: () => api.post<ConversationWire>("/api/chat/conversations"),
      /** routes/chat-conversations.ts GET /conversations/:id/messages */
      messages: (id: string, o?: RequestOptions) =>
        api.get<ChatMessagesResponse>(
          `/api/chat/conversations/${encodeURIComponent(id)}/messages`,
          o,
        ),
      /**
       * routes/chat-conversations.ts POST /conversations/:id/messages — one
       * turn. `emailId` names the mail on screen so "this email" resolves.
       * Chat only ever drafts: an event is written by calendar.create alone, a
       * mail clean-up by confirmMailPlan. `cards` says which cards this app shows.
       */
      send: (id: string, text: string, emailId?: string | null) =>
        api.post<ChatTurnResponse>(`/api/chat/conversations/${encodeURIComponent(id)}/messages`, {
          text,
          cards: [MAIL_ACTION_CARD],
          ...(emailId ? { context: { emailId } } : {}),
        }),
      /** routes/chat-mail-actions.ts POST /:id/confirm — runs the clean-up the card shows, once. */
      confirmMailPlan: (planId: string, idsHash: string) =>
        api.post<{ data: ConfirmAnswer }>(
          `/api/chat/mail-plans/${encodeURIComponent(planId)}/confirm`,
          { idsHash },
        ),
      /** routes/chat-mail-actions.ts POST /:id/cancel */
      cancelMailPlan: (planId: string) =>
        api.post<{ success: boolean }>(`/api/chat/mail-plans/${encodeURIComponent(planId)}/cancel`),
      /** routes/email-actions.ts POST /:batchId/undo — restores a clean-up. */
      undoMailBatch: (batchId: string) =>
        api.post<{ data: UndoAnswer }>(`/api/email/actions/${encodeURIComponent(batchId)}/undo`),
      /** routes/receipt.ts GET /today — Activity (what Klorn did and decided today). */
      receipt: (o?: RequestOptions) => api.get<DailyReceipt>("/api/inbox/receipt/today", o),
    },
    teams: {
      /** routes/teams.ts GET / — 403 TEAM_REQUIRED while team mode is off. */
      list: (o?: RequestOptions) => api.get<TeamsListResponse>("/api/teams", o),
      /** routes/teams.ts GET /:id/availability — read-only common free slots. */
      availability: (id: string, start: Date, end: Date, minutes: number, o?: RequestOptions) =>
        api.get<TeamAvailabilityResponse>(
          `/api/teams/${encodeURIComponent(id)}/availability${query({
            window_start: start.toISOString(),
            window_end: end.toISOString(),
            duration_minutes: minutes,
          })}`,
          o,
        ),
    },
    /**
     * routes/orgs.ts — Klorn Teams v1, every route 404 while TEAMS_ENABLED is
     * off for this user (`user.teams`). No answer carries a member's mail
     * or calendar: names, roles and whether each shares free/busy.
     */
    orgs: {
      /** GET /current — `{ org: null }` outside an organization. */
      current: (o?: RequestOptions) => api.get<OrgViewResponse>("/api/orgs/current", o),
      /** GET /current/members */
      members: (o?: RequestOptions) => api.get<OrgMembersResponse>("/api/orgs/current/members", o),
      /** Owner only from here, but for the last two. A refusal carries a `code`. */
      invites: async (o?: RequestOptions) =>
        (await api.get<OrgInvitesResponse>("/api/orgs/current/invites", o)).invites,
      /** Sends the invite email; a new invite to the same address replaces the old one. */
      invite: (email: string) => api.post<unknown>("/api/orgs/current/invites", { email }),
      revokeInvite: (id: string) =>
        api.del<unknown>(`/api/orgs/current/invites/${encodeURIComponent(id)}`),
      removeMember: (membershipId: string) =>
        api.del<unknown>(`/api/orgs/current/members/${encodeURIComponent(membershipId)}`),
      shareFreeBusy: (share: boolean) =>
        api.request<unknown>("PUT", "/api/orgs/current/availability-grant", {
          shareFreeBusy: share,
        }),
      leave: () => api.post<unknown>("/api/orgs/current/leave"),
    },
    today: {
      /**
       * routes/today-needs-you.ts GET /needs-you — the app's one number badge
       * (`needsYouCount`); 404 while SHELL_V3 is off for this user (`user.shellV3`).
       */
      needsYou: (lang: string, o?: RequestOptions) =>
        api.get<NeedsYouResponse>(`/api/today/needs-you${query({ lang })}`, o),
      /**
       * routes/inbox.ts GET /customer-replies — customers waiting for an answer
       * (one row per thread, or per mail where there is no thread), a page at a time.
       */
      customerReplies: (cursor: string | null, o?: RequestOptions) =>
        api.get<CustomerRepliesResponse>(
          `/api/inbox/customer-replies${query({ cursor: cursor ?? undefined })}`,
          o,
        ),
      /**
       * routes/inbox.ts PATCH /customer-replies/:emailId/done — close (or reopen) a
       * `canMarkDone` request. Only Klorn's own marker changes; 404 when the mail
       * cannot be closed.
       */
      setCustomerReplyDone: (emailId: string, done: boolean) => {
        const body: CustomerReplyDoneRequest = { done };
        return api
          .request<CustomerReplyDoneResponse>(
            "PATCH",
            `/api/inbox/customer-replies/${encodeURIComponent(emailId)}/done`,
            body,
          )
          .then((r) => r.data);
      },
    },
    /** routes/drive.ts, klorn-drive.ts, google-drive-link.ts — all 404 while their flags are off. */
    files: {
      list: (
        params: {
          q?: string;
          provider?: DriveProviderWire;
          cursor?: string | null;
          limit?: number;
        },
        o?: RequestOptions,
      ) =>
        api.get<DriveFilesListResponse>(
          `/api/drive/files${query({
            q: params.q?.trim().slice(0, 100),
            provider: params.provider,
            cursor: params.cursor ?? undefined,
            limit: params.limit ?? 50,
          })}`,
          o,
        ),
      file: (id: string, o?: RequestOptions) =>
        api.get<DriveFileResponse>(`/api/drive/files/${encodeURIComponent(id)}`, o),
      summarize: (id: string) =>
        api.post<DriveSummarizeResponse>(`/api/drive/files/${encodeURIComponent(id)}/summarize`),
      /** A signed storage link (≤ 300 s), opened WITHOUT the Bearer header. */
      download: (id: string) =>
        api.get<DriveDownloadResponse>(`/api/drive/files/${encodeURIComponent(id)}/download`),
      /**
       * A Klorn-drive file's bytes: the signed link from /download, fetched
       * without the session token (the link is the credential).
       */
      content: async (id: string, o?: { signal?: AbortSignal }) => {
        const { url } = await api.get<DriveDownloadResponse>(
          `/api/drive/files/${encodeURIComponent(id)}/download`,
          o,
        );
        return api.getSignedBlob(url, o);
      },
      limits: (o?: RequestOptions) => api.get<DriveLimitsResponse>("/api/drive/limits", o),
      /** klorn-drive.ts POST /files — multipart, `size` before `file` (the server reads in order). */
      upload: (file: Blob, name: string) => {
        const form = new FormData();
        form.append("size", String(file.size));
        form.append("file", file, name);
        return api.post<DriveUploadResponse>("/api/drive/files", form);
      },
      /**
       * routes/email.ts GET /:id — the attachments of one mail (Files' mail
       * source). `purpose` tells the API this background read is not the user
       * opening the mail, so it isn't counted as an open.
       */
      attachmentsOf: (emailId: string, o?: RequestOptions) =>
        api.get<AttachmentMailWire>(
          `/api/email/${encodeURIComponent(emailId)}${query({ purpose: "attachments" })}`,
          o,
        ),
      /** routes/email.ts GET /?filter=attachments — mail that carries attachments. */
      attachmentMail: (page = 1, o?: RequestOptions) =>
        api.get<EmailListResponse>(`/api/email${query({ filter: "attachments", page })}`, o),
      googleAccounts: (o?: RequestOptions) =>
        api.get<GoogleDriveAccountsResponse>("/api/drive/google/accounts", o),
      linkGoogle: () => api.post<LinkStartResponse>(`/api/drive/google/link${LINK_RELAY}`),
      unlinkGoogle: (id: string) =>
        api.del<{ success: true }>(`/api/drive/google/accounts/${encodeURIComponent(id)}`),
    },
    /**
     * Account links. Each OAuth start returns a consent URL for the SYSTEM
     * browser; the callback deep-links ai.klorn.app://link-complete?h=… and the
     * app finishes it with its own session (linkComplete).
     */
    accounts: {
      /** routes/auth.ts POST /google/start (the primary Gmail) or /google/link-inbox (another). */
      startGoogle: (primary: boolean) =>
        api.post<LinkStartResponse>(
          `/api/auth/google/${primary ? "start" : "link-inbox"}${LINK_RELAY}`,
        ),
      /** routes/outlook-auth.ts POST /link-inbox (404 while OUTLOOK_INBOX_ENABLED is off). */
      startOutlook: () => api.post<LinkStartResponse>(`/api/auth/outlook/link-inbox${LINK_RELAY}`),
      /** routes/auth.ts POST /google/link-calendar — another Google calendar (Pro). */
      startGoogleCalendar: () =>
        api.post<LinkStartResponse>(`/api/auth/google/link-calendar${LINK_RELAY}`),
      /** routes/link-complete.ts POST /link/complete — 404 LINK_EXPIRED, 409 other session. */
      linkComplete: (handle: string) =>
        api.post<LinkCompleteResponse>("/api/auth/link/complete", { handle }),
      outlookInboxes: (o?: RequestOptions) =>
        api.get<{ accounts: Array<{ id: string; email: string }> }>(
          "/api/auth/outlook/linked-inboxes",
          o,
        ),
      imapStatus: (kind: ImapKind, o?: RequestOptions) =>
        api.get<ImapStatusWire>(`/api/${kind}-imap/status`, o),
      imapConnect: (kind: ImapKind, body: { email: string; password: string; host?: string }) =>
        api.post<ImapConnectResponse>(`/api/${kind}-imap/connect`, body),
      imapDisconnect: (kind: ImapKind, email: string) =>
        api.post<{ ok: boolean }>(`/api/${kind}-imap/disconnect`, { email }),
      unlinkGoogleInbox: (id: string) =>
        api.del<{ success: true }>(`/api/auth/google/linked-inboxes/${encodeURIComponent(id)}`),
      unlinkOutlookInbox: (id: string) =>
        api.del<{ success: true }>(`/api/auth/outlook/linked-inboxes/${encodeURIComponent(id)}`),
      /** routes/auth.ts DELETE /google — drops the primary Gmail grant (not the Klorn account). */
      disconnectPrimaryGoogle: () => api.del<null>("/api/auth/google"),
      /** Google (Pro-gated: 403), Outlook and CalDAV (404 while off) linked calendars. */
      linkedCalendars: (source: "google" | "outlook" | "caldav", o?: RequestOptions) =>
        api.get<LinkedCalendarsResponse>(
          source === "caldav"
            ? "/api/caldav-calendar/linked-calendars"
            : `/api/auth/${source}/linked-calendars`,
          o,
        ),
      unlinkCalendar: (source: "google" | "outlook" | "caldav", id: string) =>
        api.del<{ success: true }>(
          `${
            source === "caldav" ? "/api/caldav-calendar" : `/api/auth/${source}`
          }/linked-calendars/${encodeURIComponent(id)}`,
        ),
    },
    settings: {
      /** routes/automations.ts GET / — the notification fields are read from it. */
      notifications: (o?: RequestOptions) =>
        api.get<NotificationSettingsWire>("/api/automations", o),
      /** routes/automations.ts PATCH / — only known fields are accepted server-side. */
      updateNotifications: (patch: Partial<NotificationSettingsWire>) =>
        api
          .request<NotificationSettingsWire>("PATCH", "/api/automations", patch)
          .then((r) => r.data),
      /** routes/auth.ts PATCH /me — the name is all it takes. */
      rename: (name: string) =>
        api.request<MeResponse>("PATCH", "/api/auth/me", { name }).then((r) => r.data),
      /** routes/auth.ts GET /has-password — false for an account made with Google or Apple. */
      hasPassword: (o?: RequestOptions) =>
        api.get<{ hasPassword: boolean }>("/api/auth/has-password", o),
      /**
       * routes/auth.ts POST /change-password — 401 is a wrong current password.
       * Success ends EVERY session, this one included.
       */
      changePassword: (currentPassword: string, newPassword: string) =>
        api.post<{ success: boolean }>("/api/auth/change-password", {
          currentPassword,
          newPassword,
        }),
      /** routes/auth.ts POST /set-password — the first password; sessions stay. */
      setPassword: (newPassword: string) =>
        api.post<{ success: boolean }>("/api/auth/set-password", { newPassword }),
      /** routes/core.ts GET /api/user/me/export — everything but the mail itself. */
      exportData: () =>
        api.get<Record<string, unknown>>("/api/user/me/export", { timeoutMs: 120_000 }),
      /** routes/auth.ts DELETE /account — the user and ALL their data, irreversibly (204). */
      deleteAccount: () => api.del<null>("/api/auth/account"),
    },
    push: {
      /**
       * routes/notifications.ts POST /push/device-token/register — FCM (Android) / APNs (iOS).
       * `dataMessages`: this Android build posts data-only mail pushes itself, with
       * buttons (android/.../push/KlornMessagingService.java), so the server may send them.
       * `codeActions`: this iOS build has the Copy code category (AppDelegate.swift).
       */
      register: (token: string, platform: "ios" | "android") =>
        api.post<{ success: true }>("/api/notifications/push/device-token/register", {
          token,
          platform,
          ...(platform === "android" ? { dataMessages: true } : { codeActions: true }),
        }),
      /**
       * routes/notifications.ts POST /desktop-verification-codes/:id — a mail's
       * sign-in code, on the user's Copy code only; 404 once it is gone.
       */
      verificationCode: (emailId: string) =>
        api.post<{ code: string; expiresAt: string }>(
          `/api/notifications/desktop-verification-codes/${encodeURIComponent(emailId)}`,
        ),
      /** routes/notifications.ts DELETE /push/device-token — on sign-out. */
      unregister: (token: string) =>
        api
          .request<null>("DELETE", "/api/notifications/push/device-token", { token })
          .then(() => undefined),
    },
    billing: {
      /** routes/billing.ts GET /status — the current plan (never a checkout link on native). */
      status: (o?: RequestOptions) => api.get<BillingStatusWire>("/api/billing/status", o),
    },
  };
}

export type Endpoints = ReturnType<typeof endpoints>;

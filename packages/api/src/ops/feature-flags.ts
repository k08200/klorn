/**
 * One truthful snapshot of every operator feature flag — the answer to "what
 * is actually on right now?" without grepping Render env or probing behavior.
 *
 * Two source kinds, reported as such:
 * - `importTime`: config.ts consts frozen when the process booted. An env edit
 *   without a restart does NOT change these — reporting the const (not the
 *   live env) is what makes the endpoint truthful.
 * - `dynamic`: flags the code re-reads per call (togglable without restart).
 */

import {
  AUTO_REPLY_LINKED_INBOX_ENABLED,
  CONTACT_ENGAGEMENT_IN_JUDGE,
  FALLBACK_REJUDGE_SWEEP,
  LEARNED_RULES_IN_JUDGE,
  LLM_USAGE_LOG_DISABLED,
  MULTI_INBOX_SYNC_ENABLED,
  PAYWALL_ENABLED,
  PLAYGROUND_NO_KEY_DEMO_ENABLED,
  SENDER_TRAITS_IN_JUDGE,
} from "../config.js";

export interface FlagsReport {
  importTime: Record<string, boolean>;
  dynamic: Record<string, boolean>;
  /** Non-flag operational config presence (never the values). */
  configured: Record<string, boolean>;
}

const TRUTHY = new Set(["true", "1", "yes", "on"]);
const FALSY = new Set(["false", "0", "off", "no"]);

/** Dynamic env flag as its reading site interprets it. Pure over `env`. */
export function dynamicFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  return TRUTHY.has((env[key] ?? "").trim().toLowerCase());
}

export function collectFeatureFlags(env: NodeJS.ProcessEnv = process.env): FlagsReport {
  // Every key below is the EXACT env variable name — copy-paste-able into
  // Render. (A prettified display name already caused an operator to create
  // `DB_HEARTBEAT`/`SENTRY` vars that nothing reads, 2026-07-20.)
  return {
    importTime: {
      SENDER_TRAITS_IN_JUDGE,
      LEARNED_RULES_IN_JUDGE,
      CONTACT_ENGAGEMENT_IN_JUDGE,
      FALLBACK_REJUDGE_SWEEP,
      MULTI_INBOX_SYNC_ENABLED,
      AUTO_REPLY_LINKED_INBOX_ENABLED,
      PAYWALL_ENABLED,
      PLAYGROUND_NO_KEY_DEMO_ENABLED,
      LLM_USAGE_LOG_DISABLED,
      // Scheduler-scoped consts (module-private there; same boot-time freeze).
      PROACTIVE_ACTIONS_ENABLED: env.PROACTIVE_ACTIONS_ENABLED === "true",
      DB_HEARTBEAT_ENABLED: env.DB_HEARTBEAT_ENABLED === "true",
    },
    dynamic: {
      ATTENTION_AGING_ENABLED: dynamicFlag(env, "ATTENTION_AGING_ENABLED"),
      ICLOUD_INBOX_ENABLED: dynamicFlag(env, "ICLOUD_INBOX_ENABLED"),
      OUTLOOK_INBOX_ENABLED: dynamicFlag(env, "OUTLOOK_INBOX_ENABLED"),
      JUDGE_INCLUDE_BODY: withoutOnFlag(env, "JUDGE_INCLUDE_BODY"),
      AUTO_TIER_EXECUTION: env.AUTO_TIER_EXECUTION === "true",
      CI_NOISE_SILENT_FLOOR: onlyTrueFlag(env, "CI_NOISE_SILENT_FLOOR"),
      JUDGE_PHISHING_FLOOR: dynamicFlag(env, "JUDGE_PHISHING_FLOOR"),
      // Read per draft by mail/reply-draft-claims.ts honestReplyDraftsEnabled().
      HONEST_REPLY_DRAFTS_ENABLED: env.HONEST_REPLY_DRAFTS_ENABLED === "true",
      SENDER_ADDRESS_INDEX_ENABLED: withoutOnFlag(env, "SENDER_ADDRESS_INDEX_ENABLED"),
      LOG_RETENTION_ENABLED: trueOrOneFlag(env, "LOG_RETENTION_ENABLED"),
      PHONE_ESCALATION_ENABLED: onlyTrueFlag(env, "PHONE_ESCALATION_ENABLED"),
      // Read at request time by config.ts `providerInboxSelectorEnabled()`, so
      // it belongs here rather than in the boot-frozen map above.
      PROVIDER_INBOX_SELECTOR_ENABLED: dynamicFlag(env, "PROVIDER_INBOX_SELECTOR_ENABLED"),
      TIER_V2_ENABLED: defaultOnFlag(env, "TIER_V2_ENABLED"),
      AUTO_MODE_SEND_ENABLED: defaultOnFlag(env, "AUTO_MODE_SEND_ENABLED"),
      SPAM_INTAKE_ENABLED: defaultOnFlag(env, "SPAM_INTAKE_ENABLED"),
      // Read per request by todayEndedMailEnabled() below (judge/today-ended-mail.ts).
      TODAY_ENDED_MAIL_ENABLED: defaultOnFlag(env, "TODAY_ENDED_MAIL_ENABLED"),
      // Read at classification time by mail/list-unsubscribe.ts
      // autoUnsubscribeEnabled(); one-click auto-unsubscribe of SILENT promo.
      AUTO_UNSUBSCRIBE_ENABLED: onlyTrueFlag(env, "AUTO_UNSUBSCRIBE_ENABLED"),
      // Read per request by config.ts bulkUnsubscribeEnabled() and
      // bulkUnsubscribeOpenTo(); the user-initiated Subscriptions page
      // (dark-routed while off, cohort-capable since PR5).
      BULK_UNSUBSCRIBE_ENABLED: cohortCapableFlag(env, "BULK_UNSUBSCRIBE_ENABLED"),
      // Read per request by config.ts composeV2Enabled() and composeV2OpenTo():
      // Cc / Bcc on /api/email/send and GET /api/email/recipients (dark while off).
      COMPOSE_V2_ENABLED: cohortCapableFlag(env, "COMPOSE_V2_ENABLED"),
      // Read per request by config.ts freeOwnSendOpenTo() (billing/own-send.ts,
      // /me user.canSendOwnMail): a Free user sends mail they wrote themselves,
      // within a daily limit. Needs the paywall on to mean anything.
      FREE_OWN_SEND_ENABLED: cohortCapableFlag(env, "FREE_OWN_SEND_ENABLED"),
      // Read per call by config.ts ownKeyStatusOpenTo() (llm/own-key-status.ts):
      // the user is told, once, when their own AI key stops working.
      OWN_KEY_STATUS_ENABLED: cohortCapableFlag(env, "OWN_KEY_STATUS_ENABLED"),
      // Read per call by config.ts aiWeeklyLimitOpenTo() (billing/cost-guard.ts):
      // the AI limit per week, an account's own limit, and the bar in Settings.
      AI_WEEKLY_LIMIT_ENABLED: cohortCapableFlag(env, "AI_WEEKLY_LIMIT_ENABLED"),
      // Read per call by config.ts plansV2OpenTo(): the plans of 31 Dec 2026
      // (weekly amounts, Free's weekly tastes, the trial, Max, strict webhooks).
      PLANS_V2_ENABLED: cohortCapableFlag(env, "PLANS_V2_ENABLED"),
      // Read per call by config.ts extraUsageOpenTo() (billing/extra-usage.ts):
      // the sale of extra AI usage. Needs PLANS_V2_ENABLED too.
      EXTRA_USAGE_ENABLED: cohortCapableFlag(env, "EXTRA_USAGE_ENABLED"),
      // Read per call by llm/work-models.ts aiModelChoiceOpenTo(): the user picks
      // the model for every kind of AI work, sorting included.
      AI_MODEL_CHOICE_ENABLED: cohortCapableFlag(env, "AI_MODEL_CHOICE_ENABLED"),
      // Read per call by config.ts proTrialOpenTo() (billing/pro-trial.ts): Pro once
      // for PRO_TRIAL_DAYS days, without a card. Needs the paywall on.
      PRO_TRIAL_ENABLED: cohortCapableFlag(env, "PRO_TRIAL_ENABLED"),
      // Read per request by config.ts webForwardOpenTo(): Forward in the web
      // reader. Needs COMPOSE_V2_ENABLED too.
      WEB_FORWARD_ENABLED: cohortCapableFlag(env, "WEB_FORWARD_ENABLED"),
      // Read per request by config.ts replyAllOpenTo(). Needs COMPOSE_V2_ENABLED too.
      REPLY_ALL_ENABLED: cohortCapableFlag(env, "REPLY_ALL_ENABLED"),
      // Read per request by config.ts replyFilesOpenTo(). Needs COMPOSE_V2_ENABLED too.
      REPLY_FILES_ENABLED: cohortCapableFlag(env, "REPLY_FILES_ENABLED"),
      // Read per request by config.ts attachmentViewEnabled() and attachmentViewOpenTo().
      ATTACHMENT_VIEW_ENABLED: cohortCapableFlag(env, "ATTACHMENT_VIEW_ENABLED"),
      // Read per request by config.ts pdfViewOpenTo().
      PDF_VIEW_ENABLED: cohortCapableFlag(env, "PDF_VIEW_ENABLED"),
      // Read per call by config.ts listUnsubscribeAllOpenTo and
      // unsubscribeActionsOpenTo (docs/design/mail-cleanup-actions.md, PR5): the
      // IMAP and Outlook List-Unsubscribe headers, /api/email/senders.
      LIST_UNSUBSCRIBE_ALL_PROVIDERS: cohortCapableFlag(env, "LIST_UNSUBSCRIBE_ALL_PROVIDERS"),
      // Read per message by agentcore/telegram-chat.ts telegramChatEnabled().
      TELEGRAM_CHAT_ENABLED: onlyTrueFlag(env, "TELEGRAM_CHAT_ENABLED"),
      // Read per call by config.ts objectStorageEnabled() (plan step D1). While
      // on, deleting an account deletes its stored objects first.
      OBJECT_STORAGE_ENABLED: dynamicFlag(env, "OBJECT_STORAGE_ENABLED"),
      // Read per send by config.ts androidDataPushEnabled() (notify/push-device.ts).
      ANDROID_DATA_PUSH_ENABLED: dynamicFlag(env, "ANDROID_DATA_PUSH_ENABLED"),
      // Read per request by routes/billing.ts GET /status (config.ts
      // MOBILE_PURCHASES_FLAGS): buying Pro inside the phone app.
      MOBILE_PURCHASES_ENABLED: cohortCapableFlag(env, "MOBILE_PURCHASES_ENABLED"),
      // Read per new mail by judge/v3/flags.ts (attention engine v3 facts shadow).
      // True for "true" or "cohort"; the cohort is ROLLOUT_COHORT_USER_IDS.
      JUDGE_V3_SHADOW: cohortCapableFlag(env, "JUDGE_V3_SHADOW"),
      // Read per relationship lookup by judge/v3/relationship-loader.ts: which
      // earlier mail may make a sender "known". True for "true" or "cohort".
      JUDGE_V3_STRICT_HISTORY: cohortCapableFlag(env, "JUDGE_V3_STRICT_HISTORY"),
      // Read per new mail and per scheduler cycle by judge/v3/facts-all-mail-flag.ts:
      // v3 facts on every new mail (queued, never ahead of the v2 judge),
      // replacing the sampled shadow for those users. True for "true" or "cohort".
      V3_FACTS_ALL_MAIL: cohortCapableFlag(env, "V3_FACTS_ALL_MAIL"),
      // Read per extraction, per scheduler cycle and per request by
      // judge/v3/beside-flag.ts: v3's lane beside v2's, counted and never shown in
      // a lane. True for "true" or "cohort"; either way only the cohort is compared.
      LANE_BESIDE_V2: cohortCapableFlag(env, "LANE_BESIDE_V2"),
      // Per-user data collection for attention engine v3, read per user by
      // config.ts calendarCoattendanceOpenTo (the co-attendance queue, pass and
      // reader gate) and mail/sent-history-import.ts. True for "true" or "cohort".
      CALENDAR_COATTENDANCE_ENABLED: cohortCapableFlag(env, "CALENDAR_COATTENDANCE_ENABLED"),
      SENT_HISTORY_BACKFILL_ENABLED: cohortCapableFlag(env, "SENT_HISTORY_BACKFILL_ENABLED"),
      // Read per request by config.ts smartActionsLive/smartActionsOpenTo
      // (routes/smart-actions.ts, /me user.smartActions). True for "true" or "cohort".
      SMART_ACTIONS_ENABLED: cohortCapableFlag(env, "SMART_ACTIONS_ENABLED"),
      // Read per request by config.ts profilePhotosLive/profilePhotosOpenTo
      // (routes/profile-photo.ts, /me user.profilePhotos). True for "true" or "cohort".
      PROFILE_PHOTOS_ENABLED: cohortCapableFlag(env, "PROFILE_PHOTOS_ENABLED"),
      // Read per request by config.ts vaultExportLive/vaultExportOpenTo
      // (routes/vault-export.ts, /me user.vaultExport). True for "true" or "cohort".
      VAULT_EXPORT_ENABLED: cohortCapableFlag(env, "VAULT_EXPORT_ENABLED"),
      // Read per request by config.ts rulesDslLive/rulesDslOpenTo
      // (routes/rules-dsl.ts, /me user.rulesDsl). True for "true" or "cohort".
      RULES_DSL_ENABLED: cohortCapableFlag(env, "RULES_DSL_ENABLED"),
      // Read per request by config.ts mailCleanupLive/mailCleanupOpenTo and
      // mailSpamActionsOpenTo (routes/email-actions.ts, /me user.mailCleanup and
      // user.mailSpamActions). True for "true" or "cohort".
      MAIL_CLEANUP_ENABLED: cohortCapableFlag(env, "MAIL_CLEANUP_ENABLED"),
      MAIL_SPAM_ACTIONS_ENABLED: cohortCapableFlag(env, "MAIL_SPAM_ACTIONS_ENABLED"),
      // Read per request by config.ts senderBlockLive/senderBlockOpenTo
      // (routes/email-sender-blocks.ts, mail/sender-block-enforce.ts, /me
      // user.senderBlock). True for "true" or "cohort".
      SENDER_BLOCK_ENABLED: cohortCapableFlag(env, "SENDER_BLOCK_ENABLED"),
      // Read per scheduler tick and per request by config.ts mailAutoTidyReach
      // (mail/auto-tidy.ts, routes/mail-tidy.ts, /me user.mailAutoTidy).
      // True for "true" or "cohort".
      MAIL_AUTO_TIDY_ENABLED: cohortCapableFlag(env, "MAIL_AUTO_TIDY_ENABLED"),
      // A price stated in a reply's body closes a quote request (mail/
      // gmail-quote-delivery.ts). True for "true" or "cohort".
      QUOTE_PRICE_EVIDENCE_ENABLED: cohortCapableFlag(env, "QUOTE_PRICE_EVIDENCE_ENABLED"),
      // The reworked attachment and link evidence for a delivered quote; closed,
      // only main's quote-named-attachment rule delivers. True for "true" or "cohort".
      QUOTE_EVIDENCE_V2_ENABLED: cohortCapableFlag(env, "QUOTE_EVIDENCE_V2_ENABLED"),
      // A cheap-model read of the mails from people that main's reader does not
      // read as a quote request (mail/quote-request-model-read.ts).
      // True for "true" or "cohort".
      QUOTE_REQUEST_MODEL_READ_ENABLED: cohortCapableFlag(env, "QUOTE_REQUEST_MODEL_READ_ENABLED"),
      // Read per call by config.ts quoteRequestFormsOpenTo (mail/website-form-reply.ts):
      // requests from a website's contact form; also needs
      // QUOTE_REQUEST_MODEL_READ_ENABLED. True for "true" or "cohort".
      QUOTE_REQUEST_FORMS_ENABLED: cohortCapableFlag(env, "QUOTE_REQUEST_FORMS_ENABLED"),
      // Read per call by mail/price-request-read.ts: price requests found by
      // their words, before any model. On or off for everyone, no cohort.
      PRICE_REQUEST_WORDS_ENABLED: dynamicFlag(env, "PRICE_REQUEST_WORDS_ENABLED"),
      // Read per judged mail by config.ts codeMailRingOpenTo
      // (judge/firewall-push.ts). True for "true" or "cohort".
      CODE_MAIL_RING_ENABLED: cohortCapableFlag(env, "CODE_MAIL_RING_ENABLED"),
      // Read per request by config.ts billCompareOpenTo (mail/bill-note.ts, /me
      // user.mailNotes). True for "true" or "cohort".
      BILL_COMPARE_ENABLED: cohortCapableFlag(env, "BILL_COMPARE_ENABLED"),
      // Read per new mail and per request by config.ts valueAskOpenTo
      // (mail/value-ask.ts); paid calls. True for "true" or "cohort".
      VALUE_MODEL_READ_ENABLED: cohortCapableFlag(env, "VALUE_MODEL_READ_ENABLED"),
      // Read per new mail, per request and per scheduler tick by config.ts
      // couponKeepOpenTo / couponKeepReach (mail/kept-coupons.ts, /me
      // user.couponKeep). True for "true" or "cohort".
      COUPON_KEEP_ENABLED: cohortCapableFlag(env, "COUPON_KEEP_ENABLED"),
      // Read per request by config.ts codeTidyOfferOpenTo (mail/mail-notes.ts); also
      // needs MAIL_AUTO_TIDY_ENABLED. True for "true" or "cohort".
      CODE_TIDY_OFFER_ENABLED: cohortCapableFlag(env, "CODE_TIDY_OFFER_ENABLED"),
      // Read per request by config.ts customerReplyGmailDoneOpenTo
      // (mail/today-customer-replies.ts): "Mark as done" on a Gmail thread.
      // True for "true" or "cohort".
      CUSTOMER_REPLY_GMAIL_DONE_ENABLED: cohortCapableFlag(
        env,
        "CUSTOMER_REPLY_GMAIL_DONE_ENABLED",
      ),
      // Read per request by config.ts customerReplyClosedLogOpenTo
      // (mail/customer-reply-closed-log.ts): why a request left Today's customer
      // replies. True for "true" or "cohort".
      CUSTOMER_REPLY_CLOSED_LOG_ENABLED: cohortCapableFlag(
        env,
        "CUSTOMER_REPLY_CLOSED_LOG_ENABLED",
      ),
      // Read per request by config.ts customerReplyOutlookOpenTo
      // (mail/today-customer-replies.ts): Outlook mail in Today's customer
      // replies; also needs OUTLOOK_INBOX_ENABLED. True for "true" or "cohort".
      CUSTOMER_REPLY_OUTLOOK_ENABLED: cohortCapableFlag(env, "CUSTOMER_REPLY_OUTLOOK_ENABLED"),
      // Read per request by config.ts customerReplyChineseOpenTo
      // (mail/customer-request-zh.ts): Chinese requests in Today's customer
      // replies. True for "true" or "cohort".
      CUSTOMER_REPLY_CHINESE_ENABLED: cohortCapableFlag(env, "CUSTOMER_REPLY_CHINESE_ENABLED"),
      // Read per request by config.ts slackLive/slackOpenTo (routes/slack-*.ts,
      // /me user.slack). True for "true" or "cohort".
      SLACK_ENABLED: cohortCapableFlag(env, "SLACK_ENABLED"),
      // Read per request by config.ts kakaoImportLive/kakaoImportOpenTo
      // (routes/kakao-import.ts, /me user.kakaoImport). True for "true" or "cohort".
      KAKAO_IMPORT_ENABLED: cohortCapableFlag(env, "KAKAO_IMPORT_ENABLED"),
      // Read per request by config.ts shellV3Live/shellV3OpenTo (only on top of
      // UNIFIED_HOME; routes/today-needs-you.ts, /me user.shellV3). True for
      // "true" or "cohort".
      SHELL_V3: cohortCapableFlag(env, "SHELL_V3"),
      // Read per request by config.ts peopleHomeOpenTo (only on top of SHELL_V3;
      // routes/email-answers.ts, /me user.peopleHome). True for "true" or "cohort".
      PEOPLE_HOME: cohortCapableFlag(env, "PEOPLE_HOME"),
      // Read per request by config.ts liquidGlassOpenTo (only on top of
      // PEOPLE_HOME; /me user.liquidGlass). True for "true" or "cohort".
      LIQUID_GLASS: cohortCapableFlag(env, "LIQUID_GLASS"),
      // Read per request by config.ts homeQueueMineOpenTo (only on top of
      // PEOPLE_HOME; routes/today-needs-you.ts). True for "true" or "cohort".
      HOME_QUEUE_MINE_ENABLED: cohortCapableFlag(env, "HOME_QUEUE_MINE_ENABLED"),
      // Read per opened mail by config.ts mailSecondLookOpenTo
      // (mail/second-look-read.ts). True for "true" or "cohort".
      MAIL_SECOND_LOOK_ENABLED: cohortCapableFlag(env, "MAIL_SECOND_LOOK_ENABLED"),
      // Read per request by config.ts codeEnterLive (routes/notifications.ts
      // …/desktop-verification-codes/:id/enter). True for "true" or "cohort".
      CODE_ENTER: cohortCapableFlag(env, "CODE_ENTER"),
      // Only on top of CODE_ENTER, for the Mac app (config.ts codeEnterOpenTo).
      CODE_ENTER_MAC: cohortCapableFlag(env, "CODE_ENTER_MAC"),
      // Read per request by config.ts calendarV2Live/calendarV2OpenTo and
      // schedulingPanelLive/schedulingPanelOpenTo (routes/calendar.ts,
      // calendar-freebusy.ts, email-scheduling.ts, /me user.calendarV2 and
      // user.schedulingPanel). True for "true" or "cohort".
      CALENDAR_V2: cohortCapableFlag(env, "CALENDAR_V2"),
      // Read per request by config.ts calendarRsvpLive() (routes/calendar-rsvp.ts).
      CALENDAR_RSVP_ENABLED: cohortCapableFlag(env, "CALENDAR_RSVP_ENABLED"),
      SCHEDULING_PANEL: cohortCapableFlag(env, "SCHEDULING_PANEL"),
      // Read per tick by config.ts waitDigestOpenTo (agentcore/proactive-actions.ts):
      // the merged reply-wait reminder in the morning window. True for "true" or "cohort".
      NOTIFY_WAIT_DIGEST: cohortCapableFlag(env, "NOTIFY_WAIT_DIGEST"),
      // Read per push by config.ts pushQuoteOpenTo / pushPresentationOpenTo
      // (notify/push.ts, push-apns.ts). True for "true" or "cohort".
      NOTIFY_PUSH_QUOTE: cohortCapableFlag(env, "NOTIFY_PUSH_QUOTE"),
      NOTIFY_PUSH_PRESENTATION: cohortCapableFlag(env, "NOTIFY_PUSH_PRESENTATION"),
      // Attention engine v3 policy (P3): interrupt budget on PUSH notifications.
      // Founder flip only, after replay + shadow data. Requires JUDGE_V3_SHADOW.
      JUDGE_V3_POLICY: dynamicFlag(env, "JUDGE_V3_POLICY"),
      // Read per request by judge/v3/playground-facts.ts: the key-free
      // playground sorts with facts and policy v3 instead of the v2 scores.
      PLAYGROUND_FACTS_ENABLED: dynamicFlag(env, "PLAYGROUND_FACTS_ENABLED"),
      // Read per request by judge/v3/playground-sender.ts: on a facts result
      // whose lane depends on the sender, the page asks whether the visitor
      // knows them. Does nothing without PLAYGROUND_FACTS_ENABLED.
      PLAYGROUND_SENDER_QUESTION: dynamicFlag(env, "PLAYGROUND_SENDER_QUESTION"),
      // Read per request by judge/v3/due-source.ts isDueHorizonOpenTo (deadline
      // plan stage SB): each lane page's v3 block carries the mail's deadline,
      // and the QUEUE lane sorts by it. Lanes are not touched. True for "true"
      // or "cohort".
      DUE_HORIZON: cohortCapableFlag(env, "DUE_HORIZON"),
      // Read per call by config.ts llmUnitEconomicsEnabled(): the plan snapshot
      // on LlmUsageLog, GET /api/admin/llm-unit-economics and the daily
      // unit-cost alert (billing/llm-unit-economics.ts).
      LLM_UNIT_ECONOMICS_ENABLED: dynamicFlag(env, "LLM_UNIT_ECONOMICS_ENABLED"),
      // Read per call by judge/poc-judge.ts isJudgeTimeAnchorEnabled (S0 §16-4
      // A-1): the v2 judge sees the received time and "now" in the user's zone
      // and scores urgency in absolute hours. Judge Eval gates push-precision
      // and the 24h contrast pairs only when this is on. True for "true" or
      // "cohort" (ROLLOUT_COHORT_USER_IDS only; the eval needs "true").
      JUDGE_TIME_ANCHOR: cohortCapableFlag(env, "JUDGE_TIME_ANCHOR"),
      // Read per judge call by judge/alert-push.ts: a proven service's risk alert or
      // stopped-service payment failure may ring. True for "true" or "cohort".
      JUDGE_ALERT_PUSH: cohortCapableFlag(env, "JUDGE_ALERT_PUSH"),
      // Read per call by pim/due-digest.ts dueDigestOpenTo (the deadline plan,
      // decision 4): open USER commitments from mail asks and the user's own
      // promises, the daily due-soon bundle, Today's "Due soon" group and its
      // "Already handled". True for "true" or "cohort".
      DUE_DIGEST: cohortCapableFlag(env, "DUE_DIGEST"),
      // Missing here until 2026-12-31. Read by config.ts
      // flagMode, for everyone or the cohort.
      FAILED_SEND_KEPT_ENABLED: cohortCapableFlag(env, "FAILED_SEND_KEPT_ENABLED"),
      AGENT_SKIP_UNCHANGED_ENABLED: cohortCapableFlag(env, "AGENT_SKIP_UNCHANGED_ENABLED"),
      CHAT_DRAFT_EDIT_ENABLED: cohortCapableFlag(env, "CHAT_DRAFT_EDIT_ENABLED"),
      CHAT_SOURCES_ENABLED: cohortCapableFlag(env, "CHAT_SOURCES_ENABLED"),
      CHAT_STEPS_ENABLED: cohortCapableFlag(env, "CHAT_STEPS_ENABLED"),
      CHAT_TURN_CACHE_ENABLED: cohortCapableFlag(env, "CHAT_TURN_CACHE_ENABLED"),
      KLORN_MAILBOX_ENABLED: cohortCapableFlag(env, "KLORN_MAILBOX_ENABLED"),
      CONTEXT_MEETING_PREP_ENABLED: cohortCapableFlag(env, "CONTEXT_MEETING_PREP_ENABLED"),
      DRIVE_ENABLED: cohortCapableFlag(env, "DRIVE_ENABLED"),
      DRIVE_SUMMARIES_ENABLED: cohortCapableFlag(env, "DRIVE_SUMMARIES_ENABLED"),
      GOOGLE_DRIVE_ENABLED: cohortCapableFlag(env, "GOOGLE_DRIVE_ENABLED"),
      IMAP_PRESETS_ENABLED: cohortCapableFlag(env, "IMAP_PRESETS_ENABLED"),
      KLORN_DRIVE_ENABLED: cohortCapableFlag(env, "KLORN_DRIVE_ENABLED"),
      TEAMS_ENABLED: cohortCapableFlag(env, "TEAMS_ENABLED"),
      CHAT_MAIL_ACTIONS_ENABLED: cohortCapableFlag(env, "CHAT_MAIL_ACTIONS_ENABLED"),
      CHAT_MAIL_SEND_ENABLED: cohortCapableFlag(env, "CHAT_MAIL_SEND_ENABLED"),
      CHAT_PANEL_V2: cohortCapableFlag(env, "CHAT_PANEL_V2"),
      KEYBOARD_TRIAGE: cohortCapableFlag(env, "KEYBOARD_TRIAGE"),
      MAIL_V3: cohortCapableFlag(env, "MAIL_V3"),
      MEETING_QUESTIONS_ENABLED: cohortCapableFlag(env, "MEETING_QUESTIONS_ENABLED"),
      TIME_ZONE_TRAVEL_PROMPT: cohortCapableFlag(env, "TIME_ZONE_TRAVEL_PROMPT"),
      // Read by a config.ts function each, for everyone or no one.
      ACTIVITY_MAIL_SYNC_DISABLED: dynamicFlag(env, "ACTIVITY_MAIL_SYNC_DISABLED"),
      CALDAV_CALENDAR_ENABLED: dynamicFlag(env, "CALDAV_CALENDAR_ENABLED"),
      CALENDAR_CANCELLATION_SYNC_ENABLED: dynamicFlag(env, "CALENDAR_CANCELLATION_SYNC_ENABLED"),
      CALENDAR_HIDE_DECLINED_ENABLED: dynamicFlag(env, "CALENDAR_HIDE_DECLINED_ENABLED"),
      DEVICE_CALENDAR_ENABLED: dynamicFlag(env, "DEVICE_CALENDAR_ENABLED"),
      GENERIC_IMAP_ENABLED: dynamicFlag(env, "GENERIC_IMAP_ENABLED"),
      LINKED_CALENDAR_SYNC_ENABLED: dynamicFlag(env, "LINKED_CALENDAR_SYNC_ENABLED"),
      MCP_OAUTH_ENABLED: dynamicFlag(env, "MCP_OAUTH_ENABLED"),
      MCP_WRITE_TOOLS_ENABLED: dynamicFlag(env, "MCP_WRITE_TOOLS_ENABLED"),
      NAVER_LOGIN_ENABLED: dynamicFlag(env, "NAVER_LOGIN_ENABLED"),
      OUTLOOK_CALENDAR_ENABLED: dynamicFlag(env, "OUTLOOK_CALENDAR_ENABLED"),
      PADDLE_CANCEL_ORPHANS_ENABLED: dynamicFlag(env, "PADDLE_CANCEL_ORPHANS_ENABLED"),
      PUSH_QUIET_HOLD_DISABLED: dynamicFlag(env, "PUSH_QUIET_HOLD_DISABLED"),
      PUSH_ZOMBIE_EVICTION: dynamicFlag(env, "PUSH_ZOMBIE_EVICTION"),
      TEAM_MODE_ENABLED: dynamicFlag(env, "TEAM_MODE_ENABLED"),
      UNIFIED_CALENDAR_READ_ENABLED: dynamicFlag(env, "UNIFIED_CALENDAR_READ_ENABLED"),
      APPLE_LOGIN_ENABLED: dynamicFlag(env, "APPLE_LOGIN_ENABLED"),
      IMAP_ACTIONS_ENABLED: dynamicFlag(env, "IMAP_ACTIONS_ENABLED"),
      IMAP_MOVE_ACTIONS_ENABLED: dynamicFlag(env, "IMAP_MOVE_ACTIONS_ENABLED"),
      IMAP_SEND_ENABLED: dynamicFlag(env, "IMAP_SEND_ENABLED"),
      MAIL_V2: dynamicFlag(env, "MAIL_V2"),
      MANUAL_SEND_RECEIPTS_ENABLED: dynamicFlag(env, "MANUAL_SEND_RECEIPTS_ENABLED"),
      ONBOARDING_V2: dynamicFlag(env, "ONBOARDING_V2"),
      UNIFIED_HOME: dynamicFlag(env, "UNIFIED_HOME"),
      // Only the word "true" turns these on, each in the file that reads it.
      APNS_PRODUCTION: onlyTrueFlag(env, "APNS_PRODUCTION"),
      DAILY_DIGEST_ENABLED: onlyTrueFlag(env, "DAILY_DIGEST_ENABLED"),
      EGRESS_METER_ENABLED: onlyTrueFlag(env, "EGRESS_METER_ENABLED"),
      GMAIL_LABEL_MODE_ENABLED: onlyTrueFlag(env, "GMAIL_LABEL_MODE_ENABLED"),
      PMF_PROBE_ENABLED: onlyTrueFlag(env, "PMF_PROBE_ENABLED"),
      PROACTIVE_DRAFT_ENABLED: onlyTrueFlag(env, "PROACTIVE_DRAFT_ENABLED"),
      BETA_GATE_ENABLED: onlyTrueFlag(env, "BETA_GATE_ENABLED"),
      SCREENER_ENABLED: onlyTrueFlag(env, "SCREENER_ENABLED"),
      // mail/html-body-prune.ts: "true" or "1".
      HTML_BODY_PRUNE_ENABLED: trueOrOneFlag(env, "HTML_BODY_PRUNE_ENABLED"),
      // The brake of all background work (scheduler-heartbeat.ts), and the pause
      // of the audit clean-up (org/audit-retention.ts).
      BACKGROUND_AGENTS_DISABLED: dynamicFlag(env, "BACKGROUND_AGENTS_DISABLED"),
      ORG_AUDIT_RETENTION_DISABLED: dynamicFlag(env, "ORG_AUDIT_RETENTION_DISABLED"),
    },
    configured: {
      GMAIL_PUBSUB_TOPIC: Boolean(env.GMAIL_PUBSUB_TOPIC),
      EMBEDDING_MODEL: Boolean(env.EMBEDDING_MODEL),
      TWILIO_ACCOUNT_SID: Boolean(env.TWILIO_ACCOUNT_SID),
      SENTRY_DSN: Boolean(env.SENTRY_DSN),
      MS_CLIENT_ID: Boolean(env.MS_CLIENT_ID),
      OBJECT_STORAGE_BUCKET: Boolean(env.OBJECT_STORAGE_BUCKET),
      JUDGE_V3_PUSH_BUDGET: Boolean(env.JUDGE_V3_PUSH_BUDGET),
    },
  };
}

/**
 * A flag that also takes `cohort` (config.ts flagMode): true when it reaches
 * anyone, on for everyone or for the cohort. The report does not tell the two
 * apart; ROLLOUT_COHORT_USER_IDS and the env value do. Pure over `env`.
 */
function cohortCapableFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  const value = (env[key] ?? "").trim().toLowerCase();
  return TRUTHY.has(value) || value === "cohort";
}

/** Read as `=== "true"`: any other word leaves it off. */
function onlyTrueFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  return env[key] === "true";
}

/** Read as true or 1; "on" and "yes" leave it off. */
function trueOrOneFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  return env[key] === "true" || env[key] === "1";
}

/** Read as true, 1 or yes; "on" leaves it off. */
function withoutOnFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  return ["true", "1", "yes"].includes((env[key] ?? "").toLowerCase());
}

/** Default-ON dynamic flag: set the env var to "false"/"0"/"off" to disable. */
function defaultOnFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  const raw = (env[key] ?? "").toLowerCase();
  return !FALSY.has(raw);
}

/**
 * The switches of this report that are set to a word their reader does not
 * understand: "on" where only "true" counts, "ture", "disabled" on a default-ON
 * flag. Such a switch stays as if nobody had set it, without a word (2026-12-31:
 * a rehearsal ran with fifteen of them off that way). Names only.
 */
export function switchesNotUnderstood(env: NodeJS.ProcessEnv = process.env): string[] {
  const { importTime, dynamic } = collectFeatureFlags(env);
  const isOn = { ...importTime, ...dynamic };
  const names = Object.keys(isOn);
  const noWord = Object.fromEntries(names.map((name) => [name, "?"])) as NodeJS.ProcessEnv;
  const onByDefault = collectFeatureFlags(noWord).dynamic;
  return names.filter((name) => {
    const word = (env[name] ?? "").trim().toLowerCase();
    if (word === "" || FALSY.has(word)) return false;
    return onByDefault[name] ? !TRUTHY.has(word) : !isOn[name];
  });
}

/** One line at the start when there are any. It changes no switch. */
export function warnOfSwitchesNotUnderstood(env: NodeJS.ProcessEnv = process.env): void {
  const names = switchesNotUnderstood(env);
  if (names.length === 0) return;
  console.warn(`[CONFIG] value not understood, switch left at its default: ${names.join(", ")}`);
}

/**
 * Ontology v2 classification (5 tiers + autoEligible; docs/design/
 * tier-ontology-v2.md). Flipped default-ON 2026-08-18 by founder decision
 * ("분류 6개 왜 아직 안 했냐") — TIER_V2_ENABLED=false is the emergency
 * kill switch back to the v1 4-tier rule.
 */
export function tierV2Enabled(): boolean {
  return defaultOnFlag(process.env, "TIER_V2_ENABLED");
}

/**
 * Attention engine v3 policy (docs/design/attention-engine-v3.md, P3).
 * Default OFF; the founder flips it after replay and shadow data. It applies
 * per user, only to users JUDGE_V3_SHADOW covers: use
 * isJudgeV3PolicyEnabled(userId) in judge/v3/flags.ts, not this, on any
 * per-user path.
 */
export function judgeV3PolicyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return dynamicFlag(env, "JUDGE_V3_POLICY");
}

/**
 * auto 모드 unattended replies for autoEligible items. Default-ON since
 * 2026-08-18 (founder: "auto는 답장도 직접 알아서 하도록" — 한번에 싹 다).
 * The REAL gate is per-user: nothing sends unless the user set
 * attentionMode=AUTO in settings and holds the entitlement.
 * AUTO_MODE_SEND_ENABLED=false is the global kill switch.
 */
export function autoModeSendEnabled(): boolean {
  return defaultOnFlag(process.env, "AUTO_MODE_SEND_ENABLED");
}

/**
 * Spam-lane ingestion: sync the most recent SPAM-labeled Gmail messages so a
 * real mail Gmail wrongly spammed still reaches the queue (never PUSH — see
 * the judge's spam floor). Dynamic; OFF = the historical INBOX-only sync.
 */
export function spamIntakeEnabled(): boolean {
  // Default-ON since 2026-08-18 (same founder go as the tier flip; capped at
  // 10/sweep). SPAM_INTAKE_ENABLED=false disables.
  return defaultOnFlag(process.env, "SPAM_INTAKE_ENABLED");
}

/**
 * Today leaves out promotions that are over and expired sign-in codes
 * (judge/today-ended-mail.ts). Default ON; TODAY_ENDED_MAIL_ENABLED=false lists
 * them again and skips the query.
 */
export function todayEndedMailEnabled(): boolean {
  return defaultOnFlag(process.env, "TODAY_ENDED_MAIL_ENABLED");
}

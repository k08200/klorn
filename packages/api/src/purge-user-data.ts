import { utcDayKey as dayKeyOf, weekStart } from "./billing/ai-week.js";
import type { db } from "./db.js";
import { FREE_SEND_WINDOW_MS } from "./mail/free-send-count.js";
import { NOT_KLORN_ADDRESS } from "./mail/klorn-mailbox.js";

/** The Prisma client (or a $transaction client cast to it) — exposes every model. */
type PurgeTx = typeof db;

/**
 * Delete every data-bearing row a user owns, keeping only the User account row.
 * Backs `DELETE /api/user/me/data`.
 *
 * Google / CASA require COMPLETE deletion of data obtained via Google APIs on
 * request, so this MUST stay exhaustive — every user-scoped model belongs here,
 * or in the test's KEPT_WITH_ACCOUNT list with its reason (a schema-driven
 * guard fails on any model with a userId that is neither).
 * A regression that drops one silently strands user data (this list has
 * regressed before: linked-account OAuth tokens and verbatim email excerpts
 * were surviving). `purge-user-data.test.ts` asserts the required set. Every
 * table below FKs to `User` (onDelete: Cascade). The other foreign keys among
 * them are CalendarEvent.sourceAccountId -> LinkedCalendarAccount (C2) and
 * DriveFile.sourceAccountId -> LinkedDriveAccount (D5a), which also cascade:
 * deleting an account removes its synced events or indexed files, and deleting
 * those never touches an account, so delete order is still unconstrained.
 */
const UTC_DAY_KEY_LENGTH = 10;

function utcDayKey(): string {
  return new Date().toISOString().slice(0, UTC_DAY_KEY_LENGTH);
}

/**
 * Remove what lets a sync, a scheduled job or an agent act for the user: the
 * primary and linked grants, the automation config, the apps connected over MCP
 * OAuth, the API keys (revoked) and the credentials kept on the account row. No background path re-creates a
 * grant (token refreshes are updates; only a consent flow the user starts
 * upserts one), so once this commits no new mail, calendar or drive sync starts
 * for the user. The one exception is pushed, not synced: the Klorn address's
 * mailbox (KLORN, step E1a) is kept, so mail sent to the address keeps arriving
 * after a wipe (the inbound webhook, E1b; it drops what predates the wipe). Not
 * every writer depends on these rows: the login-briefing
 * timer (routes/auth.ts) upserts the automation config, and the all-user jobs
 * (sender traits, digests) work from stored rows until those are gone. Part of
 * `purgeUserData`; the data wipe also runs it alone first, in its own short
 * transaction.
 */
export async function revokeUserAccess(tx: PurgeTx, userId: string): Promise<void> {
  const scope = { where: { userId } };

  // The primary Google grant. Its existence is the app-wide "has Gmail" check.
  await tx.userToken.deleteMany(scope);
  // Secondary linked Google accounts hold live, decryptable OAuth access/refresh
  // tokens + the linked account's email — Google API data that must not survive
  // a deletion request (previously only removed by manual per-account unlink).
  // The Klorn address's mailbox (KLORN, step E1a) is no grant: it holds no
  // credentials and belongs to the account like its address (KlornAddress, kept),
  // so mail to the address still arrives after a wipe. Its mail goes with
  // purgeUserData; account deletion's cascade takes the row.
  await tx.linkedInboxAccount.deleteMany({ where: { userId, ...NOT_KLORN_ADDRESS } });
  await tx.linkedCalendarAccount.deleteMany(scope);
  // A linked Google Drive / OneDrive account (D5a): its OAuth token pair and
  // address. Its cascade reaches only that account's GOOGLE/ONEDRIVE DriveFile
  // rows (a KLORN row has no account), never a Klorn file whose object must go
  // first.
  await tx.linkedDriveAccount.deleteMany(scope);
  // What the scheduler runs for the user (auto-mode, auto-reply, briefings).
  await tx.automationConfig.deleteMany(scope);
  // API keys are REVOKED, not deleted: a purged account that re-links Google
  // must not be readable (or, with write tools on, writable) through a key
  // minted before the purge. The revoked row is inert — authenticateApiKey
  // rejects it — and stays so the audit history still names its key.
  await tx.apiKey.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  // Apps connected over MCP OAuth (Claude, ChatGPT): deleted, so every access
  // and refresh token stops at once. Nothing kept names them; a code the user
  // approved before the wipe cannot bring one back (McpOAuthGrant is fenced).
  await tx.mcpOAuthToken.deleteMany(scope);
  await tx.mcpOAuthGrant.deleteMany(scope);
  // Credentials the user gave Klorn, kept on the account row: the retired Naver
  // IMAP and GitHub tokens, the user's own (BYOK) LLM keys, the Telegram link.
  // The account and its sign-in stay; these are re-entered after a wipe.
  await tx.user.updateMany({
    where: { id: userId },
    data: {
      naverImapEmail: null,
      naverImapPasswordCipher: null,
      naverImapHost: null,
      naverImapConnectedAt: null,
      githubTokenCipher: null,
      githubConnectedAt: null,
      githubLastPolledAt: null,
      anthropicApiKey: null,
      geminiApiKey: null,
      aiKeyFailingSince: null,
      aiKeyFailure: null,
      aiKeyNoticeAt: null,
      telegramChatId: null,
      telegramLinkCode: null,
      telegramLinkCodeExpiresAt: null,
      // The co-attendance watermark goes with the counts and markers it describes
      // (purgeUserData): left behind, a reconnect would start counting at the day
      // after it and never recount the wiped days.
      coAttendanceCountedThrough: null,
    },
  });
}

export async function purgeUserData(tx: PurgeTx, userId: string): Promise<void> {
  const scope = { where: { userId } };

  await revokeUserAccess(tx, userId);
  // SenderTrait.evidenceText holds verbatim quoted email content.
  await tx.senderTrait.deleteMany(scope);
  // SenderLabel: the user's own relationship corrections, keyed by address.
  await tx.senderLabel.deleteMany(scope);
  // SentMessage: headers of the user's own sent mail.
  await tx.sentMessage.deleteMany(scope);
  // SendReceipt: the floor receipt of each manual send — recipient (receipt
  // target) and payload hash, written while MANUAL_SEND_RECEIPTS_ENABLED is on.
  await tx.sendReceipt.deleteMany(scope);
  // SendClaim: an in-flight smart-action Send's claim (mail id + payload hash),
  // normally gone once its receipt is written; a dead request's row stays until taken over.
  await tx.sendClaim.deleteMany(scope);
  // FreeSendSlot: how many people a Free user's own mail went to, no address. The
  // last day stays, as the daily AI allowance does: a wipe is not a new limit.
  await tx.freeSendSlot.deleteMany({
    where: { userId, createdAt: { lt: new Date(Date.now() - FREE_SEND_WINDOW_MS) } },
  });
  // WeeklyTaste: a count per week, no mail data. This week's stays, for the same reason.
  await tx.weeklyTaste.deleteMany({
    where: { userId, week: { lt: dayKeyOf(weekStart(new Date())) } },
  });
  // HeldSend: a message held for its undo window (MAIL_V3): recipient, subject
  // and body until it is sent, then the send outcome.
  await tx.heldSend.deleteMany(scope);
  // ImapMovedMessage: where trash/archive parked the user's Naver and iCloud mail
  // (folder, UID, subject and Message-ID of each message).
  await tx.imapMovedMessage.deleteMany(scope);
  // McpWriteAudit: what an agent changed through the user's API keys — opaque
  // message ids and argument hashes, no content, but still the user's history.
  await tx.mcpWriteAudit.deleteMany(scope);
  // DataExportAudit: the user's own exports (format, outcome, counts), no content.
  await tx.dataExportAudit.deleteMany(scope);
  // RuleChangeAudit: the user's own Rules DSL applies (counts, text hash), no rules.
  await tx.ruleChangeAudit.deleteMany(scope);
  // Slack (docs/providers/slack.md): message text, episode verdicts, and the
  // connection holding the encrypted signing secret.
  await tx.slackMessage.deleteMany(scope);
  await tx.slackEpisode.deleteMany(scope);
  await tx.slackConnection.deleteMany(scope);
  // KakaoTalk import (docs/providers/kakaotalk-import.md): message text awaiting
  // processing, then the import rows (counts and timestamps, no text).
  await tx.kakaoImportMessage.deleteMany(scope);
  await tx.kakaoImport.deleteMany(scope);
  // Mail cleanup ledger (docs/design/mail-cleanup-actions.md): provider ids,
  // the user's own filters, and the sender and subject of auto-tidied mail.
  // Items before their batches.
  await tx.mailActionItem.deleteMany(scope);
  await tx.mailActionBatch.deleteMany(scope);
  await tx.mailActionPlan.deleteMany(scope);
  // Sender blocks (PR4): the addresses and domains the user blocked. Their
  // PIN_TIER rules go with the EmailRule rows.
  await tx.senderBlock.deleteMany(scope);
  // MailTidyShadow: which mails auto-tidy would have moved (ids and codes).
  await tx.mailTidyShadow.deleteMany(scope);
  // MailTidySender: the senders whose bulk mail auto-tidy deletes, keeps or asks about.
  await tx.mailTidySender.deleteMany(scope);
  // KeptCoupon: coupons read from the user's mail, codes included.
  await tx.keptCoupon.deleteMany(scope);
  await tx.keptBill.deleteMany(scope);
  // ProfilePhoto: the person's photo and who may see it.
  await tx.profilePhoto.deleteMany(scope);

  await tx.emailAttachment.deleteMany(scope);
  await tx.candidateIntake.deleteMany(scope);
  await tx.emailLabelFeedback.deleteMany(scope);
  await tx.emailProcessingLog.deleteMany(scope);
  await tx.emailMessage.deleteMany(scope);
  await tx.emailRule.deleteMany(scope);
  await tx.decisionLabel.deleteMany(scope);
  // AttentionFacts: v3 shadow facts per item — evidence quotes from the mail.
  await tx.attentionFacts.deleteMany(scope);
  await tx.learnedRule.deleteMany(scope);
  await tx.calibrationSnapshot.deleteMany(scope);
  await tx.devicePushToken.deleteMany(scope);
  await tx.device.deleteMany(scope);
  await tx.pushDeliveryLog.deleteMany(scope);
  await tx.pushRingEvent.deleteMany(scope);
  await tx.phoneEscalation.deleteMany(scope);
  await tx.actionOutbox.deleteMany(scope);
  await tx.skill.deleteMany(scope);
  await tx.activatedPlaybook.deleteMany(scope);
  await tx.feedbackPolicyPreference.deleteMany(scope);
  await tx.workContextSnapshot.deleteMany(scope);
  // Today's ledger row holds counts only (no content) and IS the daily spend
  // cap: deleting it would let repeated wipes reset the cap.
  await tx.llmCostLedger.deleteMany({ where: { userId, dayKey: { not: utcDayKey() } } });
  await tx.llmUsageLog.deleteMany(scope);
  await tx.pushSubscription.deleteMany(scope);
  await tx.notification.deleteMany(scope);
  await tx.agentLog.deleteMany(scope);
  await tx.calendarEvent.deleteMany(scope);
  // Per-contact co-attendance counts, and the markers of the meetings counted.
  await tx.contactCoAttendance.deleteMany(scope);
  await tx.coAttendanceMeeting.deleteMany(scope);
  // DriveFileSummary: model summaries of the user's files (D4); DriveSummaryUsage:
  // their daily count. Both cascade with DriveFile and User; deleted by name so
  // this list stays the complete record.
  await tx.driveFileSummary.deleteMany(scope);
  await tx.driveSummaryUsage.deleteMany(scope);
  // DriveFile: the metadata index of the user's files (names, sizes, links). D2
  // writes no bytes; D3 must delete a Klorn file's object before its row goes.
  await tx.driveFile.deleteMany(scope);
  await tx.tokenUsage.deleteMany(scope);
  await tx.memory.deleteMany(scope);
  await tx.conversationSummary.deleteMany({ where: { conversation: { userId } } });
  await tx.message.deleteMany({ where: { conversation: { userId } } });
  await tx.conversation.deleteMany(scope);
  await tx.task.deleteMany(scope);
  await tx.note.deleteMany(scope);
  await tx.contactEngagementScore.deleteMany(scope);
  await tx.contactTrustScore.deleteMany(scope);
  await tx.contact.deleteMany(scope);
  await tx.reminder.deleteMany(scope);
  await tx.commitment.deleteMany(scope);
  // CommitmentActionReceipt: receipts of the due-soon bundle and of "Already
  // handled" (DUE_DIGEST): commitment ids and hashes of what was sent.
  await tx.commitmentActionReceipt.deleteMany(scope);
  await tx.feedbackEvent.deleteMany(scope);
  await tx.attentionItem.deleteMany(scope);
  // Built from the user's mail (Gmail data): summaries of contacts and threads,
  // and the screener's decisions about senders.
  await tx.contactDossier.deleteMany(scope);
  await tx.threadBrief.deleteMany(scope);
  await tx.screenerDecision.deleteMany(scope);
  // Agent actions awaiting approval can hold drafts and mail excerpts; most
  // cascade from their conversation, these catch any that do not.
  await tx.pendingAction.deleteMany(scope);
  await tx.analyticsEvent.deleteMany(scope);
  await tx.pmfResponse.deleteMany(scope);
  // Third-party addresses the user typed (like contacts); owner-scoped, never shared.
  await tx.team.deleteMany(scope);
  // The free/busy consent goes back to its default (not shared). Membership
  // itself stays: it is the account's seat, not data obtained from a provider.
  await tx.availabilityGrant.deleteMany(scope);
  // Per-contact consent for unattended actions (addresses the user approved):
  // a wipe returns to "nobody approved", so nothing is answered unattended
  // until the user approves again.
  await tx.contactAutonomyGrant.deleteMany(scope);
}

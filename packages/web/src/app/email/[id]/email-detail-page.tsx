"use client";

import type {
  EmailUnsubscribeResponse,
  MailState,
  ReplyAllWire,
  WebsiteFormSource,
} from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import AuthGuard from "../../../components/auth-guard";
import { BlockSenderSheet } from "../../../components/block-sender-sheet";
import { useConfirm } from "../../../components/confirm-dialog";
import { useGoWithout } from "../../../components/go-without-files";
import { AddressChoice } from "../../../components/mail/address-choice";
import { fileRefusalKey, mailFilesProblem } from "../../../components/mail/compose-limits";
import { holdSend } from "../../../components/mail/held-send-store";
import { AttachFilesButton, MailFileList } from "../../../components/mail/mail-files";
import { isHeldSend, mailV3On, replyFromSuggestion } from "../../../components/mail/mail-v3-model";
import { SendWaiting } from "../../../components/mail/send-waiting";
import MailHtmlBody from "../../../components/mail-html-body";
import { ProFeatureNotice, ProTeaser } from "../../../components/pro-feature-notice";
import { ProTrialOffer } from "../../../components/pro-trial-offer";
import { draftTomorrowKey } from "../../../components/smart-actions/draft-failure";
import { SmartActionsRow } from "../../../components/smart-actions/smart-actions-row";
import { useToast } from "../../../components/toast";
import { TrustBadgeChip } from "../../../components/trust-badge";
import Button from "../../../components/ui/button";
import ErrorAlert from "../../../components/ui/error-alert";
import LoadingState from "../../../components/ui/loading-state";
import { UnsubscribeSheet } from "../../../components/unsubscribe-sheet";
import { askContextForMails } from "../../../lib/actions/ask-about";
import { useAskAbout } from "../../../lib/actions/use-ask-about";
import { API_BASE, apiFetch, authHeaders } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { apiErrorField, apiErrorStatus, isEntitlementRefusal } from "../../../lib/entitlement";
import { textWait } from "../../../lib/hotkeys";
import { useT } from "../../../lib/i18n";
import { linkifyText } from "../../../lib/linkify";
import { fourStatesOn } from "../../../lib/mail-state";
import { hapticSuccess, hapticWarning } from "../../../lib/native/haptics";
import { openExternal } from "../../../lib/native/shell";
import { hasOpenField } from "../../../lib/open-fields";
import { maySendOwnMail, sendRefusalOf } from "../../../lib/own-send";
import { isFreeUser } from "../../../lib/pro-moments";
import { queryKeys } from "../../../lib/query-keys";
import { blockMovedExisting } from "../../../lib/sender-blocks";
import { joinToastParts, type SenderRef, unsubscribeToast } from "../../../lib/sender-unsubscribe";
import { captureClientError } from "../../../lib/sentry";
import { serverErrorMessage } from "../../../lib/server-error";
import { settleUnsent } from "../../../lib/unsent-mail";
import { useKeyboardTriage } from "../../../lib/use-hotkeys";
import { useOwnSend } from "../../../lib/use-own-send";
import { useRouteParam } from "../../../lib/use-route-param";
import { isOffline, sendFailure } from "../../../lib/write-failure";
import {
  BATCH_HANDOFF_PARAMS,
  type BatchHandoff,
  CLEANUP_OFF,
  cleanupFlags,
  DONE_KEYS,
  errorCodeOf,
  errorKey,
  failureKey,
  type MailAction,
  type MailEntry,
  mailEntries,
  readBatchHandoff,
  writeBatchHandoff,
} from "../_v2/mail-cleanup-model";
import { patchStates } from "../_v2/patch-states";
import { postReminder } from "../_v2/post-reminder";
import { REMINDER_LABEL_KEYS } from "../_v2/reminders";
import { QUICK_LATER } from "../_v2/row-action-sheet";
import { undoBatches } from "../_v2/use-mail-cleanup";
import { useStateMove } from "../_v2/use-state-move";
import { readUndoAccount, UNDO_ACCOUNT_PARAM, undoRequest, writeUndoAccount } from "../mail-undo";
import { useLaneMove } from "../use-lane-move";
import { ForwardSheet } from "./_v2/forward-sheet";
import { ReaderActionRefused, runReaderMailAction } from "./_v2/reader-cleanup";
import { readerLeaveHref } from "./_v2/reader-model";
import { ReaderV2 } from "./_v2/reader-v2";
import { ReplyAllFields } from "./_v2/reply-all-fields";
import {
  extraRecipients,
  type ReplyRecipients,
  recipientsProblem,
  TO_SENDER,
} from "./_v2/reply-all-model";
import { composerEntryOnTop, type ReplyLayout } from "./_v2/reply-composer";
import { useDoneFeedback } from "./_v2/use-done-feedback";
import { useForward } from "./_v2/use-forward";
import { useReaderContext } from "./_v2/use-reader-context";
import { useReaderTriage } from "./_v2/use-reader-triage";
import {
  ActionItemsPanel,
  HEADER_OWNED_REPLY_CHOICES,
  LabelFeedbackControl,
  priorityLabel,
  ReplyNeededFeedbackControl,
} from "./analysis-controls";
import { formatBytes, ProfileFact, senderName } from "./atoms";
import { AttachmentAnalysis } from "./attachment-analysis";
import { COMPOSE_PATH, replyDraftSendRequest, replyWithFilesForm } from "./reply-draft-send";
import {
  fillReply,
  keepReply,
  keptReply,
  onReplyRestored,
  restoreReply,
  typedText,
} from "./reply-text";
import { EmailActionToolbar, EmailReminderQuickActions, UndoActionBanner } from "./toolbar";
// Domain types and the reminder option list live in ./types.ts so
// sibling components (atoms.tsx, toolbar.tsx, future
// candidate/attachment/reply extractions) can import them without
// going through page.tsx.
import type {
  AttachmentCandidateProfile,
  CandidateIntake,
  CandidateIntakeStatus,
  EmailAttachment,
  EmailDetail,
  EmailPriority,
  EmailReminderKey,
  EmailReminderOption,
  NextEmailSummary,
  ReplyDraft,
  UndoActionResponse,
  UndoableEmailAction,
  UndoNotice,
} from "./types";
import { EMAIL_REMINDER_OPTIONS } from "./types";
import {
  focusReplyEntry,
  REPLY_BODY_ID,
  REPLY_INTENT_INPUT_ID,
  useDetailTriage,
} from "./use-detail-triage";

type EmailQueueKey =
  | "all"
  | "reply-needed"
  | "urgent"
  | "unread"
  | "attachments"
  | "candidates"
  | "finance"
  | "legal"
  | "sales"
  | "support"
  | "automated";

const EMAIL_QUEUE_KEYS = new Set<EmailQueueKey>([
  "all",
  "reply-needed",
  "urgent",
  "unread",
  "attachments",
  "candidates",
  "finance",
  "legal",
  "sales",
  "support",
  "automated",
]);

function normalizeEmailQueue(value: string | null | undefined): EmailQueueKey {
  return value && EMAIL_QUEUE_KEYS.has(value as EmailQueueKey) ? (value as EmailQueueKey) : "all";
}

function parseUndoNotice(searchParams: ReturnType<typeof useSearchParams>): UndoNotice | null {
  const action = searchParams?.get("undoAction");
  const gmailId = searchParams?.get("undoGmailId")?.trim();
  if ((action !== "archive" && action !== "delete") || !gmailId) return null;
  return {
    action,
    gmailId,
    linkedInboxAccountId: readUndoAccount(searchParams),
    subject: searchParams?.get("undoSubject") || null,
  };
}

/** A clean-up batch handed over by the reader (MAIL_CLEANUP), as the undo notice. */
function batchUndoNotice(handoff: BatchHandoff): UndoNotice {
  return {
    action: handoff.action === "archive" ? "archive" : "delete",
    gmailId: "",
    linkedInboxAccountId: null,
    subject: handoff.subject,
    batch: handoff,
  };
}

function appendUndoParams(
  params: URLSearchParams,
  action: UndoableEmailAction,
  email: EmailDetail | null,
) {
  if (!email?.gmailId) return;
  params.set("undoAction", action);
  params.set("undoGmailId", email.gmailId);
  writeUndoAccount(params, email.linkedInboxAccountId);
  if (email.subject) params.set("undoSubject", email.subject);
}

interface ThreadDetail {
  threadId: string;
  subject: string;
  messageCount: number;
  messages: Array<{
    id: string;
    from: string;
    subject: string;
    snippet: string | null;
    date: string;
    isRead: boolean;
    priority: EmailPriority;
    summary: string | null;
    actionItems: string[];
  }>;
}

const REPLY_PRESETS_OPEN_KEY = "klorn.mailV2.replyPresetsOpen";

/**
 * A remembered on/off choice (localStorage). Starts off, reads the stored value
 * after mount, and never throws when storage is unavailable.
 */
function useStoredFlag(key: string): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(false);
  useEffect(() => {
    try {
      setValue(window.localStorage.getItem(key) === "1");
    } catch {
      // Storage unavailable: the choice just does not persist.
    }
  }, [key]);
  const store = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        // Storage unavailable: keep the choice for this visit only.
      }
    },
    [key],
  );
  return [value, store];
}

/** The v2 reader's slots while there is no mail to fill them with. */
const EMPTY_READER_SLOTS = {
  thread: null,
  reply: () => null,
  candidate: null,
  attachments: null,
  analysis: null,
  context: null,
};

function LegacyPlainBody({ body }: { body: string }) {
  return (
    <pre className="whitespace-pre-wrap break-words font-sans text-role-body leading-7 text-ink-strong">
      {linkifyText(body)}
    </pre>
  );
}

export default function EmailDetailPage() {
  return (
    <AuthGuard>
      <EmailDetailView />
    </AuthGuard>
  );
}

function EmailDetailView() {
  const { t, locale } = useT();
  const router = useRouter();
  // Leaving the mail: over the open reply composer's history entry, not past it.
  const leave = (href: string) => (composerEntryOnTop() ? router.replace(href) : router.push(href));
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const mayGoWithout = useGoWithout();
  const id = useRouteParam("id", "/email/");
  const shouldMarkRead = searchParams?.get("markRead") === "true";
  const queue = normalizeEmailQueue(searchParams?.get("queue"));
  // MAIL_V2 (productization plan P5b): the v2 reader shares this component's
  // state and handlers and replaces only what is rendered. Anything but an
  // explicit `true` keeps the legacy reader below exactly as it was.
  const authUser = useAuth().user;
  const mailV2 = authUser?.mailV2 === true;
  // MAIL_V3 (redesign 2026-12, mail.md §12 W3–W4): the reader's Brief, and a
  // held reply handed to the undo-send toast. Off: exactly the v2 reader.
  const mailV3 = mailV3On(authUser);
  // B4 (chat-assistant.md §12): hand this mail to the Assistant panel (SHELL_V3 + CHAT_PANEL_V2).
  const ask = useAskAbout();
  const askAbout = mailV3 ? ask : null;
  // MAIL_CLEANUP (mail-cleanup-actions PR3): the v2 reader's Done, Delete and
  // spam entries run on the action service, and its undo is the batch's. Off,
  // or in the legacy reader: today's routes, untouched.
  const cleanup = mailV2 ? cleanupFlags(authUser) : CLEANUP_OFF;
  const batchHandoff = cleanup.cleanup ? readBatchHandoff(searchParams) : null;
  const undoNotice = batchHandoff ? batchUndoNotice(batchHandoff) : parseUndoNotice(searchParams);
  // PR5: unsubscribe confirms in a sheet with "also archive existing mail" (server flag).
  const unsubscribeActions = authUser?.unsubscribeActions === true;
  const [unsubscribeTarget, setUnsubscribeTarget] = useState<SenderRef | null>(null);
  // PR4: More → "Block sender…" confirms in its own sheet (user.senderBlock, v2 reader only).
  const [blockEmailId, setBlockEmailId] = useState<string | null>(null);
  const reader = useReaderContext(id, mailV2, mailV3);
  const doneFeedback = useDoneFeedback();
  const [email, setEmail] = useState<EmailDetail | null>(null);
  const [nextEmail, setNextEmail] = useState<NextEmailSummary | null>(null);
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Which paid action a FREE user just tried (403 ENTITLEMENT_REQUIRED): the
  // upgrade notice renders next to it instead of the server's English refusal.
  const [proGate, setProGate] = useState<"draft" | "send" | "summary" | null>(null);
  const replyGateKey =
    proGate === "draft" ? "proOffer.replyDrafts" : proGate === "send" ? "ownSend.pro" : null;
  const ownSend = useOwnSend();
  const [reanalyzing, setReanalyzing] = useState(false);
  const [ocring, setOcring] = useState(false);
  // What the person wrote or chose; null = untouched. Kept while they read other mail.
  const [draft, setDraft] = useState<ReplyDraft | null>(() => (id ? keptReply(id) : null));
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
    if (id) keepReply(id, draft);
  }, [id, draft]);
  useEffect(
    () =>
      onReplyRestored((emailId, restored) => {
        if (emailId === id) setDraft(restored);
      }),
    [id],
  );
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [draftIntent, setDraftIntent] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [sendingDraft, setSendingDraft] = useState(false);
  /** The `error` a failed Send or draft gave: said beside Send too, the page's own line is far above it. */
  const [sendError, setSendError] = useState<string | null>(null);
  const [replySentCount, setReplySentCount] = useState(0);
  const [savingGmailDraft, setSavingGmailDraft] = useState(false);
  const [savingAttachmentCorrection, setSavingAttachmentCorrection] = useState<string | null>(null);
  const [gmailDraftUrl, setGmailDraftUrl] = useState<string | null>(null);
  const [selectedDraftAttachmentIds, setSelectedDraftAttachmentIds] = useState<string[]>([]);
  const [includeBriefAttachment, setIncludeBriefAttachment] = useState(true);
  const [updatingCandidate, setUpdatingCandidate] = useState(false);
  const [reminderBusy, setReminderBusy] = useState<EmailReminderKey | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<EmailDetail | { error: string }>(`/api/email/${id}`);
      if ("error" in data) {
        setError(data.error);
      } else {
        // Reading is a GET and side-effect free; marking read is an explicit
        // write on PATCH /:id/read. Fire-and-forget: a failed mark-read must
        // not break the reading pane, and the local state is set optimistically
        // so the header doesn't flash "unread".
        const markingRead = shouldMarkRead && !data.isRead;
        if (markingRead) {
          apiFetch(`/api/email/${id}/read`, {
            method: "PATCH",
            body: JSON.stringify({ isRead: true }),
          }).catch((err) => captureClientError(err, { scope: "email.markRead", id }));
        }
        setEmail(markingRead ? { ...data, isRead: true } : data);
        setSelectedDraftAttachmentIds([]);
        setIncludeBriefAttachment((data.attachments?.length ?? 0) > 0);
        // The v2 reader walks its list view (reader-context), not a queue.
        if (!mailV2) {
          apiFetch<{ next: NextEmailSummary | null }>(
            `/api/email/${id}/next?queue=${encodeURIComponent(queue)}`,
          )
            .then((nextData) => setNextEmail(nextData.next))
            .catch((err) => {
              setNextEmail(null);
              captureClientError(err, { scope: "email.next.load", id, queue });
            });
        }
        if (data.threadId) {
          apiFetch<ThreadDetail | { error: string }>(
            `/api/email/thread/${encodeURIComponent(data.threadId)}`,
          )
            .then((threadData) => setThread("error" in threadData ? null : threadData))
            .catch((err) => captureClientError(err, { scope: "email.thread.load", id }));
        } else {
          setThread(null);
        }
      }
    } catch (err) {
      captureClientError(err, { scope: "email.detail", id });
      setError(serverErrorMessage(err, t("emailDetail.error.load")));
    } finally {
      setLoading(false);
    }
  }, [id, queue, shouldMarkRead, t, mailV2]);

  useEffect(() => {
    load();
  }, [load]);

  const [summarizing, setSummarizing] = useState(false);
  // On-demand deep re-summary (AI 정리): the server persists richer
  // summary/keyPoints/actionItems, so a reload IS the merge.
  const summarize = useCallback(async () => {
    if (!id || summarizing) return;
    setSummarizing(true);
    setProGate(null);
    try {
      await apiFetch(`/api/email/${id}/summarize`, {
        method: "POST",
        body: JSON.stringify({ lang: locale }),
      });
      await load();
    } catch (err) {
      if (isEntitlementRefusal(err)) {
        setProGate("summary");
        return;
      }
      captureClientError(err, { scope: "email.summarize", id });
    } finally {
      setSummarizing(false);
    }
  }, [id, summarizing, locale, load]);

  const reanalyzeAttachments = async () => {
    if (!id || reanalyzing) return;
    setReanalyzing(true);
    setError(null);
    try {
      const data = await apiFetch<{
        analyzed: number;
        attachments: EmailAttachment[];
        candidateProfile: AttachmentCandidateProfile | null;
        candidateIntake: CandidateIntake | null;
      }>(`/api/email/${id}/attachments/analyze`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      });
      setEmail((prev) =>
        prev
          ? {
              ...prev,
              attachments: data.attachments,
              attachmentCount: data.attachments.length,
              candidateProfile: data.candidateProfile,
              candidateIntake: data.candidateIntake,
            }
          : prev,
      );
    } catch (err) {
      captureClientError(err, { scope: "email.attachments.reanalyze", id });
      setError(serverErrorMessage(err, t("emailDetail.error.reanalyzeAttachments")));
    } finally {
      setReanalyzing(false);
    }
  };

  const updateCandidateIntake = async (patch: {
    status?: CandidateIntakeStatus;
    notes?: string | null;
  }) => {
    if (!id || updatingCandidate) return;
    setUpdatingCandidate(true);
    setError(null);
    try {
      const data = await apiFetch<{ candidateIntake: CandidateIntake }>(
        `/api/email/${id}/candidate-intake`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );
      setEmail((prev) => (prev ? { ...prev, candidateIntake: data.candidateIntake } : prev));
    } catch (err) {
      captureClientError(err, { scope: "email.candidate-intake.update", id });
      setError(serverErrorMessage(err, t("emailDetail.error.saveCandidateStatus")));
    } finally {
      setUpdatingCandidate(false);
    }
  };

  const runAttachmentOcr = async () => {
    if (!id || ocring) return;
    setOcring(true);
    setError(null);
    try {
      const data = await apiFetch<{
        results: Array<{ attachmentId: string; filename: string; status: string }>;
        attachments: EmailAttachment[];
        candidateProfile: AttachmentCandidateProfile | null;
        candidateIntake: CandidateIntake | null;
      }>(`/api/email/${id}/attachments/ocr`, {
        method: "POST",
        body: JSON.stringify({ force: false }),
      });
      setEmail((prev) =>
        prev
          ? {
              ...prev,
              attachments: data.attachments,
              attachmentCount: data.attachments.length,
              candidateProfile: data.candidateProfile,
              candidateIntake: data.candidateIntake,
            }
          : prev,
      );
    } catch (err) {
      captureClientError(err, { scope: "email.attachments.ocr", id });
      setError(serverErrorMessage(err, t("emailDetail.error.ocr")));
    } finally {
      setOcring(false);
    }
  };

  const saveAttachmentCorrection = async (
    attachment: EmailAttachment,
    patch: {
      summary: string;
      category: string;
      extractedFields: Record<string, string | number | boolean | null>;
    },
  ) => {
    if (!id || savingAttachmentCorrection) return;
    setSavingAttachmentCorrection(attachment.id);
    setError(null);
    try {
      const data = await apiFetch<{
        attachments: EmailAttachment[];
        candidateProfile: AttachmentCandidateProfile | null;
        candidateIntake: CandidateIntake | null;
      }>(`/api/email/${id}/attachments/${attachment.id}/analysis`, {
        method: "PATCH",
        body: JSON.stringify({
          summary: patch.summary,
          category: patch.category,
          keyPoints: attachment.keyPoints,
          extractedFields: patch.extractedFields,
        }),
      });
      setEmail((prev) =>
        prev
          ? {
              ...prev,
              attachments: data.attachments,
              attachmentCount: data.attachments.length,
              candidateProfile: data.candidateProfile,
              candidateIntake: data.candidateIntake,
            }
          : prev,
      );
    } catch (err) {
      captureClientError(err, { scope: "email.attachment-correction", id });
      setError(serverErrorMessage(err, t("emailDetail.error.saveAttachmentCorrection")));
    } finally {
      setSavingAttachmentCorrection(null);
    }
  };

  /** Their own text is replaced only on a yes. */
  const mayReplaceText = async (approved: string | null = null) => {
    const typed = typedText(draftRef.current);
    if (typed === null || typed === approved) return true;
    return confirm({
      title: t("emailDetail.replyDraft.replace.title"),
      message: t("emailDetail.replyDraft.replace.message"),
      confirmLabel: t("emailDetail.replyDraft.replace.confirm"),
      dismissLabel: t("emailDetail.replyDraft.replace.keep"),
    });
  };

  /** `wish`: one change to the draft ("shorter"), beside what they typed it should say. */
  const generateReplyDraft = async (wish = "") => {
    if (!id || drafting) return;
    if (!(await mayReplaceText())) return;
    const approved = typedText(draftRef.current);
    setDrafting(true);
    setError(null);
    setProGate(null);
    try {
      const data = await apiFetch<ReplyDraft>(`/api/email/${id}/reply-draft`, {
        method: "POST",
        body: JSON.stringify({ intent: [draftIntent.trim(), wish].filter(Boolean).join("\n") }),
      });
      // Gone to another mail: no question about this one over there.
      if (!mountedRef.current) return;
      // They may have written on while Klorn was drafting: ask about that text too.
      if (!(await mayReplaceText(approved))) return;
      setDraft((open) => fillReply(open, data));
      setGmailDraftUrl(null);
    } catch (err) {
      // Every plan drafts; only an API from before that, or a closed account, refuses.
      if (isEntitlementRefusal(err)) {
        setProGate("draft");
        return;
      }
      const tomorrow = draftTomorrowKey(err);
      if (!tomorrow) captureClientError(err, { scope: "email.reply-draft", id });
      const message = tomorrow
        ? t(tomorrow)
        : serverErrorMessage(err, t("emailDetail.error.replyDraft"));
      setError(message);
      setSendError(message);
    } finally {
      setDrafting(false);
    }
  };

  const sendReplyDraft = async () => {
    if (!id || !email || !draft || sendingDraft) return;
    // Something is still the owner's to decide: it never goes out half filled.
    if (states && hasOpenField(draft.body)) {
      setError(t("state.reply.missing"));
      return;
    }
    if (!draft.files?.length && !(await mayGoWithout(draft.filesLost))) return;
    setSendingDraft(true);
    setError(null);
    setProGate(null);
    const offline = isOffline();
    try {
      // Names the mail it answers, so the API records the reply (reply-draft-send.ts).
      const request = replyDraftSendRequest(
        email.id,
        draft,
        extraRecipients(email.replyAll, draft.recipients),
      );
      const files = draft.files ?? [];
      const result = await apiFetch<unknown>(
        files.length > 0 ? COMPOSE_PATH : request.path,
        files.length > 0
          ? { method: "POST", body: replyWithFilesForm(request, files) }
          : { method: "POST", body: JSON.stringify(request.body) },
      );
      // Sent, even if they have left this mail meanwhile: not offered for sending again.
      keepReply(id, null);
      settleUnsent(authUser?.id, draft.unsentId);
      // MAIL_V3 undo send: the API held it (202); Undo puts the draft back.
      if (mailV3 && isHeldSend(result)) {
        const sent = draft;
        holdSend(result, {
          subject: sent.subject || null,
          // Also when they have gone to another mail, or written more, meanwhile.
          restore: (unsentId) => restoreReply(id, { ...sent, unsentId, refused: true }),
        });
      }
      setDraft(null);
      setReplySentCount((count) => count + 1);
      void hapticSuccess();
    } catch (err) {
      void hapticWarning();
      if (isEntitlementRefusal(err)) {
        setProGate("send");
        return;
      }
      // Waiting for a turn, or a full day on Free, is no fault: no Sentry event.
      const refusal = fileRefusalKey(apiErrorField(err, "code"));
      const said = refusal ? t(refusal) : ownSend.refusalText(sendRefusalOf(err));
      if (!said) captureClientError(err, { scope: "email.reply-draft.send", id });
      const message = said ?? sendFailure(err, t("emailDetail.error.sendReply"), offline);
      setError(message);
      setSendError(message);
    } finally {
      setSendingDraft(false);
    }
  };

  const saveGmailDraft = async () => {
    if (!id || !draft || savingGmailDraft) return;
    setSavingGmailDraft(true);
    setError(null);
    setProGate(null);
    try {
      const data = await apiFetch<{
        success: boolean;
        draftId?: string;
        url?: string;
        attachedCount?: number;
      }>(`/api/email/${id}/gmail-draft`, {
        method: "POST",
        body: JSON.stringify({
          to: draft.to,
          subject: draft.subject,
          body: draft.body,
          attachmentIds: selectedDraftAttachmentIds,
          includeBriefAttachment,
        }),
      });
      setGmailDraftUrl(data.url ?? "https://mail.google.com/mail/#drafts");
      setEmail((prev) =>
        prev?.candidateIntake
          ? {
              ...prev,
              candidateIntake: { ...prev.candidateIntake, status: "CONTACTED" },
            }
          : prev,
      );
    } catch (err) {
      if (isEntitlementRefusal(err)) {
        setProGate("send");
        return;
      }
      captureClientError(err, { scope: "email.reply-draft.gmail-draft", id });
      setError(serverErrorMessage(err, t("emailDetail.error.gmailDraft")));
    } finally {
      setSavingGmailDraft(false);
    }
  };

  const toggleRead = async () => {
    if (!id || !email || actionBusy) return;
    const nextRead = !email.isRead;
    setActionBusy("read");
    setError(null);
    try {
      await apiFetch(`/api/email/${id}/read`, {
        method: "PATCH",
        body: JSON.stringify({ isRead: nextRead }),
      });
      setEmail((prev) => (prev ? { ...prev, isRead: nextRead } : prev));
    } catch (err) {
      captureClientError(err, { scope: "email.detail.toggle-read", id, nextRead });
      setError(nextRead ? t("emailDetail.error.markRead") : t("emailDetail.error.markUnread"));
    } finally {
      setActionBusy(null);
    }
  };

  const toggleStar = async () => {
    if (!id || !email || actionBusy) return;
    const nextStarred = !email.isStarred;
    setActionBusy("star");
    setError(null);
    try {
      await apiFetch(`/api/email/${id}/star`, {
        method: "PATCH",
        body: JSON.stringify({ isStarred: nextStarred }),
      });
      setEmail((prev) => (prev ? { ...prev, isStarred: nextStarred } : prev));
    } catch (err) {
      captureClientError(err, { scope: "email.detail.toggle-star", id, nextStarred });
      setError(nextStarred ? t("emailDetail.error.addStar") : t("emailDetail.error.removeStar"));
    } finally {
      setActionBusy(null);
    }
  };

  const goToNextOrList = (
    nextMessage: string,
    doneMessage = t("emailDetail.toast.queueComplete"),
    undoAction?: UndoableEmailAction,
  ) => {
    if (mailV2) {
      // v2 walks the list view the reader was opened from, and its undo
      // notice says what happened: no toast on top of it.
      const params = new URLSearchParams();
      if (undoAction) appendUndoParams(params, undoAction, email);
      const target = reader.context?.olderId ?? reader.context?.newerId ?? null;
      refreshList();
      leave(readerLeaveHref(target, params));
      return;
    }
    if (nextEmail) {
      toast(nextMessage, "success");
      const params = new URLSearchParams({ markRead: "false", queue });
      if (undoAction) appendUndoParams(params, undoAction, email);
      leave(`/email/${nextEmail.id}?${params.toString()}`);
    } else {
      toast(doneMessage, "success");
      const params = new URLSearchParams({ done: queue });
      if (undoAction) appendUndoParams(params, undoAction, email);
      leave(`/email?${params.toString()}`);
    }
  };

  const dismissUndoNotice = () => {
    if (!id) return;
    const params = new URLSearchParams(searchParams?.toString() || "");
    params.delete("undoAction");
    params.delete("undoGmailId");
    params.delete(UNDO_ACCOUNT_PARAM);
    params.delete("undoSubject");
    for (const key of BATCH_HANDOFF_PARAMS) params.delete(key);
    const query = params.toString();
    router.replace(`/email/${id}${query ? `?${query}` : ""}`);
  };

  const undoLastAction = async () => {
    if (!undoNotice || actionBusy) return;
    setActionBusy("undo");
    setError(null);
    if (undoNotice.batch) {
      await undoHandedBatch(undoNotice.batch);
      return;
    }
    try {
      const request = undoRequest(undoNotice);
      const data = await apiFetch<UndoActionResponse>(request.path, {
        method: "POST",
        body: JSON.stringify(request.body),
      });
      toast(t("emailDetail.toast.restored"), "success");
      const params = new URLSearchParams({ markRead: "false", queue });
      router.replace(`/email/${data.emailId}?${params.toString()}`);
    } catch (err) {
      captureClientError(err, { scope: "email.detail.undo", action: undoNotice.action });
      setError(serverErrorMessage(err, t("emailDetail.error.undo")));
      setActionBusy(null);
    }
  };

  const createEmailReminder = async (option: EmailReminderOption) => {
    if (!id || !email || reminderBusy) return;
    setReminderBusy(option.key);
    setError(null);
    try {
      await postReminder(email.id, option.key);
      toast(t("emailDetail.toast.reminderSet", { option: option.label.toLowerCase() }), "success");
    } catch (err) {
      captureClientError(err, { scope: "email.detail.reminder", id, option: option.key });
      setError(serverErrorMessage(err, t("emailDetail.error.reminder")));
    } finally {
      setReminderBusy(null);
    }
  };

  // MAIL_CLEANUP helpers. Off, serviceId is the URL id and actionError is
  // serverErrorMessage, exactly as the routes below used them before.
  const serviceId = () => (cleanup.cleanup && email ? email.id : id) as string;
  const actionError = (err: unknown, fallbackKey: string): string => {
    if (err instanceof ReaderActionRefused) {
      return `${t("mailClean.failed.none")} ${t(failureKey(err.failures))}`;
    }
    const code = cleanup.cleanup ? errorCodeOf(err) : null;
    return code ? t(errorKey(code)) : serverErrorMessage(err, t(fallbackKey));
  };
  /** Like goToNextOrList's v2 branch, handing the batch on for its undo notice. */
  const leaveAfterBatch = (batchId: string, action: MailAction) => {
    const params = new URLSearchParams();
    if (email) {
      writeBatchHandoff(params, {
        batchId,
        action,
        emailId: email.id,
        subject: email.subject || null,
      });
    }
    const target = reader.context?.olderId ?? reader.context?.newerId ?? null;
    // The list stays on screen beside the reader: its row and counts go now.
    refreshList();
    leave(readerLeaveHref(target, params));
  };
  const undoHandedBatch = async (handoff: BatchHandoff) => {
    const outcome = await undoBatches([handoff.batchId]);
    setActionBusy(null);
    if (outcome.error || outcome.failed > 0) {
      if (outcome.error) captureClientError(outcome.error, { scope: "email.detail.batchUndo" });
      setError(
        outcome.error ? t(errorKey(errorCodeOf(outcome.error))) : t("mailClean.undo.partial"),
      );
      return;
    }
    refreshList();
    if (outcome.running) {
      toast(t("mailClean.restoring"), "info");
      dismissUndoNotice();
      return;
    }
    toast(t(outcome.late > 0 ? "mailClean.undo.late" : "emailDetail.toast.restored"), "success");
    // A Gmail / Outlook mail comes back under its old id; an IMAP one later, under a new one.
    if (outcome.late > 0 || outcome.restored === 0) {
      dismissUndoNotice();
      return;
    }
    const params = new URLSearchParams({ markRead: "false", queue });
    router.replace(`/email/${encodeURIComponent(handoff.emailId)}?${params.toString()}`);
  };

  /** Resolves true once the mail is archived. */
  const archiveEmailNow = async (): Promise<boolean> => {
    if (!id || actionBusy) return false;
    setActionBusy("archive");
    setError(null);
    try {
      const { batchId } = await runReaderMailAction(cleanup, "archive", serviceId());
      if (batchId) {
        leaveAfterBatch(batchId, "archive");
        return true;
      }
      goToNextOrList(
        t("emailDetail.toast.archivedMovingNext"),
        t("emailDetail.toast.archivedQueueComplete"),
        "archive",
      );
      return true;
    } catch (err) {
      captureClientError(err, { scope: "email.detail.archive", id });
      setError(actionError(err, "emailDetail.error.archive"));
      setActionBusy(null);
      return false;
    }
  };

  // MAIL_V2: the header's Done is the archive plus the reply-needed DISMISSED
  // signal the "Reply state" menu's Done used to send (#1483 moved Done to the
  // header). The archive goes first; the feedback never blocks or fails it.
  const doneFromV2Reader = async () => {
    const archived = email;
    if (!(await archiveEmailNow()) || !archived) return;
    doneFeedback.sendAfterDone({ id: archived.id, needsReply: archived.needsReply === true });
  };

  // Nothing automatic was possible: hand the list's own page to the user in the
  // system browser (openExternal: a plain window.open is a silent no-op inside
  // the desktop and mobile shells). The toast says what happened, including
  // that the automatic attempt failed, and never claims an unsubscribe.
  const openUnsubscribeLink = async (url: string, automaticFailed: boolean) => {
    try {
      await openExternal(url);
    } catch (err) {
      captureClientError(err, { scope: "email.detail.unsubscribe.open", id });
      setError(t("emailDetail.error.unsubscribeOpen"));
      return;
    }
    toast(
      t(
        automaticFailed
          ? "emailDetail.toast.unsubscribeLinkFallback"
          : "emailDetail.toast.unsubscribeLink",
      ),
      "success",
    );
  };

  const unsubscribeNow = async () => {
    if (!id || actionBusy) return;
    if (unsubscribeActions) {
      setUnsubscribeTarget({ emailId: email?.id ?? id });
      return;
    }
    setActionBusy("unsubscribe");
    setError(null);
    try {
      const res = await apiFetch<EmailUnsubscribeResponse>(`/api/email/${id}/unsubscribe`, {
        method: "POST",
      });
      if (res.done) {
        toast(t("emailDetail.toast.unsubscribed"), "success");
      } else {
        await openUnsubscribeLink(res.url, (res.skipped?.length ?? 0) > 0);
      }
    } catch (err) {
      captureClientError(err, { scope: "email.detail.unsubscribe", id });
      setError(serverErrorMessage(err, t("emailDetail.error.unsubscribe")));
    } finally {
      setActionBusy(null);
    }
  };

  const deleteEmailNow = async () => {
    if (!id || actionBusy) return;
    // Decision 7 (MAIL_CLEANUP): one mail to Trash asks nothing; its undo is the safety.
    if (!cleanup.cleanup) {
      const confirmed = await confirm({
        title: t("emailDetail.confirmDelete.title"),
        message: t("emailDetail.confirmDelete.message", {
          subject: email?.subject || t("common.untitled"),
        }),
        confirmLabel: t("emailDetail.confirmDelete.confirmLabel"),
        danger: true,
      });
      if (!confirmed) return;
    }
    setActionBusy("delete");
    setError(null);
    try {
      const { batchId } = await runReaderMailAction(cleanup, "trash", serviceId());
      if (batchId) {
        leaveAfterBatch(batchId, "trash");
        return;
      }
      goToNextOrList(
        t("emailDetail.toast.deletedMovingNext"),
        t("emailDetail.toast.deletedQueueComplete"),
        "delete",
      );
    } catch (err) {
      captureClientError(err, { scope: "email.detail.delete", id });
      setError(actionError(err, "emailDetail.error.delete"));
      setActionBusy(null);
    }
  };

  /**
   * A clean-up entry from the reader's More (mail-cleanup-model.ts `mailEntries`).
   * A sheet entry opens its confirm sheet (Block sender…; Unsubscribe lives in the
   * header, so the reader's entries never list it, but it would open the same sheet).
   */
  const runMailEntry = async (entry: MailEntry) => {
    if (entry.kind === "sheet") {
      if (entry.id === "unsubscribe") return unsubscribeNow();
      if (email && !actionBusy) setBlockEmailId(email.id);
      return;
    }
    if (entry.id === "trash") return deleteEmailNow();
    if (!id || !email || actionBusy) return;
    setActionBusy(entry.action);
    setError(null);
    try {
      const { batchId } = await runReaderMailAction(cleanup, entry.action, email.id);
      if (entry.action === "not_spam") {
        // The mail stays: it is back in the inbox, and Recently cleaned can undo it.
        setEmail((prev) =>
          prev
            ? {
                ...prev,
                labels: [...(prev.labels ?? []).filter((label) => label !== "SPAM"), "INBOX"],
              }
            : prev,
        );
        toast(t(DONE_KEYS.not_spam.one), "success");
        setActionBusy(null);
        refreshList();
        return;
      }
      if (batchId) leaveAfterBatch(batchId, entry.action);
    } catch (err) {
      captureClientError(err, { scope: "email.detail.cleanup", action: entry.action, id });
      setError(actionError(err, "mailClean.error.generic"));
      setActionBusy(null);
    }
  };

  // KEYBOARD_TRIAGE (productization plan P4). The reader shows no lane chip, so
  // the optimistic part of a lane move here is the notice itself; a failure
  // takes the notice down and reports inline.
  const keyboardTriage = useKeyboardTriage();
  const noLaneToPaint = useCallback(() => {}, []);
  // The list shows the lane chip: refetch it once the move (or its undo) lands.
  const queryClient = useQueryClient();
  const refreshList = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
  }, [queryClient]);
  const laneMove = useLaneMove({
    apply: mailV2 ? reader.applyLane : noLaneToPaint,
    onError: setError,
    onSettled: refreshList,
  });
  const states = fourStatesOn(authUser);
  const { applyState } = reader;
  const showMove = useCallback(
    (ids: ReadonlySet<string>, state: MailState) => {
      const undoLists = patchStates(queryClient, ids, state);
      const undoReader = applyState(state);
      return () => {
        undoReader();
        undoLists();
      };
    },
    [queryClient, applyState],
  );
  const stateMove = useStateMove({ apply: showMove, onError: setError, onSettled: refreshList });
  const moveToState = (state: MailState) => {
    if (!email) return;
    const kept = reader.context?.mailState?.state === state;
    stateMove.move([{ id: email.id, subject: email.subject ?? "" }], state, kept);
  };
  const isDemoMail = Boolean(email?.id.startsWith("demo-"));
  useDetailTriage({
    active: keyboardTriage && !mailV2,
    email: email ? { id: email.id, subject: email.subject || null } : null,
    blockedReason: isDemoMail
      ? t("keys.reason.demo")
      : actionBusy || laneMove.busy
        ? t("keys.reason.busy")
        : null,
    hasNext: nextEmail !== null,
    openNext: () => goToNextOrList(t("emailDetail.toast.movingToNext")),
    back: () => leave("/email"),
    archive: () => void archiveEmailNow(),
    laneMove,
    undoLastAction: undoNotice ? () => void undoLastAction() : null,
  });

  // Forward: only for a mail the server says it can forward (canForward).
  const forward = useForward(email);
  const openInReader = (emailId: string) => leave(readerLeaveHref(emailId));
  // Reply all: only for a mail the server names other people for (replyAll).
  const replyAll = email?.replyAll ?? null;
  const emptyReply = email ? { ...replyFromSuggestion(email, ""), candidateProfile: null } : null;
  // There is always a reply to write in, unless this inbox cannot send at all.
  const canReply = email?.canReply !== false;
  const reply = draft ?? (canReply ? emptyReply : null);
  const changeReply = (patch: Partial<ReplyDraft>) => {
    if (emptyReply) setDraft((open) => ({ ...(open ?? emptyReply), ...patch }));
  };
  const setReplyRecipients = (recipients: ReplyRecipients) => changeReply({ recipients });
  useReaderTriage({
    active: keyboardTriage && mailV2,
    email: email ? { id: email.id, subject: email.subject || null } : null,
    tier: reader.context?.tier ?? null,
    blockedReason: isDemoMail
      ? t("keys.reason.demo")
      : actionBusy || laneMove.busy
        ? t("keys.reason.busy")
        : null,
    olderId: reader.context?.olderId ?? null,
    newerId: reader.context?.newerId ?? null,
    open: openInReader,
    back: () => leave("/email"),
    archive: () => (states ? moveToState("done") : void doneFromV2Reader()),
    states: states
      ? { undo: stateMove.notice ? () => void stateMove.undo() : null, move: moveToState }
      : undefined,
    forward: reader.account?.needsReconnect ? null : forward.open,
    laneMove,
    undoLastAction: undoNotice ? () => void undoLastAction() : null,
    extra: mailV3
      ? {
          later: () =>
            void createEmailReminder({
              key: QUICK_LATER,
              label: t(REMINDER_LABEL_KEYS[QUICK_LATER]),
            }),
          toggleRead: () => void toggleRead(),
          askAbout: askAbout && email ? () => askAbout(askContextForMails([email], t)) : undefined,
        }
      : undefined,
  });

  // ?focus=reply lands on the reply entry: `r` on the list (KEYBOARD_TRIAGE)
  // and Reply on Today's cover screen both open the mail this way.
  const focusReplyOnOpen = searchParams?.get("focus") === "reply";
  const emailLoaded = email !== null;
  useEffect(() => {
    if (!focusReplyOnOpen) return;
    if (emailLoaded) focusReplyEntry();
    // It did not load: there is no box to wait for.
    else if (!loading) textWait.stop();
  }, [focusReplyOnOpen, emailLoaded, loading]);

  const unsubscribeSheet = (
    <UnsubscribeSheet
      target={unsubscribeTarget}
      onClose={() => setUnsubscribeTarget(null)}
      onDone={(result) => {
        setUnsubscribeTarget(null);
        const message = unsubscribeToast(result);
        toast(
          joinToastParts(
            message.parts.map((part) => t(part.key, part.vars)),
            locale,
          ),
          message.tone,
        );
        // The open mail was the sender's: an archive took it (and its neighbours) away.
        if (result.archive && result.archive.status !== "SKIPPED") {
          refreshList();
          leave("/email");
        }
      }}
    />
  );

  if (mailV2) {
    return (
      <>
        <ReaderV2
          emailId={id}
          email={email}
          loading={loading}
          error={error}
          errorTitle={error ? ownSend.headingFor(error) : undefined}
          onDismissError={() => setError(null)}
          onRetry={() => void load()}
          reader={reader}
          facts={{
            priority:
              email && email.priority !== "NORMAL" ? priorityLabel(t, email.priority) : null,
            category: email?.category ? categoryLabel(t, email.category) : null,
          }}
          busy={actionBusy}
          reminderBusy={reminderBusy !== null}
          keyboardTriage={keyboardTriage}
          laneMove={laneMove}
          states={states ? { mover: stateMove, move: moveToState } : null}
          undo={{ notice: undoNotice, onUndo: undoLastAction, onDismiss: dismissUndoNotice }}
          onOpen={openInReader}
          onReply={focusReplyEntry}
          onReplyAll={
            replyAll
              ? () => {
                  setReplyRecipients({ ...(draft?.recipients ?? TO_SENDER), everyone: true });
                  // After the menu has closed: it gives focus back to its button, which
                  // would stop the scroll to the reply box.
                  window.setTimeout(focusReplyEntry, 0);
                }
              : null
          }
          onForward={forward.open}
          onDraft={() => {
            focusReplyEntry();
            void generateReplyDraft();
          }}
          drafting={drafting}
          replySentCount={replySentCount}
          v3={
            mailV3 && email
              ? {
                  onUseReply: (text) => {
                    void mayReplaceText().then((yes) => {
                      if (yes) {
                        setDraft((open) =>
                          fillReply(open, {
                            ...replyFromSuggestion(email, text),
                            candidateProfile: null,
                          }),
                        );
                        setGmailDraftUrl(null);
                      }
                      focusReplyEntry();
                    });
                  },
                  // B4: the reader's right-click menu offers "Ask about this".
                  onAskAbout: askAbout ? () => askAbout(askContextForMails([email], t)) : null,
                  // DUE_HORIZON: the deadline line over the Brief.
                  due: authUser?.dueHorizon === true,
                }
              : null
          }
          onArchive={() => void doneFromV2Reader()}
          onDelete={deleteEmailNow}
          mailEntries={
            cleanup.cleanup && email
              ? mailEntries({ labels: email.labels ?? [] }, cleanup)
              : undefined
          }
          onMailEntry={(entry) => void runMailEntry(entry)}
          onToggleRead={toggleRead}
          onToggleStar={toggleStar}
          onUnsubscribe={unsubscribeNow}
          unsubscribeInHeader={unsubscribeActions}
          onRemind={(key) => void createEmailReminder({ key, label: t(REMINDER_LABEL_KEYS[key]) })}
          slots={
            email
              ? {
                  thread:
                    thread && thread.messages.length > 1 ? (
                      <ThreadContextPanel currentEmailId={email.id} thread={thread} />
                    ) : null,
                  reply: (layout) => (
                    <>
                      {replyGateKey && <ProTrialOffer messageKey={replyGateKey} className="mb-3" />}
                      <ReplyDraftBox
                        layout={layout}
                        presets="collapsed"
                        replyAll={replyAll}
                        onRecipientsChange={setReplyRecipients}
                        onFilesChange={
                          email.canAttachToReply === true
                            ? (files) => changeReply({ files, filesDropped: undefined })
                            : undefined
                        }
                        draft={reply}
                        canSend={canReply}
                        websiteForm={email.websiteForm}
                        intent={draftIntent}
                        drafting={drafting}
                        sending={sendingDraft}
                        savingGmailDraft={savingGmailDraft}
                        gmailDraftUrl={gmailDraftUrl}
                        attachments={email.attachments ?? []}
                        candidateProfile={email.candidateProfile ?? null}
                        selectedAttachmentIds={selectedDraftAttachmentIds}
                        includeBriefAttachment={includeBriefAttachment}
                        onSelectedAttachmentIdsChange={setSelectedDraftAttachmentIds}
                        onIncludeBriefAttachmentChange={setIncludeBriefAttachment}
                        onIntentChange={setDraftIntent}
                        onGenerate={generateReplyDraft}
                        onDraftChange={setDraft}
                        onSaveGmailDraft={saveGmailDraft}
                        onSend={sendReplyDraft}
                        sendError={error === sendError ? sendError : null}
                        sendErrorTitle={sendError ? ownSend.headingFor(sendError) : undefined}
                      />
                    </>
                  ),
                  candidate: email.candidateProfile ? (
                    <CandidateProfileCard
                      profile={email.candidateProfile}
                      intake={email.candidateIntake ?? null}
                      updating={updatingCandidate}
                      onUpdate={updateCandidateIntake}
                    />
                  ) : null,
                  attachments:
                    email.attachments && email.attachments.length > 0 ? (
                      <AttachmentAnalysis
                        emailId={email.id}
                        attachments={email.attachments}
                        onReanalyze={reanalyzeAttachments}
                        onOcr={runAttachmentOcr}
                        onSaveCorrection={saveAttachmentCorrection}
                        reanalyzing={reanalyzing}
                        ocring={ocring}
                        savingCorrectionId={savingAttachmentCorrection}
                      />
                    ) : null,
                  analysis: (
                    <>
                      {proGate === "summary" && <ProFeatureNotice className="mb-3" />}
                      {/* Under a warning nothing offers to sum the mail up. */}
                      {reader.context?.mailState?.caution !== true && (
                        <KlornAnalysis
                          quiet
                          placed={Boolean(reader.context?.mailState)}
                          summaryInBrief={mailV3 && !states}
                          email={email}
                          onReplyStateChange={doneFeedback.onReplyStateChange}
                          onPriorityChange={(priority) =>
                            setEmail((prev) => (prev ? { ...prev, priority } : prev))
                          }
                          onSummarize={summarize}
                          summarizing={summarizing}
                        />
                      )}
                    </>
                  ),
                  context: (
                    <>
                      <ThreadBriefCard emailId={email.id} />
                      <SenderContextCard emailId={email.id} />
                    </>
                  ),
                }
              : EMPTY_READER_SLOTS
          }
        />
        {unsubscribeSheet}
        {email && forward.open && (
          <ForwardSheet
            key={email.id}
            email={email}
            from={reader.account?.email ?? null}
            open={forward.isOpen}
            onClose={forward.close}
          />
        )}
        {cleanup.senderBlock && (
          <BlockSenderSheet
            emailId={blockEmailId}
            onClose={() => setBlockEmailId(null)}
            onBlocked={(created) => {
              refreshList();
              // The open mail was the sender's: moving the mail already here took it.
              if (blockMovedExisting(created)) leave("/email");
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-28 pt-5 md:py-10">
      <Link
        href="/email"
        className="ease-strong mb-5 inline-flex h-9 items-center gap-1.5 rounded-control border border-line bg-surface-panel/70 px-3 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] focus-ring"
      >
        <svg
          aria-hidden="true"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="19" y1="12" x2="5" y2="12" />
          <polyline points="12 19 5 12 12 5" />
        </svg>
        {t("emailDetail.backToList")}
      </Link>

      {undoNotice && (
        <UndoActionBanner
          title={t("emailDetail.toolbar.undo.emailActionDone", {
            action:
              undoNotice.action === "archive"
                ? t("emailDetail.toolbar.undo.actionArchived")
                : t("emailDetail.toolbar.undo.actionMovedToTrash"),
          })}
          subject={undoNotice.subject}
          undoLabel={keyboardTriage ? t("undo.action") : undefined}
          busy={actionBusy === "undo"}
          onDismiss={dismissUndoNotice}
          onUndo={undoLastAction}
        />
      )}

      {laneMove.notice && (
        <UndoActionBanner
          title={t("undo.lane.moved", { lane: laneMove.notice.tier })}
          subject={laneMove.notice.subject}
          undoLabel={t("undo.action")}
          busy={laneMove.busy}
          onDismiss={laneMove.dismiss}
          onUndo={() => void laneMove.undo()}
        />
      )}

      {loading && <LoadingState rows={3} rowHeight="h-20" label={t("emailDetail.loadingLabel")} />}

      {error && <ErrorAlert title={ownSend.headingFor(error)}>{error}</ErrorAlert>}

      {email && (
        <article>
          {/* Flat content-first header: the subject is the h1 on the canvas,
              sender meta stays quiet, and the classification signals collapse
              into small badges instead of boxed stat tiles. */}
          <header className="mb-6">
            <div className="flex items-start gap-3.5">
              <span
                aria-hidden="true"
                className={`avatar-ring mt-1 hidden h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-role-body font-semibold text-white sm:flex ${avatarGradient(senderName(email.from))}`}
              >
                {senderInitials(senderName(email.from))}
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="break-words text-role-title leading-tight tracking-[-0.02em] text-ink">
                  {email.subject || t("common.noSubject")}
                </h1>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-role-body text-ink-mid">
                  <span className="max-w-full truncate font-medium text-ink-soft">
                    {senderName(email.from)}
                  </span>
                  {email.trust && <TrustBadgeChip trust={email.trust} />}
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <time className="shrink-0 tabular-nums">{formatFull(email.date, locale)}</time>
                  <span aria-hidden="true" className="text-slate-300">
                    ·
                  </span>
                  <span>
                    {email.isRead
                      ? t("emailDetail.status.read")
                      : t("emailDetail.status.keptUnread")}
                  </span>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ring-1 ring-inset ${
                      email.priority === "URGENT"
                        ? "bg-rose-500/10 text-rose-600 ring-rose-500/20"
                        : "bg-surface-hover text-ink-mid ring-transparent"
                    }`}
                  >
                    {priorityLabel(t, email.priority)}
                  </span>
                  {email.needsReply && (
                    <span className="shrink-0 rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-accent-deeper ring-1 ring-inset ring-accent/20">
                      {t("mail.filterReplyNeeded")}
                    </span>
                  )}
                  {email.category && (
                    <span className="shrink-0 rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-ink-mid">
                      {categoryLabel(t, email.category)}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="mt-4">
              <EmailActionToolbar
                busyAction={actionBusy}
                email={email}
                nextEmail={nextEmail}
                onArchive={archiveEmailNow}
                onDelete={deleteEmailNow}
                onOpenNext={() => goToNextOrList(t("emailDetail.toast.movingToNext"))}
                onToggleRead={toggleRead}
                onToggleStar={toggleStar}
                onUnsubscribe={unsubscribeNow}
              />
              <EmailReminderQuickActions
                busyKey={reminderBusy}
                disabled={email.id.startsWith("demo-")}
                onCreate={createEmailReminder}
              />
              <SmartActionsRow
                emailId={email.id}
                onDraft={() => {
                  focusReplyEntry();
                  void generateReplyDraft();
                }}
                drafting={drafting}
                disabled={isDemoMail}
                className="mt-3"
              />
            </div>
          </header>

          {thread && thread.messages.length > 1 && (
            <ThreadContextPanel currentEmailId={email.id} thread={thread} />
          )}

          {replyGateKey && <ProTrialOffer messageKey={replyGateKey} className="mt-5" />}
          <ReplyDraftBox
            draft={reply}
            canSend={canReply}
            websiteForm={email.websiteForm}
            intent={draftIntent}
            drafting={drafting}
            sending={sendingDraft}
            savingGmailDraft={savingGmailDraft}
            gmailDraftUrl={gmailDraftUrl}
            attachments={email.attachments ?? []}
            candidateProfile={email.candidateProfile ?? null}
            selectedAttachmentIds={selectedDraftAttachmentIds}
            includeBriefAttachment={includeBriefAttachment}
            onSelectedAttachmentIdsChange={setSelectedDraftAttachmentIds}
            onIncludeBriefAttachmentChange={setIncludeBriefAttachment}
            onIntentChange={setDraftIntent}
            onGenerate={generateReplyDraft}
            onDraftChange={setDraft}
            onSaveGmailDraft={saveGmailDraft}
            onSend={sendReplyDraft}
            sendError={error === sendError ? sendError : null}
            sendErrorTitle={sendError ? ownSend.headingFor(sendError) : undefined}
          />

          {email.candidateProfile && (
            <CandidateProfileCard
              profile={email.candidateProfile}
              intake={email.candidateIntake ?? null}
              updating={updatingCandidate}
              onUpdate={updateCandidateIntake}
            />
          )}

          {email.attachments && email.attachments.length > 0 && (
            <AttachmentAnalysis
              emailId={email.id}
              attachments={email.attachments}
              onReanalyze={reanalyzeAttachments}
              onOcr={runAttachmentOcr}
              onSaveCorrection={saveAttachmentCorrection}
              reanalyzing={reanalyzing}
              ocring={ocring}
              savingCorrectionId={savingAttachmentCorrection}
            />
          )}

          {/* Reading first: the message body leads the grid in an elevated
              panel with a comfortable reading measure; Klorn's judgment sits
              beside it as supporting context. */}
          <div className="grid gap-5 lg:grid-cols-[1.05fr_0.95fr] lg:items-start">
            {email.renderHtml || email.body ? (
              <section className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel p-5 md:p-6">
                <h2 className="mb-4 text-role-caption font-semibold uppercase tracking-wider text-ink-dim">
                  {t("emailDetail.messageTitle")}
                </h2>
                {email.renderHtml ? (
                  <MailHtmlBody
                    key={email.id}
                    emailId={email.id}
                    html={email.renderHtml}
                    plain={email.body ? <LegacyPlainBody body={email.body} /> : null}
                  />
                ) : (
                  <LegacyPlainBody body={email.body ?? ""} />
                )}
              </section>
            ) : email.snippet ? (
              <section className="panel-elevated overflow-hidden rounded-card border border-line/70 bg-surface-panel p-5 md:p-6">
                <h2 className="mb-4 text-role-caption font-semibold uppercase tracking-wider text-ink-dim">
                  {t("emailDetail.previewTitle")}
                </h2>
                <p className="text-role-body leading-7 text-ink-muted">
                  {linkifyText(email.snippet)}
                </p>
              </section>
            ) : null}

            {proGate === "summary" && <ProFeatureNotice />}
            <KlornAnalysis
              email={email}
              onPriorityChange={(priority) =>
                setEmail((prev) => (prev ? { ...prev, priority } : prev))
              }
              onSummarize={summarize}
              summarizing={summarizing}
            />
            <ThreadBriefCard emailId={email.id} />
            <SenderContextCard emailId={email.id} />
          </div>
        </article>
      )}
      {unsubscribeSheet}
    </div>
  );
}

function CandidateProfileCard({
  profile,
  intake,
  updating,
  onUpdate,
}: {
  profile: AttachmentCandidateProfile;
  intake: CandidateIntake | null;
  updating: boolean;
  onUpdate: (patch: { status?: CandidateIntakeStatus; notes?: string | null }) => void;
}) {
  const { t } = useT();
  const status = intake?.status ?? candidatePipelineToIntakeStatus(profile.pipelineStatus);
  const candidateStatusOptions = buildCandidateStatusOptions(t);
  return (
    <section className="panel-elevated relative mt-5 overflow-hidden rounded-card border border-line/70 bg-surface-panel p-4 md:p-5">
      <span
        aria-hidden="true"
        className="absolute left-0 top-0 h-full w-[3px] bg-gradient-to-b from-accent-muted to-accent"
      />
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-role-caption font-semibold uppercase tracking-wider text-accent-deep">
          {t("emailDetail.candidateCard.title")}
        </h2>
        <span className="text-role-caption tabular-nums text-ink-dim">
          {t("candidates.confidence", { percent: String(Math.round(profile.confidence * 100)) })}
        </span>
      </div>
      <div className="mb-3 rounded-control border border-line-soft bg-surface-raised/70 px-3 py-2">
        <p className="text-role-caption font-medium uppercase tracking-wider text-ink-dim">
          {t("emailDetail.candidateCard.pipeline")}
        </p>
        <p className="mt-1 text-role-caption font-semibold text-accent-deeper">
          {candidatePipelineLabel(t, profile.pipelineStatus)}
        </p>
        <p className="mt-1 text-role-caption leading-5 text-ink-mid">{profile.nextAction}</p>
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {candidateStatusOptions.map((option) => (
          <button
            key={option.status}
            type="button"
            onClick={() => onUpdate({ status: option.status })}
            disabled={updating || status === option.status}
            className={`ease-strong rounded-chip border px-2 py-1 text-role-caption font-medium transition duration-150 active:scale-[0.97] disabled:cursor-default focus-ring ${
              status === option.status
                ? "border-accent-muted bg-accent/10 text-accent-deeper"
                : "border-line bg-surface-panel/70 text-ink-mid hover:bg-surface-panel hover:text-ink"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="text-role-body font-medium leading-relaxed text-ink">{profile.summary}</p>
      <div className="mt-3 grid grid-cols-2 gap-2 text-role-caption md:grid-cols-3">
        <ProfileFact label={t("emailDetail.candidateCard.fact.name")} value={profile.name} />
        <ProfileFact label={t("emailDetail.candidateCard.fact.role")} value={profile.role} />
        <ProfileFact label={t("emailDetail.candidateCard.fact.contact")} value={profile.contact} />
        <ProfileFact label={t("emailDetail.candidateCard.fact.age")} value={profile.age} />
        <ProfileFact label={t("emailDetail.candidateCard.fact.height")} value={profile.height} />
        <ProfileFact
          label={t("emailDetail.candidateCard.fact.files")}
          value={`${profile.evidenceFiles.length}`}
        />
      </div>
      {profile.skills.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {profile.skills.map((skill) => (
            <span
              key={skill}
              className="rounded-full border border-line bg-surface-panel/70 px-2 py-1 text-role-caption text-ink-muted"
            >
              {skill}
            </span>
          ))}
        </div>
      )}
      {profile.links.length > 0 && (
        <div className="mt-3 space-y-1">
          {profile.links.map((link) => (
            <p key={link} className="break-all text-role-caption text-accent-deep">
              {link}
            </p>
          ))}
        </div>
      )}
      {profile.missingFields.length > 0 && (
        <p className="mt-3 text-role-caption text-accent-deeper">
          {t("emailDetail.candidateCard.needsFollowUp", {
            fields: profile.missingFields
              .map((field) => candidateMissingLabel(t, field))
              .join(", "),
          })}
        </p>
      )}
      {profile.manualReviewFiles.length > 0 && (
        <div className="mt-3 rounded-control border border-rose-200 bg-rose-50 px-3 py-2">
          <p className="text-role-caption font-semibold text-rose-700">
            {t("emailDetail.candidateCard.sourceReviewNeeded")}
          </p>
          <ul className="mt-1 space-y-1">
            {profile.manualReviewFiles.map((file) => (
              <li
                key={`${file.filename}-${file.reason}`}
                className="text-role-caption text-rose-600/90"
              >
                {file.filename}: {file.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="mt-3 block">
        <span className="mb-1 block text-role-caption font-medium uppercase tracking-wider text-ink-mid">
          {t("emailDetail.candidateCard.reviewNoteLabel")}
        </span>
        <textarea
          defaultValue={intake?.notes ?? ""}
          rows={2}
          onBlur={(e) => onUpdate({ notes: e.target.value || null })}
          className="w-full rounded-control border border-line bg-surface-panel/80 px-3 py-2 text-role-caption leading-5 text-ink-soft outline-none transition duration-150 ease-out focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15"
          placeholder={t("emailDetail.candidateCard.reviewNoteLabel")}
        />
      </label>
    </section>
  );
}

/** `t` is passed in rather than called via useT() here — this is a plain
 * builder, not a component, so it cannot use hooks itself. */
function buildCandidateStatusOptions(
  t: (key: string) => string,
): Array<{ status: CandidateIntakeStatus; label: string }> {
  return [
    { status: "NEEDS_ANALYSIS", label: t("candidates.status.needsAnalysis") },
    { status: "NEEDS_INFO", label: t("candidates.status.needsInfo") },
    { status: "READY_TO_REVIEW", label: t("candidates.status.readyToReview") },
    { status: "REVIEWING", label: t("candidates.status.reviewing") },
    { status: "CONTACTED", label: t("candidates.status.contacted") },
    { status: "SHORTLISTED", label: t("candidates.status.shortlisted") },
    { status: "REJECTED", label: t("candidates.status.rejected") },
    { status: "ARCHIVED", label: t("candidates.status.archived") },
  ];
}

function candidatePipelineToIntakeStatus(
  status: AttachmentCandidateProfile["pipelineStatus"],
): CandidateIntakeStatus {
  if (status === "needs_analysis") return "NEEDS_ANALYSIS";
  if (status === "needs_info") return "NEEDS_INFO";
  return "READY_TO_REVIEW";
}

function ThreadContextPanel({
  thread,
  currentEmailId,
}: {
  thread: ThreadDetail;
  currentEmailId: string;
}) {
  const { t, locale } = useT();
  return (
    <section className="panel-elevated mb-5 overflow-hidden rounded-card border border-line/70 bg-surface-panel">
      <div className="border-b border-line-soft px-4 py-3">
        <h2 className="text-role-head text-ink">{t("emailDetail.thread.title")}</h2>
        <p className="mt-0.5 text-role-caption text-ink-dim">
          {t("emailDetail.thread.subtitle", { count: String(thread.messageCount) })}
        </p>
      </div>
      <ol className="divide-y divide-line-soft">
        {thread.messages.map((message) => {
          const current = message.id === currentEmailId;
          return (
            <li
              key={message.id}
              className={`row-wash relative px-4 py-2.5 ${current ? "bg-accent/5" : ""}`}
            >
              {current && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-0 h-full w-[3px] bg-accent-light"
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 truncate text-role-caption font-medium text-ink">
                  {senderName(message.from)}
                </p>
                <time className="shrink-0 text-role-caption tabular-nums text-ink-dim">
                  {formatFull(message.date, locale)}
                </time>
              </div>
              <p className="mt-1 truncate text-role-caption text-ink-mid">
                {message.summary ||
                  message.snippet ||
                  message.subject ||
                  t("emailDetail.thread.noSummary")}
              </p>
              {message.actionItems.length > 0 && (
                <p className="mt-1 text-role-caption font-medium text-accent-deep">
                  {t("emailDetail.thread.taskCount", { count: String(message.actionItems.length) })}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

type EmailWorkMode =
  | "founder"
  | "sales"
  | "recruiting"
  | "legal"
  | "finance"
  | "pm"
  | "support"
  | "ops"
  | "real_estate"
  | "freelance";

/** `t` is passed in rather than called via useT() here — these are plain
 * builders, not components, so they cannot use hooks themselves. */
function buildWorkModeOptions(t: (key: string) => string): Array<{
  value: EmailWorkMode;
  label: string;
}> {
  return [
    { value: "founder", label: t("emailDetail.workMode.founder") },
    { value: "sales", label: t("emailDetail.workMode.sales") },
    { value: "recruiting", label: t("emailDetail.workMode.recruiting") },
    { value: "legal", label: t("emailDetail.workMode.legal") },
    { value: "finance", label: t("emailDetail.workMode.finance") },
    { value: "pm", label: t("emailDetail.workMode.pm") },
    { value: "support", label: t("emailDetail.workMode.support") },
    { value: "ops", label: t("emailDetail.workMode.ops") },
    { value: "real_estate", label: t("emailDetail.workMode.realEstate") },
    { value: "freelance", label: t("emailDetail.workMode.freelance") },
  ];
}

function buildModeIntents(
  t: (key: string) => string,
): Record<EmailWorkMode, Array<{ label: string; intent: string }>> {
  return {
    founder: [
      {
        label: t("emailDetail.quickIntent.founder.investorFollowUp.label"),
        intent: t("emailDetail.quickIntent.founder.investorFollowUp.intent"),
      },
      {
        label: t("emailDetail.quickIntent.founder.vipQuickReply.label"),
        intent: t("emailDetail.quickIntent.founder.vipQuickReply.intent"),
      },
    ],
    sales: [
      {
        label: t("emailDetail.quickIntent.sales.bookMeeting.label"),
        intent: t("emailDetail.quickIntent.sales.bookMeeting.intent"),
      },
      {
        label: t("emailDetail.quickIntent.sales.renewalPricing.label"),
        intent: t("emailDetail.quickIntent.sales.renewalPricing.intent"),
      },
    ],
    recruiting: [],
    legal: [
      {
        label: t("emailDetail.quickIntent.legal.reviewIntake.label"),
        intent: t("emailDetail.quickIntent.legal.reviewIntake.intent"),
      },
      {
        label: t("emailDetail.quickIntent.legal.requestContractInfo.label"),
        intent: t("emailDetail.quickIntent.legal.requestContractInfo.intent"),
      },
    ],
    finance: [
      {
        label: t("emailDetail.quickIntent.finance.confirmInvoice.label"),
        intent: t("emailDetail.quickIntent.finance.confirmInvoice.intent"),
      },
      {
        label: t("emailDetail.quickIntent.finance.paymentIssue.label"),
        intent: t("emailDetail.quickIntent.finance.paymentIssue.intent"),
      },
    ],
    pm: [
      {
        label: t("emailDetail.quickIntent.pm.issueIntake.label"),
        intent: t("emailDetail.quickIntent.pm.issueIntake.intent"),
      },
      {
        label: t("emailDetail.quickIntent.pm.decisionRequest.label"),
        intent: t("emailDetail.quickIntent.pm.decisionRequest.intent"),
      },
    ],
    support: [
      {
        label: t("emailDetail.quickIntent.support.supportIntake.label"),
        intent: t("emailDetail.quickIntent.support.supportIntake.intent"),
      },
      {
        label: t("emailDetail.quickIntent.support.escalate.label"),
        intent: t("emailDetail.quickIntent.support.escalate.intent"),
      },
    ],
    ops: [
      {
        label: t("emailDetail.quickIntent.ops.confirmLogistics.label"),
        intent: t("emailDetail.quickIntent.ops.confirmLogistics.intent"),
      },
      {
        label: t("emailDetail.quickIntent.ops.vendorFollowUp.label"),
        intent: t("emailDetail.quickIntent.ops.vendorFollowUp.intent"),
      },
    ],
    real_estate: [
      {
        label: t("emailDetail.quickIntent.realEstate.tourSchedule.label"),
        intent: t("emailDetail.quickIntent.realEstate.tourSchedule.intent"),
      },
      {
        label: t("emailDetail.quickIntent.realEstate.contractStage.label"),
        intent: t("emailDetail.quickIntent.realEstate.contractStage.intent"),
      },
    ],
    freelance: [
      {
        label: t("emailDetail.quickIntent.freelance.confirmScope.label"),
        intent: t("emailDetail.quickIntent.freelance.confirmScope.intent"),
      },
      {
        label: t("emailDetail.quickIntent.freelance.collectFeedback.label"),
        intent: t("emailDetail.quickIntent.freelance.collectFeedback.intent"),
      },
    ],
  };
}

function buildQuickReplyIntents(
  t: (key: string, vars?: Record<string, string>) => string,
  profile: AttachmentCandidateProfile | null,
  mode: EmailWorkMode,
): Array<{ label: string; intent: string }> {
  const intents: Array<{ label: string; intent: string }> = [...buildModeIntents(t)[mode]];
  if (!profile) return intents.slice(0, 4);
  const missing = profile.missingFields.map((field) => candidateMissingLabel(t, field));
  const manualFiles = profile.manualReviewFiles.map((file) => file.filename);

  if (missing.length > 0 || manualFiles.length > 0) {
    intents.push({
      label: t("emailDetail.quickIntent.requestMissingMaterials.label"),
      intent: [
        t("emailDetail.quickIntent.requestMissingMaterials.intentIntro"),
        manualFiles.length > 0
          ? t("emailDetail.quickIntent.requestMissingMaterials.intentFiles", {
              files: manualFiles.join(", "),
            })
          : "",
        missing.length > 0
          ? t("emailDetail.quickIntent.requestMissingMaterials.intentMissing", {
              fields: missing.join(", "),
            })
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  if (profile.pipelineStatus === "ready_to_review") {
    intents.push({
      label: t("emailDetail.quickIntent.confirmIntake.label"),
      intent: t("emailDetail.quickIntent.confirmIntake.intent"),
    });
  }

  intents.push({
    label: t("emailDetail.quickIntent.askAuditionTimes.label"),
    intent: t("emailDetail.quickIntent.askAuditionTimes.intent"),
  });

  return intents.slice(0, 4);
}

/** One-tap changes to a draft; each has a `.label` and an `.intent` text. */
const DRAFT_CHANGES = ["shorter", "longer", "politer"] as const;

function ReplyDraftBox({
  draft,
  intent,
  drafting,
  sending,
  savingGmailDraft,
  gmailDraftUrl,
  attachments,
  candidateProfile,
  selectedAttachmentIds,
  includeBriefAttachment,
  onSelectedAttachmentIdsChange,
  onIncludeBriefAttachmentChange,
  onIntentChange,
  onGenerate,
  onDraftChange,
  onSaveGmailDraft,
  onSend,
  sendError,
  sendErrorTitle,
  canSend,
  websiteForm,
  presets = "inline",
  layout = "inline",
  replyAll = null,
  onRecipientsChange,
  onFilesChange,
}: {
  /** Absent = no files on a reply here. */
  onFilesChange?: (files: File[]) => void;
  /** The other people on the mail; null = the sender is the only choice. */
  replyAll?: ReplyAllWire | null;
  onRecipientsChange?: (recipients: ReplyRecipients) => void;
  /**
   * "sheet": inside the phone reply sheet / folded dock (v2 reader, PR4). No
   * card chrome (the sheet titles it), the draft's text box grows to show all
   * of its text, and the Save / Send row is pinned to the sheet's bottom edge
   * with 44px buttons. "inline" is unchanged.
   */
  layout?: ReplyLayout;
  /**
   * Where the work-mode chips and quick intents sit. "inline" is the legacy
   * reader; the v2 reader folds them behind one disclosure (closed by default,
   * its state remembered) so the intent field and the draft button lead.
   */
  presets?: "inline" | "collapsed";
  /** The reply being written; null only where this inbox cannot send. */
  draft: ReplyDraft | null;
  canSend: boolean;
  /** The mail came through a website form: say where the reply goes. */
  websiteForm?: WebsiteFormSource;
  intent: string;
  drafting: boolean;
  sending: boolean;
  savingGmailDraft: boolean;
  gmailDraftUrl: string | null;
  attachments: EmailAttachment[];
  candidateProfile: AttachmentCandidateProfile | null;
  selectedAttachmentIds: string[];
  includeBriefAttachment: boolean;
  onSelectedAttachmentIdsChange: (ids: string[]) => void;
  onIncludeBriefAttachmentChange: (value: boolean) => void;
  onIntentChange: (value: string) => void;
  /** Write the draft again, with one change when a wish is given. */
  onGenerate: (wish?: string) => void;
  onDraftChange: (draft: ReplyDraft) => void;
  onSaveGmailDraft: () => void;
  onSend: () => void;
  /** Why the last Send failed, while it is still on the page; the sheet shows it at its top. */
  sendError: string | null;
  sendErrorTitle?: string;
}) {
  const { t } = useT();
  // MAIL_V2 (P10): fields type at 16px on touch so iOS does not zoom into them.
  const replyUser = useAuth().user;
  const touchField = replyUser?.mailV2 === true ? " pointer-coarse:text-field" : "";
  const [mode, setMode] = useState<EmailWorkMode>("founder");
  const toggleAttachment = (attachmentId: string) => {
    onSelectedAttachmentIdsChange(
      selectedAttachmentIds.includes(attachmentId)
        ? selectedAttachmentIds.filter((id) => id !== attachmentId)
        : [...selectedAttachmentIds, attachmentId],
    );
  };
  const recipients = draft?.recipients ?? TO_SENDER;
  const recipientsBlocked =
    draft !== null && recipientsProblem(draft.to, extraRecipients(replyAll, recipients)) !== null;
  const files = draft?.files ?? [];
  const filesProblem = mailFilesProblem(files);
  const filesBlocked = filesProblem.tooMany || filesProblem.overSize;
  // There is something to save in Gmail once there is text. A Gmail draft holds the
  // text and the sender alone: with more than that it would lose some.
  const gmailDraftOffered =
    // Not on Free: they send the mail itself.
    !isFreeUser(replyUser) &&
    Boolean(draft?.body.trim()) &&
    !recipients.everyone &&
    files.length === 0;
  const selectedCount = selectedAttachmentIds.length;
  const draftAttachmentCount = selectedCount + (includeBriefAttachment ? 1 : 0);
  const workModeOptions = buildWorkModeOptions(t);
  const quickIntents = buildQuickReplyIntents(t, candidateProfile, mode);
  const inSheet = layout === "sheet";
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(bodyRef, draft?.body ?? "", inSheet);
  const actionHeight = inSheet ? "h-11" : "h-9";
  const [presetsOpen, setPresetsOpen] = useStoredFlag(REPLY_PRESETS_OPEN_KEY);
  // The same two rows in both layouts: inline for the legacy reader, inside
  // the disclosure for v2.
  const presetRows = (
    <>
      <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
        {workModeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => setMode(option.value)}
            className={`ease-strong inline-flex h-8 pointer-coarse:h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-role-caption font-medium transition duration-150 active:scale-[0.97] focus-ring ${
              mode === option.value
                ? "bg-accent/10 text-accent-deeper ring-1 ring-inset ring-accent/30"
                : "text-ink-mid hover:bg-surface-raised hover:text-ink"
            }`}
          >
            {mode === option.value && (
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
            )}
            {option.label}
          </button>
        ))}
      </div>
      {quickIntents.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {quickIntents.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onIntentChange(item.intent)}
              className="ease-strong rounded-full border border-line bg-surface-panel/70 px-3 py-1.5 pointer-coarse:min-h-11 text-role-caption text-ink-mid transition duration-150 hover:bg-state-info-bg hover:text-accent-deeper active:scale-[0.97] focus-ring"
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );

  const saveGmailDraftButton = (
    <button
      type="button"
      onClick={onSaveGmailDraft}
      disabled={savingGmailDraft || !draft?.to || !draft.subject || !draft.body}
      className={`ease-strong inline-flex ${actionHeight} items-center rounded-control border border-line bg-surface-panel/70 px-3 text-role-caption font-medium text-ink-mid transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50 focus-ring`}
    >
      {savingGmailDraft
        ? t("emailDetail.replyDraft.saving")
        : draftAttachmentCount > 0
          ? t("emailDetail.replyDraft.saveGmailDraftWithAttachments", {
              count: String(draftAttachmentCount),
            })
          : t("emailDetail.replyDraft.saveGmailDraft")}
    </button>
  );

  // Changes to Klorn's draft, once there is one ("Draft reply" over the mail asks for it).
  const draftChanges = draft?.filledBody ? (
    <div className="border-t border-hairline pt-3">
      <fieldset disabled={drafting} className="m-0 mb-3 flex flex-wrap gap-2 border-0 p-0">
        <legend className="mb-1 text-role-caption font-medium text-ink-2">
          {t("emailDetail.replyDraft.change")}
        </legend>
        {DRAFT_CHANGES.map((change) => (
          <Button
            key={change}
            variant="chip"
            className="pointer-coarse:min-h-11"
            onClick={() => onGenerate(t(`emailDetail.replyDraft.${change}.intent`))}
          >
            {t(`emailDetail.replyDraft.${change}.label`)}
          </Button>
        ))}
      </fieldset>
      <label
        htmlFor={REPLY_INTENT_INPUT_ID}
        className="mb-1 block text-role-caption font-medium text-ink-2"
      >
        {t("emailDetail.replyDraft.intentLabel")}
      </label>
      <input
        id={REPLY_INTENT_INPUT_ID}
        value={intent}
        onChange={(e) => onIntentChange(e.target.value)}
        placeholder={t("emailDetail.replyDraft.intentPlaceholder")}
        className={`mb-3 w-full rounded-control border border-line bg-surface-panel/80 px-3 py-2 pointer-coarse:min-h-11 text-role-caption text-ink-soft placeholder-ink-dim outline-none transition duration-150 ease-out focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15${touchField}`}
      />
      {presets === "collapsed" ? (
        <details
          open={presetsOpen}
          onToggle={(event) => setPresetsOpen(event.currentTarget.open)}
          className="group mb-3"
        >
          <summary className="focus-ring inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-control text-role-label text-ink-mid hover:text-ink [&::-webkit-details-marker]:hidden">
            {t("mailV2.reader.tone")}
            <FoldChevron />
          </summary>
          <div className="pt-2">{presetRows}</div>
        </details>
      ) : (
        presetRows
      )}
      <Button
        variant="secondary"
        className="pointer-coarse:min-h-11"
        onClick={() => onGenerate()}
        disabled={drafting}
      >
        {t("emailDetail.replyDraft.regenerate")}
      </Button>
    </div>
  ) : null;

  return (
    <section
      className={
        inSheet
          ? ""
          : "panel-elevated mt-5 overflow-hidden rounded-card border border-line/70 bg-surface-panel p-4 md:p-5"
      }
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2
            className={
              inSheet
                ? "sr-only"
                : "text-role-caption font-semibold uppercase tracking-wider text-ink-mid"
            }
          >
            {t("emailDetail.replyDraft.title")}
          </h2>
          <p className={`text-role-caption text-ink-dim${inSheet ? "" : " mt-1"}`}>
            {t(
              !canSend
                ? "emailDetail.replyDraft.cannotSend"
                : !maySendOwnMail(replyUser)
                  ? "ownSend.pro"
                  : "emailDetail.replyDraft.subtitle",
            )}
          </p>
        </div>
        {drafting && (
          <p role="status" className="m-0 shrink-0 text-role-caption text-ink-2">
            {t("emailDetail.replyDraft.drafting")}
          </p>
        )}
      </div>
      {/* At the top: below the text it is off screen when they come back to this reply. */}
      {onFilesChange && draft?.filesDropped && (
        <p
          role="status"
          className="m-0 mb-3 rounded-control border border-hairline-control px-3 py-2 text-role-body text-ink"
        >
          {t("emailDetail.replyDraft.filesDropped")}
        </p>
      )}
      {draft?.refused && draft.unsentId && (
        <p
          role="alert"
          className="m-0 mb-3 rounded-control border border-hairline-control px-3 py-2 text-role-body font-medium text-ink"
        >
          {t("unsent.here")}
        </p>
      )}
      {draft?.filesLost?.length && !draft.files?.length ? (
        <p
          role="status"
          className="m-0 mb-3 rounded-control border border-hairline-control px-3 py-2 text-role-body text-ink"
        >
          {t("unsent.files", { names: draft.filesLost.join(", ") })}
        </p>
      ) : null}
      {replyAll && onRecipientsChange && (
        <ReplyAllFields
          offer={replyAll}
          to={draft?.to ?? ""}
          recipients={recipients}
          onChange={onRecipientsChange}
          disabled={sending}
        />
      )}
      {websiteForm?.choices && draft && (
        <AddressChoice
          choices={websiteForm.choices}
          value={draft.to}
          onPick={(to) => onDraftChange({ ...draft, to })}
          disabled={sending}
        />
      )}
      {websiteForm && !websiteForm.choices && canSend && (
        <p
          data-testid="reply-website-form"
          className="mb-3 text-role-caption text-ink [overflow-wrap:anywhere]"
        >
          {websiteForm.replyTo
            ? t("emailDetail.replyDraft.form.replyTo", { address: websiteForm.replyTo })
            : t("emailDetail.replyDraft.form.noAddress")}
        </p>
      )}
      {draft && (
        <div className="space-y-2">
          <div className="grid gap-2 text-role-caption sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-role-caption uppercase tracking-wider text-ink-mid">
                {t("emailDetail.replyDraft.toLabel")}
              </span>
              <input
                value={draft.to}
                onChange={(e) => onDraftChange({ ...draft, to: e.target.value })}
                className="w-full rounded-control border border-line bg-surface-panel/80 px-2 py-1.5 text-ink-soft outline-none transition duration-150 ease-out focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-role-caption uppercase tracking-wider text-ink-mid">
                {t("emailDetail.replyDraft.subjectLabel")}
              </span>
              <input
                value={draft.subject}
                onChange={(e) => onDraftChange({ ...draft, subject: e.target.value })}
                className={`w-full rounded-control border border-line bg-surface-panel/80 px-2 py-1.5 text-ink-soft outline-none transition duration-150 ease-out focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15${touchField}`}
              />
            </label>
          </div>
          <textarea
            id={REPLY_BODY_ID}
            ref={bodyRef}
            aria-busy={drafting}
            placeholder={t("emailDetail.replyDraft.bodyPlaceholder")}
            aria-label={t("emailDetail.replyDraft.bodyLabel")}
            value={draft.body}
            onChange={(e) => onDraftChange({ ...draft, body: e.target.value })}
            rows={7}
            className={`w-full rounded-control${inSheet ? " resize-none overflow-hidden" : ""} border border-line bg-surface-panel/80 px-3 py-2 text-role-body leading-6 text-ink placeholder-ink-3 outline-none transition duration-150 ease-out focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15${touchField}`}
          />
          {onFilesChange && (
            <div className="flex flex-col items-start gap-2 *:max-w-full [&>ul]:w-full">
              <AttachFilesButton files={files} onChange={onFilesChange} disabled={sending} />
              <MailFileList files={files} onChange={onFilesChange} disabled={sending} />
            </div>
          )}
          {draftChanges}
          {/* These ticks are for the Gmail draft alone: folded away with its button, so
              nothing ticked stands next to Send as if it would go along. */}
          {attachments.length > 0 && gmailDraftOffered && (
            <details className="group">
              <summary className="focus-ring inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-control text-role-label text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
                {t("emailDetail.replyDraft.gmailDraftFold")}
                <FoldChevron />
              </summary>
              <div className="space-y-2 rounded-control border border-hairline bg-surface-raised/70 px-3 py-2">
                <p className="text-role-caption text-ink-2">
                  {t("emailDetail.replyDraft.gmailDraftOnly")}
                </p>
                <label className="flex cursor-pointer items-start gap-2 rounded-control border border-state-info-line bg-state-info-bg px-2 py-1.5">
                  <input
                    type="checkbox"
                    checked={includeBriefAttachment}
                    onChange={(e) => onIncludeBriefAttachmentChange(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-line-strong bg-surface-panel text-accent-deep focus:ring-accent focus:ring-offset-white"
                  />
                  <span>
                    <span className="block text-role-caption font-medium text-accent-deeper">
                      {t("emailDetail.replyDraft.attachBriefLabel")}
                    </span>
                    <span className="mt-0.5 block text-role-caption leading-4 text-ink-dim">
                      {t("emailDetail.replyDraft.attachBriefDescription")}
                    </span>
                  </span>
                </label>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <span className="text-role-caption font-medium uppercase tracking-wider text-ink-mid">
                    {t("emailDetail.replyDraft.saveOriginalAttachments")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onSelectedAttachmentIdsChange(
                        selectedCount === attachments.length
                          ? []
                          : attachments.map((attachment) => attachment.id),
                      )
                    }
                    className="text-role-caption font-medium text-ink-dim transition duration-150 hover:text-accent-deeper focus-ring"
                  >
                    {selectedCount === attachments.length
                      ? t("emailDetail.replyDraft.clearAll")
                      : t("emailDetail.replyDraft.selectAll")}
                  </button>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {attachments.map((attachment) => (
                    <label
                      key={attachment.id}
                      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-control border border-line bg-surface-panel px-2 py-1.5 transition duration-150 ease-out hover:border-state-info-line"
                    >
                      <input
                        type="checkbox"
                        checked={selectedAttachmentIds.includes(attachment.id)}
                        onChange={() => toggleAttachment(attachment.id)}
                        className="h-3.5 w-3.5 rounded border-line-strong bg-surface-panel text-accent-deep focus:ring-accent focus:ring-offset-white"
                      />
                      <span className="min-w-0 flex-1 truncate text-role-caption text-ink-muted">
                        {attachment.filename}
                      </span>
                      <span className="shrink-0 text-role-caption text-ink-dim">
                        {formatBytes(attachment.size)}
                      </span>
                    </label>
                  ))}
                </div>
                <div className="flex justify-end">{saveGmailDraftButton}</div>
              </div>
            </details>
          )}
          {!inSheet && sendError && (
            <p className="m-0 text-right text-role-body text-state-danger-ink">
              {sendErrorTitle && <b className="block font-semibold">{sendErrorTitle}</b>}
              {sendError}
            </p>
          )}
          {/* In the sheet: pinned flush to the bottom edge (-bottom-4 / -mb-4 cancel
              the sheet body's 1rem bottom padding, so no draft text shows below it). */}
          <div
            data-sheet-foot={inSheet ? "" : undefined}
            className={
              inSheet
                ? "sticky -bottom-4 -mx-5 -mb-4 flex flex-col items-end gap-2 border-t border-line-soft bg-surface-elevated px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
                : "flex flex-col items-end gap-2"
            }
          >
            <SendWaiting sending={sending} />
            <div className="flex flex-wrap justify-end gap-2">
              {gmailDraftUrl && (
                <a
                  href={gmailDraftUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={`ease-strong inline-flex ${actionHeight} items-center rounded-control border border-state-info-line bg-state-info-bg px-3 text-role-caption font-medium text-accent-deeper transition duration-150 hover:bg-state-info-bg hover:text-state-info-ink active:scale-[0.97] focus-ring`}
                >
                  {t("emailDetail.replyDraft.openGmailDraft")}
                </a>
              )}
              {gmailDraftOffered && attachments.length === 0 && saveGmailDraftButton}
              <button
                type="button"
                onClick={onSend}
                disabled={
                  sending ||
                  !canSend ||
                  recipientsBlocked ||
                  filesBlocked ||
                  !draft.to ||
                  !draft.subject ||
                  !draft.body.trim()
                }
                className={`glow-primary ease-strong inline-flex ${actionHeight} items-center rounded-control bg-accent-solid px-3.5 text-role-caption font-medium text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 focus-ring`}
              >
                {sending
                  ? t("emailDetail.replyDraft.sending")
                  : t("emailDetail.replyDraft.sendButton")}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function FoldChevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="size-3.5 transition-transform duration-120 ease-fluid group-open:rotate-180"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

/**
 * Grows a text box to its content so the whole text shows (the phone reply
 * sheet), again when its width changes (rewrap, late web font), so no line is
 * ever clipped out of reach.
 */
function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, enabled: boolean) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is the trigger
  useLayoutEffect(() => {
    const box = ref.current;
    if (!enabled || !box) return;
    const fit = () => {
      box.style.height = "auto";
      box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
    };
    fit();
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      fit();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [ref, value, enabled]);
}

function SummarizeButton({
  onSummarize,
  summarizing,
}: {
  onSummarize?: () => void;
  summarizing?: boolean;
}) {
  const { t } = useT();
  if (!onSummarize) return null;
  return (
    <Button
      variant="chip"
      onClick={onSummarize}
      disabled={summarizing}
      className="ml-auto shrink-0 whitespace-nowrap"
    >
      {summarizing ? t("emailDetail.analysis.summarizing") : t("emailDetail.analysis.summarize")}
    </Button>
  );
}

/** Why this message arrived NOW — read from the whole thread, both
 *  directions. Distinct from the dossier: the dossier is who they are, this
 *  is what just happened. Fetching it here also warms the cache the reply
 *  drafter reads. */
function ThreadBriefCard({ emailId }: { emailId: string }) {
  const { t, locale } = useT();
  const [brief, setBrief] = useState<{
    whyNow: string;
    asks: string[];
    weOwe: string | null;
    stance: string | null;
  } | null>(null);
  // FREE: the brief (and the sender dossier beside it) is Pro. One line says
  // so instead of the panel silently not being there.
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let alive = true;
    setBrief(null);
    setLocked(false);
    apiFetch<{
      brief: { whyNow: string; asks: string[]; weOwe: string | null; stance: string | null } | null;
    }>(`/api/email/${emailId}/thread-brief?lang=${locale}`)
      .then((d) => {
        if (alive && d.brief?.whyNow) setBrief(d.brief);
      })
      .catch((err) => {
        // Best-effort: a single-message thread or an unreachable Gmail shows
        // nothing rather than an error the user can do nothing about.
        if (alive && isEntitlementRefusal(err)) setLocked(true);
      });
    return () => {
      alive = false;
    };
  }, [emailId, locale]);

  if (locked) return <ProTeaser messageKey="proFeature.threadBrief" />;
  if (!brief) return null;
  return (
    <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
      <p className="mb-2 text-role-caption font-semibold uppercase tracking-wider text-ink-dim">
        {t("emailDetail.threadBrief.title")}
      </p>
      <p className="text-role-body leading-relaxed text-ink">{brief.whyNow}</p>
      {brief.weOwe && (
        <p className="mt-1.5 text-role-caption font-medium text-state-warn-ink dark:text-amber-400">
          {t("emailDetail.threadBrief.weOwe")}: {brief.weOwe}
        </p>
      )}
      {brief.asks.length > 0 && (
        <ul className="mt-2 space-y-1">
          {brief.asks.map((ask) => (
            <li key={ask} className="text-role-caption text-ink-mid">
              · {ask}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Relationship context for the sender (dossier) — why this person writes. */
function SenderContextCard({ emailId }: { emailId: string }) {
  const { t, locale } = useT();
  const [dossier, setDossier] = useState<{
    summary: string;
    openThreads: string[];
    lastPromise: string | null;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    setDossier(null);
    apiFetch<{ summary: string; openThreads: string[]; lastPromise: string | null }>(
      `/api/email/${emailId}/sender-dossier?lang=${locale}`,
    )
      .then((d) => {
        if (alive && d.summary) setDossier(d);
      })
      .catch(() => {
        // Best-effort context — no history / no provider just shows nothing.
      });
    return () => {
      alive = false;
    };
  }, [emailId, locale]);

  if (!dossier) return null;
  return (
    <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
      <p className="mb-2 text-role-caption font-semibold uppercase tracking-wider text-ink-dim">
        {t("emailDetail.senderContext.title")}
      </p>
      <p className="text-role-body leading-relaxed text-ink">{dossier.summary}</p>
      {dossier.openThreads.length > 0 && (
        <p className="mt-1.5 text-role-caption text-ink-mid">
          {t("emailDetail.senderContext.inFlight")}: {dossier.openThreads.join(" · ")}
        </p>
      )}
      {dossier.lastPromise && (
        <p className="mt-1 text-role-caption text-ink-mid">
          {t("emailDetail.senderContext.promise")}: {dossier.lastPromise}
        </p>
      )}
    </section>
  );
}

function KlornAnalysis({
  email,
  onPriorityChange,
  onSummarize,
  summarizing,
  quiet = false,
  summaryInBrief = false,
  placed = false,
  onReplyStateChange,
}: {
  email: EmailDetail;
  /** v2 only: hears the reply-state menu so the header's Done does not double-send. */
  onReplyStateChange?: (emailId: string, choice: string | null) => void;
  onPriorityChange: (priority: EmailPriority) => void;
  onSummarize?: () => void;
  summarizing?: boolean;
  /**
   * The v2 reader's variant: no priority / needs-reply / category badges (its
   * header states those, and there only the lane is coloured) and a neutral
   * card. The default is the legacy card, unchanged.
   */
  quiet?: boolean;
  /** MAIL_V3: the Brief on top of the mail shows the summary; this card does not repeat it. */
  summaryInBrief?: boolean;
  /** Its state card says where it stands: "not read yet" below that would contradict it. */
  placed?: boolean;
}) {
  const { t } = useT();
  const hasAnything =
    email.summary || email.keyPoints.length > 0 || email.actionItems.length > 0 || email.category;

  if (quiet && hasAnything) {
    return (
      <section className="rounded-card border border-line bg-surface-panel p-4">
        <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-role-label text-ink-mid">{t("emailDetail.analysis.title")}</h2>
          {/* No "Wrong label" here: the header's label menu and "Move to lane"
              correct the mail in v2. */}
          <SummarizeButton onSummarize={onSummarize} summarizing={summarizing} />
        </div>
        {email.summary && !summaryInBrief && (
          <p className="text-role-body text-ink">{email.summary}</p>
        )}
        {email.keyPoints.length > 0 && (
          <div className="mt-3">
            <p className="mb-1 text-role-caption text-ink-muted">
              {t("emailDetail.analysis.keyPoints")}
            </p>
            <ul className="flex flex-col gap-1">
              {email.keyPoints.map((point) => (
                <li key={point} className="flex gap-2 text-role-body text-ink-mid">
                  <span aria-hidden="true" className="text-ink-muted">
                    •
                  </span>
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {email.actionItems.length > 0 && (
          <ActionItemsPanel emailId={email.id} actionItems={email.actionItems} />
        )}
        {email.needsReply && (
          <ReplyNeededFeedbackControl
            emailId={email.id}
            omit={HEADER_OWNED_REPLY_CHOICES}
            onStateChange={onReplyStateChange}
          />
        )}
      </section>
    );
  }

  if (!hasAnything && placed) return null;
  if (!hasAnything) {
    return (
      <section className="panel-elevated rounded-card border border-line/70 bg-surface-panel p-4">
        <div className="flex items-center">
          <p className="text-role-caption text-ink-dim">{t("emailDetail.analysis.notAnalyzed")}</p>
          <SummarizeButton onSummarize={onSummarize} summarizing={summarizing} />
        </div>
      </section>
    );
  }

  return (
    <section className="panel-elevated relative overflow-hidden rounded-card border border-line/70 bg-surface-panel p-4 md:p-5">
      <div className="absolute bottom-0 left-0 top-0 w-[3px] bg-gradient-to-b from-accent-muted to-accent" />
      <div className="pl-2">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-role-caption font-semibold uppercase tracking-wider text-accent-deep">
            {t("emailDetail.analysis.title")}
          </span>
          <div className="flex items-center gap-1.5">
            <PriorityPill priority={email.priority} />
            {email.needsReply && <ReplyNeededPill />}
            {email.category && <CategoryPill category={email.category} />}
          </div>
          <LabelFeedbackControl
            emailId={email.id}
            currentPriority={email.priority}
            onPriorityChange={onPriorityChange}
          />
          <SummarizeButton onSummarize={onSummarize} summarizing={summarizing} />
        </div>

        {email.summary && (
          <p className="text-role-body leading-relaxed text-ink">{email.summary}</p>
        )}

        {email.keyPoints.length > 0 && (
          <div className="mt-3">
            <p className="mb-1.5 text-role-caption font-medium uppercase tracking-wider text-ink-dim">
              {t("emailDetail.analysis.keyPoints")}
            </p>
            <ul className="space-y-1">
              {email.keyPoints.map((k, i) => (
                <li key={i} className="flex gap-1.5 text-role-caption text-ink-mid">
                  <span className="text-accent-deep">•</span>
                  <span>{k}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {email.actionItems.length > 0 && (
          <ActionItemsPanel emailId={email.id} actionItems={email.actionItems} />
        )}

        {email.needsReply && <ReplyNeededFeedbackControl emailId={email.id} />}
      </div>
    </section>
  );
}

function ReplyNeededPill() {
  const { t } = useT();
  return (
    <span className="shrink-0 rounded-chip bg-accent/10 px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-accent-deeper ring-1 ring-inset ring-accent/20">
      {t("mail.filterReplyNeeded")}
    </span>
  );
}

function PriorityPill({ priority }: { priority: EmailDetail["priority"] }) {
  const { t } = useT();
  if (priority === "NORMAL") return null;
  const styles = {
    URGENT: "bg-rose-500/10 text-rose-600 ring-rose-500/20",
    LOW: "bg-surface-hover text-ink-mid ring-transparent",
  };
  return (
    <span
      className={`shrink-0 rounded-chip px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide ring-1 ring-inset ${styles[priority as "URGENT" | "LOW"]}`}
    >
      {priorityLabel(t, priority as "URGENT" | "LOW")}
    </span>
  );
}

function CategoryPill({ category }: { category: string }) {
  const { t } = useT();
  const label = categoryLabel(t, category);
  return (
    <span className="shrink-0 rounded-chip bg-surface-hover px-1.5 py-0.5 text-role-caption font-bold uppercase tracking-wide text-ink-mid">
      {label}
    </span>
  );
}

/** `t` is passed in rather than called via useT() here — these are plain
 * helpers, not components, so they cannot use hooks themselves. */
function categoryLabel(t: (key: string) => string, category: string): string {
  const labelMap: Record<string, string> = {
    business: t("emailDetail.category.business"),
    engineering: t("emailDetail.category.engineering"),
    automated: t("emailDetail.category.automated"),
    newsletter: t("emailDetail.category.newsletter"),
    meeting: t("emailDetail.category.meeting"),
    billing: t("emailDetail.category.billing"),
    conversation: t("emailDetail.category.conversation"),
    other: t("emailDetail.category.other"),
  };
  return labelMap[category] || category;
}

function candidateMissingLabel(t: (key: string) => string, key: string): string {
  const labelMap: Record<string, string> = {
    name: t("emailDetail.candidateCard.fact.name"),
    contact: t("emailDetail.candidateCard.fact.contact"),
    role: t("emailDetail.candidateCard.fact.role"),
    portfolio: t("emailDetail.candidateCard.missingField.portfolioLink"),
  };
  return labelMap[key] || key;
}

function candidatePipelineLabel(
  t: (key: string) => string,
  status: AttachmentCandidateProfile["pipelineStatus"],
): string {
  const labels: Record<AttachmentCandidateProfile["pipelineStatus"], string> = {
    ready_to_review: t("candidates.status.readyToReview"),
    needs_info: t("candidates.status.needsInfo"),
    needs_analysis: t("candidates.status.needsAnalysis"),
  };
  return labels[status];
}

// Monogram avatar helpers — local copy of the email list pattern so the
// detail header shows the same deterministic per-sender gradient.
const AVATAR_GRADIENTS = [
  "from-accent-light to-blue-500",
  "from-teal-400 to-emerald-500",
  "from-indigo-500 to-violet-600",
  "from-amber-400 to-orange-500",
  "from-rose-400 to-pink-500",
  "from-cyan-400 to-sky-600",
  "from-slate-600 to-slate-800",
];

function avatarGradient(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return AVATAR_GRADIENTS[Math.abs(hash) % AVATAR_GRADIENTS.length];
}

function senderInitials(name: string): string {
  const words = name
    .replace(/["'()[\]]/g, "")
    .split(/[\s·|,]+/)
    .filter(Boolean);
  if (words.length === 0) return "@";
  return words
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

function formatFull(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

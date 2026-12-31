/**
 * Type definitions shared between page.tsx and its sibling components
 * (atoms.tsx, toolbar.tsx, etc.). Pulled out 2026-05-19 so each
 * extracted component can import the exact slice of the email-detail
 * domain it needs without going through page.tsx.
 *
 * Nothing here imports React or any runtime — pure types only.
 */

// Shapes shared with the list surface live in @klorn/contract — single source.
import type {
  CandidateIntakeStatus,
  EmailPriority,
  ReplyAllWire,
  SecondLookNote,
  WebsiteFormSource,
} from "@klorn/contract";
import type { TrustScoreData } from "../../../components/trust-badge";
import type { BatchHandoff } from "../_v2/mail-cleanup-model";
import type { ReplyRecipients } from "./_v2/reply-all-model";

export type { CandidateIntakeStatus, EmailPriority };

export interface EmailAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number | null;
  summary: string | null;
  textPreview: string | null;
  keyPoints: string[];
  extractedFields: Record<string, string | number | boolean | null>;
  category: string | null;
  analysisStatus: string;
  analysisError: string | null;
  /** The server can show it on screen (ATTACHMENT_VIEW_ENABLED). */
  canView?: boolean;
}

export interface AttachmentCandidateProfile {
  detected: boolean;
  pipelineStatus: "ready_to_review" | "needs_info" | "needs_analysis";
  nextAction: string;
  name: string | null;
  role: string | null;
  contact: string | null;
  email: string | null;
  phone: string | null;
  age: string | null;
  height: string | null;
  skills: string[];
  links: string[];
  summary: string;
  evidenceFiles: Array<{
    filename: string;
    category: string | null;
    summary: string | null;
    analysisStatus: string;
    needsManualReview: boolean;
    reviewReason: string | null;
  }>;
  manualReviewFiles: Array<{
    filename: string;
    status: string;
    reason: string;
  }>;
  missingFields: string[];
  confidence: number;
}

export interface CandidateIntake {
  id: string;
  emailId: string;
  status: CandidateIntakeStatus;
  notes: string | null;
  updatedAt: string;
}

export interface ReplyDraft {
  to: string;
  subject: string;
  body: string;
  candidateProfile: AttachmentCandidateProfile | null;
  /** Who else gets it (Reply all); absent = the sender alone. */
  recipients?: ReplyRecipients;
  /** Files that go along (REPLY_FILES_ENABLED). */
  files?: File[];
  /** Its files were let go while another reply took some; said until new ones are picked. */
  filesDropped?: boolean;
  /** Names of files a mail that could not be sent had: to be added again. */
  filesLost?: readonly string[];
  /** The mail on Home these words come from (lib/unsent-mail.ts). */
  unsentId?: string;
  /** It came back here because it was refused. */
  refused?: boolean;
  /** The text Klorn put in; a body that differs from it is the person's own. */
  filledBody?: string;
}

// Undo payload is the same wire shape the list page consumes.
export type { EmailUndoActionResponse as UndoActionResponse } from "@klorn/contract";

/**
 * EmailDetail is the response shape from GET /api/email/:id. Several
 * fields are server-derived (`attachments`, `candidateProfile`,
 * `candidateIntake`) and arrive only when the email actually has them.
 */
export interface EmailDetail {
  id: string;
  gmailId: string;
  threadId?: string | null;
  /** The account the mail lives in; null = primary. Absent on demo mail. */
  linkedInboxAccountId?: string | null;
  /** Forward is on for this user and this inbox; anything but true hides it. */
  canForward?: boolean;
  /** Files can go on a reply to this mail; anything but true hides the button. */
  canAttachToReply?: boolean;
  /** Who a reply to everyone reaches; absent or null hides Reply all. */
  replyAll?: ReplyAllWire | null;
  /** Klorn can send from the inbox this mail is in; false = no box to write in. */
  canReply?: boolean;
  /** Present on a website form's mail: its sender is not the visitor who wrote it. */
  websiteForm?: WebsiteFormSource;
  /** What the mail says that does not hold when checked; absent when nothing. */
  secondLook?: SecondLookNote[];
  from: string;
  senderEmail?: string | null;
  trust?: TrustScoreData | null;
  to: string;
  cc: string | null;
  subject: string;
  body: string | null;
  /**
   * Server-sanitized HTML for rendering mail as designed; null for plain
   * mail. Only ever shown inside MailHtmlBody's sandboxed iframe.
   */
  renderHtml?: string | null;
  snippet: string | null;
  date: string;
  priority: EmailPriority;
  category: string | null;
  summary: string | null;
  keyPoints: string[];
  actionItems: string[];
  /** Free: the summary is being made now that the mail was opened. */
  summaryComing?: true;
  sentiment: string | null;
  isRead?: boolean;
  isStarred?: boolean;
  /** Provider labels (SPAM marks a mail the spam lane read in). Absent from older APIs. */
  labels?: string[];
  /** Most-automatic List-Unsubscribe method for this mail; null/absent = no
   * unsubscribe affordance rendered. */
  unsubscribe?: "one-click" | "mailto" | "link" | null;
  needsReply?: boolean;
  attachmentCount?: number;
  attachments?: EmailAttachment[];
  candidateProfile?: AttachmentCandidateProfile | null;
  candidateIntake?: CandidateIntake | null;
}

export type UndoableEmailAction = "archive" | "delete";

export interface UndoNotice {
  action: UndoableEmailAction;
  gmailId: string;
  /** The mail's own account (null = primary): its undo restores there. */
  linkedInboxAccountId: string | null;
  subject: string | null;
  /** MAIL_CLEANUP: an action-service batch; its undo replaces the legacy route. */
  batch?: BatchHandoff;
}

export type EmailReminderKey = "later-today" | "tomorrow" | "next-week";

export interface EmailReminderOption {
  key: EmailReminderKey;
  label: string;
}

export const EMAIL_REMINDER_OPTIONS: EmailReminderOption[] = [
  { key: "later-today", label: "Later today" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "next-week", label: "Next week" },
];

export interface NextEmailSummary {
  id: string;
  from: string;
  subject: string;
  date: string;
  isRead: boolean;
  priority: EmailPriority;
  needsReply: boolean;
}

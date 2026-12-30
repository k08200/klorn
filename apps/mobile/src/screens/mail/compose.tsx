/**
 * Writing mail: the reply draft (Reader / FoldTabletop artboards), a new mail,
 * and the confirm sheet in front of every send.
 *
 * Deterministic floor: sending is one of the three real-world actions, so it
 * only ever happens from ConfirmSendSheet, on an explicit tap, with exactly
 * the recipient / subject / body shown there. A new mail leaves from the
 * account picked in the composer ("보내는 계정", POST /api/email/send
 * `linkedInboxAccountId`); a reply from the mail's own account. After the send
 * the sheet turns into the receipt: what went out, and the payload hash
 * (sendEmailPayloadHash). With MANUAL_SEND_RECEIPTS_ENABLED on the server
 * answers with its own ActionReceipt (id + payloadHash, written before the
 * provider was called) and the sheet shows that; otherwise it shows the hash
 * this device computed from the confirmed bytes, and says so.
 */
import type {
  DriveFileWire,
  ForwardPreviewResponse,
  HeldSendResponse,
  InboxOption,
} from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { isApiError } from "../../api/client";
import { useDriveFiles } from "../../api/queries-hub";
import type { ReplyDraftResponse, SendMailResponse } from "../../api/wire";
import { getServices } from "../../app/services";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess, hapticWarning } from "../../platform/haptics";
import { MailGlyph } from "../../ui/MailGlyph";
import { PlansLink } from "../../ui/PlansLink";
import { Sheet } from "../../ui/Sheet";
import { SourceBadge } from "../../ui/SourceBadge";
import { ProblemState, SkeletonRows } from "../../ui/StateView";
import { useSecondsLeft } from "../../ui/useSecondsLeft";
import { getDraft, NEW_DRAFT_KEY, removeDraft, replyDraftKey, saveDraft } from "./compose-drafts";
import { useComposeV2 } from "./data";
import { DrivePickerSheet, driveRefusal } from "./drive-picker";
import { forwardRequestId, renewForwardRequest } from "./forward-request";
import { type HeldEnd, heldSends, isHeld, useHeldSend } from "./held-send";
import {
  type AttachRefusal,
  acceptFiles,
  addressOf,
  dedupeExtra,
  draftErrorKey,
  fileSizeLabel,
  forwardPayloadHash,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_RECIPIENTS,
  normalizeAttachmentType,
  type PickedFile,
  PRO_REFUSAL_KEY,
  parseOptionalRecipients,
  parseRecipients,
  pickFile,
  replySubject,
  sendAccountId,
  sendFailure,
  sendPayloadHash,
} from "./model";
import { RecipientInput } from "./recipient-input";
import { useAccountLabel } from "./useAccountLabel";

/** Tone chips → the reply-draft route's `intent` (it regenerates with instructions). */
/** The server's cap on the request (routes/email-compose-draft.ts). */
export const AI_INTENT_MAX = 1000;

/** The reply tones, reworded for a new mail. */
export function newMailIntent(replyIntent: string): string {
  return replyIntent.replace(/\bthe reply\b/g, "the email");
}

export const TONES = [
  {
    key: "shorter",
    label: "reader.tone.shorter",
    intent: "Rewrite the reply shorter: two sentences at most.",
  },
  {
    key: "politer",
    label: "reader.tone.politer",
    intent: "Rewrite the reply more polite and formal, keeping the same content.",
  },
  {
    key: "english",
    label: "reader.tone.english",
    intent: "Write the reply in English, keeping the same content.",
  },
] as const satisfies ReadonlyArray<{ key: string; label: MessageKey; intent: string }>;

export interface OutgoingMail {
  kind: "reply" | "new" | "forward";
  /** The mail being answered (reply) or forwarded (forward). */
  emailId?: string;
  to: string;
  subject: string;
  body: string;
  /**
   * Cc / Bcc (COMPOSE_V2), already deduplicated as the server keeps them
   * (model.ts dedupeExtra). Absent or empty = the one-recipient send.
   */
  cc?: string[];
  bcc?: string[];
  /** The account it goes out from, as far as the app can name it. */
  from: InboxOption | null;
  /**
   * Forward only (COMPOSE_V2): the mail it carries. `body` is then the user's
   * note; the server writes the forwarded text from the stored mail.
   */
  forward?: ForwardedMail;
  /** Forward only: the original's attachments the user kept (their ids). */
  forwardIds?: string[];
  /** New mail and replies (COMPOSE_V2): files picked on the device. */
  files?: PickedFile[];
}

/** The mail a forward carries, as the confirm sheet names it. */
export interface ForwardedMail {
  gmailId: string;
  from: string;
  subject: string;
  /** How many attachments the mail has in all. */
  attachments: number;
  /** The ones the reader lists, which a forward can carry (stage 2b-3). */
  files?: ForwardableFile[];
  /** The text that leaves under the note, as the server gave it (GET /:id/forward), once read. */
  content?: ForwardPreviewResponse;
}

/** One of the original's attachments, as a forward can carry it. */
export interface ForwardableFile {
  id: string;
  filename: string;
  size: number | null;
}

/**
 * A draft / send error line; the plan refusal also carries the way to Pro.
 * `discards` is for a line shown beside mail the user has written: following
 * the link leaves the mail screen, and the unsent mail does not survive that.
 */
export function WriteError({
  messageKey,
  discards = false,
  onNavigate,
}: {
  messageKey: MessageKey;
  discards?: boolean;
  onNavigate?: () => void;
}) {
  const { t } = useI18n();
  if (messageKey !== PRO_REFUSAL_KEY) return <>{t(messageKey)}</>;
  return (
    <>
      {t(messageKey)} {discards ? `${t("reader.draft.discardsOnLeave")} ` : null}
      <PlansLink onNavigate={onNavigate} />
    </>
  );
}

/**
 * Where "write", "reply" and a mailto tap land for an account that may not
 * send (mailWriteBlocked): the reason and the way to Pro, with no editor —
 * so no one writes a mail that cannot go out. Nothing is typed yet, so
 * following the link loses nothing.
 */
export function ProGateSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet closeButton open={open} onClose={onClose} title={t("plans.title")}>
      <p className="form-note" role="status">
        <WriteError messageKey={PRO_REFUSAL_KEY} onNavigate={onClose} />
      </p>
    </Sheet>
  );
}

// ── Reply form (inline in tabletop, inside the composer sheet elsewhere) ─────

export function ReplyForm({
  emailId,
  initial,
  replyTo,
  subject,
  onReview,
  onSaved,
  layout,
}: {
  emailId: string;
  initial: string;
  replyTo: string;
  subject: string;
  onReview: (body: string) => void;
  onSaved?: () => void;
  layout: "sheet" | "panel";
}) {
  const { t } = useI18n();
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [saved, setSaved] = useState(false);
  const fieldId = useId();
  useEffect(() => setBody(initial), [initial]);

  const regenerate = async (tone: (typeof TONES)[number]) => {
    setBusy(tone.key);
    setError(null);
    try {
      const draft: ReplyDraftResponse = await getServices().ep.compose.replyDraft(
        emailId,
        tone.intent,
      );
      setBody(draft.body);
    } catch (err) {
      setError(draftErrorKey(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setError(null);
    try {
      await getServices().ep.compose.saveReplyDraft(emailId, { to: replyTo, subject, body });
      setSaved(true);
      hapticSuccess();
      onSaved?.();
    } catch {
      setError("reader.draft.saveFailed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`reply-form reply-form--${layout}`}>
      {layout === "panel" ? (
        <div className="reply-form__head">
          <h2 className="reply-form__title">{t("reader.draft.panelTitle")}</h2>
          <span className="reply-form__meta">{t("reader.draft.voice")}</span>
        </div>
      ) : null}
      <label className="reply-form__field" htmlFor={fieldId}>
        <span className="sr-only">{t("reader.draft.bodyLabel")}</span>
        <textarea
          id={fieldId}
          className="reply-form__textarea"
          value={body}
          rows={layout === "panel" ? 4 : 8}
          onChange={(e) => {
            setBody(e.target.value);
            setSaved(false);
          }}
        />
      </label>
      <div className="tone-chips" role="group" aria-label={t("reader.tone.label")}>
        {TONES.map((tone) => (
          <button
            key={tone.key}
            type="button"
            className="tone-chip"
            disabled={busy !== null}
            aria-busy={busy === tone.key || undefined}
            onClick={() => void regenerate(tone)}
          >
            {busy === tone.key ? t("reader.tone.working") : t(tone.label)}
          </button>
        ))}
      </div>
      {error ? (
        <p className="reply-form__error" role="alert">
          <WriteError messageKey={error} discards />
        </p>
      ) : null}
      {saved ? (
        <p className="reply-form__ok" role="status">
          {t("reader.draft.saved")}
        </p>
      ) : null}
      <div className="reply-form__actions">
        <button
          type="button"
          className="reply-btn reply-btn--quiet"
          disabled={busy !== null || !body.trim()}
          onClick={() => void save()}
        >
          {t("reader.draft.save")}
        </button>
        <button
          type="button"
          className="reply-btn reply-btn--primary"
          disabled={busy !== null || !body.trim()}
          onClick={() => onReview(body)}
        >
          {t("reader.draft.review")}
        </button>
      </div>
    </div>
  );
}

// ── Composer sheet (reply edit / new mail) ──────────────────────────────────

export type ComposerMode =
  | {
      kind: "reply";
      emailId: string;
      to: string;
      subject: string;
      body: string;
      from: InboxOption | null;
      /** Cc / Bcc as typed, comma-separated (a kept draft, or back from the confirm step). */
      cc?: string;
      bcc?: string;
      /** Everyone else on the mail (model.ts replyAllOthers): what reply-all adds to Cc. */
      others?: readonly string[];
      /** Files picked before (back from the confirm step); never kept as a draft. */
      files?: PickedFile[];
    }
  | {
      kind: "new";
      to: string;
      subject?: string;
      body?: string;
      cc?: string;
      bcc?: string;
      from: InboxOption | null;
      files?: PickedFile[];
      /** Shared files the caps or a failed read left out (screens/mail/shared-files.ts). */
      attachRefusal?: AttachRefusal | "read" | null;
    }
  | {
      /** Forward (COMPOSE_V2): To and the note are the user's; the mail is the server's. */
      kind: "forward";
      emailId: string;
      to: string;
      /** "Fwd: …", shown read-only. */
      subject: string;
      /** The note above the forwarded mail. */
      body?: string;
      cc?: string;
      bcc?: string;
      /** The inbox the mail arrived in: a forward leaves from it. */
      from: InboxOption | null;
      original: ForwardedMail;
      /** The original's attachments kept (ids); absent = all of them, within the caps. */
      attachmentIds?: string[];
    };

/** The fields a composer holds; Cc / Bcc are absent while COMPOSE_V2 is off. */
export interface ComposerFields {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
}

const FIELDS = ["to", "subject", "body", "cc", "bcc"] as const;

const accountKey = (inbox: InboxOption | null) => inbox?.id ?? "primary";

/** The device-draft slot a composer writes to (compose-drafts.ts). */
export function composerDraftKey(mode: ComposerMode): string {
  if (mode.kind === "forward") return `forward:${mode.emailId}`;
  return mode.kind === "reply" ? replyDraftKey(mode.emailId) : NEW_DRAFT_KEY;
}

/**
 * Whether closing would lose something the user wrote: any field differs from
 * what the composer opened with, and something is there. Pure.
 */
export function composerDirty(initial: ComposerFields, now: ComposerFields): boolean {
  const changed = FIELDS.some((f) => (initial[f] ?? "").trim() !== (now[f] ?? "").trim());
  return changed && hasText(now);
}

function hasText(now: ComposerFields): boolean {
  return FIELDS.some((f) => (now[f] ?? "").trim() !== "");
}

/**
 * What closing the composer does. "ask" offers keep / delete / keep writing;
 * "drop-saved" removes a saved draft the user emptied. A composer reopened
 * from a saved draft always asks while it holds text, so Delete stays
 * reachable even when nothing changed. Pure.
 */
export function composerCloseAction(
  initial: ComposerFields,
  now: ComposerFields,
  fromSaved: boolean,
): "close" | "ask" | "drop-saved" {
  if (fromSaved) return hasText(now) ? "ask" : "drop-saved";
  return composerDirty(initial, now) ? "ask" : "close";
}

export function ComposerSheet({
  open,
  mode,
  accounts,
  onClose,
  onReview,
  keepable = true,
  extraRecipients = true,
}: {
  open: boolean;
  mode: ComposerMode | null;
  /** The accounts a new mail can leave from (model.ts sendableAccounts). */
  accounts: readonly InboxOption[];
  onClose: () => void;
  onReview: (mail: OutgoingMail) => void;
  /**
   * Whether unsent text may be kept as a device draft (compose-drafts.ts).
   * Off where the text already lives elsewhere — an approval's draft stays in
   * Approvals — so closing offers only Delete / Keep writing.
   */
  keepable?: boolean;
  /**
   * Whether Cc / Bcc and reply-all may be offered (they still need COMPOSE_V2).
   * Off where the send path takes one recipient only — an approval's draft.
   */
  extraRecipients?: boolean;
}) {
  const { t } = useI18n();
  // A forward is not kept as a device draft: it is a few words above a mail
  // that is still in the inbox.
  const canKeep = keepable && mode?.kind !== "forward";
  const v2 = useComposeV2() && extraRecipients;
  const ccId = useId();
  const bccId = useId();
  const accountLabel = useAccountLabel(accounts);
  const toId = useId();
  const subjectId = useId();
  const bodyId = useId();
  const fromId = useId();
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [from, setFrom] = useState<InboxOption | null>(null);
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showExtra, setShowExtra] = useState(false);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [forwardIds, setForwardIds] = useState<string[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<AttachRefusal | "read" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [driveOpen, setDriveOpen] = useState(false);
  // New-mail AI draft (COMPOSE_V2, stage 2b-4): drafts only, the user still
  // reviews, confirms and sends. `aiUndo` restores what the draft replaced.
  const aiId = useId();
  const [aiOpen, setAiOpen] = useState(false);
  const [aiIntent, setAiIntent] = useState("");
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const [aiError, setAiError] = useState<MessageKey | null>(null);
  const [aiUndo, setAiUndo] = useState<{ subject: string; body: string } | null>(null);
  const [touched, setTouched] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const [fromSaved, setFromSaved] = useState(false);
  const modeKey = mode ? `${mode.kind}:${"emailId" in mode ? mode.emailId : mode.to}` : "";

  // A new mode resets the fields during render, not in an effect: an effect
  // runs after the sheet has painted, and on a slow device anything typed in
  // that gap was wiped (subject and body emptied, Review stuck disabled).
  const [seenModeKey, setSeenModeKey] = useState("");
  if (modeKey !== seenModeKey) {
    setSeenModeKey(modeKey);
    if (mode) {
      setTo(mode.to);
      setSubject(mode.subject ?? "");
      setBody(mode.body ?? "");
      setCc(mode.cc ?? "");
      setBcc(mode.bcc ?? "");
      setShowExtra(Boolean(mode.cc?.trim() || mode.bcc?.trim()));
      setAiOpen(false);
      setAiIntent("");
      setAiBusy(null);
      setAiError(null);
      setAiUndo(null);
      setFiles(mode.kind !== "forward" ? (mode.files ?? []) : []);
      setForwardIds(
        mode.kind === "forward"
          ? (mode.attachmentIds ?? defaultForwardIds(mode.original.files ?? []))
          : [],
      );
      setAttachError(mode.kind === "new" ? (mode.attachRefusal ?? null) : null);
      setDriveOpen(false);
      setFrom(
        mode.kind !== "new"
          ? mode.from
          : (accounts.find((a) => accountKey(a) === accountKey(mode.from)) ?? accounts[0] ?? null),
      );
      setTouched(false);
      setAskDiscard(false);
      setFromSaved(canKeep && getDraft(composerDraftKey(mode)) !== undefined);
    }
  }

  const initial: ComposerFields = {
    to: mode?.to ?? "",
    subject: mode?.subject ?? "",
    body: mode?.body ?? "",
    cc: mode?.cc ?? "",
    bcc: mode?.bcc ?? "",
  };
  const now: ComposerFields = { to, subject, body, cc, bcc };
  // Files are never kept as a device draft, so picking one is something to lose.
  const filesAdded =
    mode !== null && mode.kind !== "forward" && files.length !== (mode.files?.length ?? 0);
  const dirty = mode !== null && (composerDirty(initial, now) || filesAdded);
  const keep = () => {
    if (!mode || !canKeep) return;
    saveDraft({
      key: composerDraftKey(mode),
      kind: mode.kind === "reply" ? "reply" : "new",
      emailId: mode.kind === "reply" ? mode.emailId : undefined,
      to,
      subject,
      body,
      ...(cc.trim() ? { cc } : {}),
      ...(bcc.trim() ? { bcc } : {}),
      fromId: from?.id ?? null,
    });
  };
  // Every way out (Cancel, drag down, the scrim, Escape, Android back) asks
  // first when there is unsent text; nothing written is ever dropped silently.
  const requestClose = () => {
    const closing = mode ? composerCloseAction(initial, now, fromSaved) : "close";
    const action = closing === "close" && filesAdded ? "ask" : closing;
    if (action === "ask") return setAskDiscard(true);
    if (action === "drop-saved" && mode) removeDraft(composerDraftKey(mode));
    onClose();
  };
  // Leaving the app with unsent text keeps it on this device, unasked.
  const keepRef = useRef(keep);
  keepRef.current = keep;
  useEffect(() => {
    if (!open || !dirty || !canKeep) return;
    const onHide = () => {
      if (document.visibilityState === "hidden") keepRef.current();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [open, dirty, canKeep]);
  const pickAccount = mode?.kind === "new" && accounts.length > 1;

  const recipients = parseRecipients(to);
  // Cc / Bcc only count while they can be sent; hidden fields hold nothing.
  const ccList = v2 ? parseOptionalRecipients(cc) : [];
  const bccList = v2 ? parseOptionalRecipients(bcc) : [];
  // With Cc available, To is one person (the server's single-recipient guard).
  const forwarding = mode?.kind === "forward";
  const forwardId = mode?.kind === "forward" ? mode.emailId : "";
  const preview = useQuery({
    queryKey: forwardPreviewKey(forwardId),
    queryFn: ({ signal }) => getServices().ep.compose.forwardPreview(forwardId, { signal }),
    enabled: forwarding,
    staleTime: 0,
    gcTime: 0,
  });
  // With Cc available a new mail has one To; a forward always does (the server
  // forwards to one address, others go in Cc / Bcc).
  const oneTo = mode?.kind === "reply" || (!v2 && !forwarding) || (recipients?.length ?? 0) <= 1;
  const total = (recipients?.length ?? 0) + (ccList?.length ?? 0) + (bccList?.length ?? 0);
  const valid =
    recipients !== null &&
    ccList !== null &&
    bccList !== null &&
    oneTo &&
    total <= MAX_RECIPIENTS &&
    subject.trim() !== "" &&
    // A forward's note is optional; the text it carries must have been shown.
    (forwarding ? preview.isSuccess && !preview.isFetching : body.trim() !== "");
  const others = mode?.kind === "reply" && v2 ? (mode.others ?? []) : [];
  const ccNow = new Set((ccList ?? []).concat(bccList ?? []).map((a) => a.toLowerCase()));
  const missingOthers = others.filter((a) => !ccNow.has(a.toLowerCase()));
  const replyAll = () => {
    const kept = cc.trim().replace(/[,;]\s*$/, "");
    setCc([kept, ...missingOthers].filter(Boolean).join(", "));
    setShowExtra(true);
  };
  // Files (COMPOSE_V2): checked against the server's caps before a byte is
  // read, then digested once (sha256) exactly as the server will hash them.
  const canAttach = v2 && !forwarding;
  const pick = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const raw = Array.from(list);
    const { accepted, refused } = acceptFiles(
      files,
      raw.map((file) => ({ file, type: normalizeAttachmentType(file.type), size: file.size })),
    );
    setAttachError(refused);
    if (accepted.length === 0) return;
    setAttaching(true);
    try {
      const stamp = Date.now();
      const picked = await Promise.all(
        accepted.map((a, i) => pickFile(a.file, `${stamp}-${i}-${a.file.name}`)),
      );
      setFiles((prev) => [...prev, ...picked]);
    } catch {
      setAttachError("read");
    } finally {
      setAttaching(false);
    }
  };
  // Klorn drive (stage 2b-3b): offered only where the drive answers. The bytes
  // come over its signed link and are digested exactly like a device file.
  const driveOn = useDriveFiles("", "KLORN", open && canAttach).data != null;
  const pickDrive = async (item: DriveFileWire) => {
    setDriveOpen(false);
    const refusedUpFront = driveRefusal(files, item);
    setAttachError(refusedUpFront);
    if (refusedUpFront) return;
    setAttaching(true);
    try {
      const blob = await getServices().ep.files.content(item.id);
      const type = normalizeAttachmentType(item.mimeType ?? blob.type);
      const picked = await pickFile(
        new File([blob], item.name, { type }),
        `${Date.now()}-drive-${item.id}`,
      );
      // The listed size is the drive's word; the caps hold on the bytes that came.
      setFiles((prev) => {
        const { refused } = acceptFiles(prev, [picked]);
        setAttachError(refused);
        return refused ? prev : [...prev, picked];
      });
    } catch {
      setAttachError("read");
    } finally {
      setAttaching(false);
    }
  };
  const [rewriting, setRewriting] = useState<string | null>(null);
  const [rewriteError, setRewriteError] = useState<MessageKey | null>(null);
  const rewrite = async (tone: (typeof TONES)[number]) => {
    if (mode?.kind !== "reply") return;
    setRewriting(tone.key);
    setRewriteError(null);
    try {
      const draft = await getServices().ep.compose.replyDraft(mode.emailId, tone.intent);
      setBody(draft.body);
    } catch (err) {
      setRewriteError(draftErrorKey(err));
    } finally {
      setRewriting(null);
    }
  };

  const canAiDraft = v2 && mode?.kind === "new";
  useEffect(() => {
    if (aiOpen) document.getElementById(aiId)?.focus();
  }, [aiOpen, aiId]);
  const askAi = async (intent: string, key: string) => {
    setAiBusy(key);
    setAiError(null);
    try {
      const draft = await getServices().ep.compose.newDraft({
        intent,
        ...(to.trim() ? { to: to.trim() } : {}),
        ...(subject.trim() ? { subject: subject.trim() } : {}),
        ...(body.trim() ? { body } : {}),
      });
      setAiUndo({ subject, body });
      setSubject(draft.subject || subject);
      setBody(draft.body);
      setAiOpen(false);
      setAiIntent("");
    } catch (err) {
      setAiError(draftErrorKey(err));
    } finally {
      setAiBusy(null);
    }
  };

  return (
    <>
      <Sheet
        open={open && mode !== null}
        onClose={requestClose}
        size="full"
        width={640}
        title={
          mode?.kind === "reply"
            ? t("reader.compose.replyTitle")
            : forwarding
              ? t("mail.forward.title")
              : t("mail.compose.title")
        }
        initialFocus={() => document.getElementById(mode?.kind === "reply" ? bodyId : toId)}
        headerStart={
          <button type="button" className="sheet-head-btn" onClick={requestClose}>
            {t("mail.compose.cancel")}
          </button>
        }
        headerEnd={
          <button
            type="button"
            className="sheet-head-btn sheet-head-btn--primary"
            disabled={!valid}
            onClick={() => {
              setTouched(true);
              if (!valid || !mode) return;
              // Kept until it is sent: backing out of the confirm step loses nothing.
              if (dirty) keep();
              const toValue = mode.kind === "reply" ? to : (recipients ?? []).join(", ");
              const extra = dedupeExtra(toValue, ccList ?? [], bccList ?? []);
              const extras = {
                ...(extra.cc.length > 0 ? { cc: extra.cc } : {}),
                ...(extra.bcc.length > 0 ? { bcc: extra.bcc } : {}),
              };
              if (mode.kind === "forward") {
                onReview({
                  kind: "forward",
                  emailId: mode.emailId,
                  to: toValue,
                  subject: preview.data?.subject ?? mode.subject,
                  body,
                  from: mode.from,
                  forward: { ...mode.original, content: preview.data },
                  ...(forwardIds.length > 0 ? { forwardIds } : {}),
                  ...extras,
                });
                return;
              }
              onReview(
                mode.kind === "reply"
                  ? {
                      kind: "reply",
                      emailId: mode.emailId,
                      to,
                      subject,
                      body,
                      from: mode.from,
                      ...(files.length > 0 ? { files } : {}),
                      ...extras,
                    }
                  : {
                      kind: "new",
                      to: toValue,
                      subject: subject.trim(),
                      body,
                      from,
                      ...(files.length > 0 ? { files } : {}),
                      ...extras,
                    },
              );
            }}
          >
            {t("mail.compose.review")}
          </button>
        }
      >
        <div className="composer">
          <div className="composer__row">
            <label className="composer__label" htmlFor={toId}>
              {t("mail.compose.to")}
            </label>
            <RecipientInput
              id={toId}
              value={to}
              suggest={v2 && mode?.kind !== "reply"}
              readOnly={mode?.kind === "reply"}
              invalid={(touched && recipients === null) || !oneTo}
              onChange={setTo}
            />
            {v2 && !showExtra ? (
              <button
                type="button"
                className="composer__extra-toggle"
                aria-expanded={false}
                onClick={() => setShowExtra(true)}
              >
                {t("mail.compose.showCcBcc")}
              </button>
            ) : null}
          </div>
          {v2 && showExtra ? (
            <>
              <div className="composer__row">
                <label className="composer__label" htmlFor={ccId}>
                  {t("mail.compose.cc")}
                </label>
                <RecipientInput
                  id={ccId}
                  value={cc}
                  suggest
                  invalid={touched && ccList === null}
                  onChange={setCc}
                />
              </div>
              <div className="composer__row">
                <label className="composer__label" htmlFor={bccId}>
                  {t("mail.compose.bcc")}
                </label>
                <RecipientInput
                  id={bccId}
                  value={bcc}
                  suggest
                  invalid={touched && bccList === null}
                  onChange={setBcc}
                />
              </div>
            </>
          ) : null}
          {missingOthers.length > 0 ? (
            <div className="composer__reply-all">
              <button type="button" className="tone-chip" onClick={replyAll}>
                <MailGlyph name="reply" size={15} />
                {t("mail.compose.replyAll", { count: missingOthers.length })}
              </button>
            </div>
          ) : null}
          <div className="composer__row">
            <label className="composer__label" htmlFor={subjectId}>
              {t("mail.compose.subject")}
            </label>
            <input
              id={subjectId}
              className="composer__input"
              value={subject}
              readOnly={mode?.kind !== "new"}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>
          {pickAccount ? (
            <div className="composer__row">
              <label className="composer__label" htmlFor={fromId}>
                {t("mail.compose.from")}
              </label>
              {from ? <SourceBadge inbox={from} size={16} /> : null}
              <select
                id={fromId}
                className="composer__input composer__select"
                value={accountKey(from)}
                onChange={(e) =>
                  setFrom(accounts.find((a) => accountKey(a) === e.target.value) ?? null)
                }
              >
                {accounts.map((a) => {
                  const address = a.email ?? t("mail.account.primary");
                  const label = accountLabel(a);
                  return (
                    <option key={accountKey(a)} value={accountKey(a)}>
                      {label && label !== address ? `${label} · ${address}` : address}
                    </option>
                  );
                })}
              </select>
            </div>
          ) : from ? (
            <div className="composer__row composer__row--static">
              <span className="composer__label">{t("mail.compose.from")}</span>
              <span className="composer__from">
                <SourceBadge inbox={from} size={16} />
                {from.email ?? t("mail.account.primary")}
              </span>
            </div>
          ) : null}
          <label className="sr-only" htmlFor={bodyId}>
            {mode?.kind === "reply"
              ? t("reader.draft.bodyLabel")
              : forwarding
                ? t("mail.forward.note")
                : t("reader.confirm.body")}
          </label>
          <textarea
            id={bodyId}
            className={forwarding ? "composer__body composer__body--note" : "composer__body"}
            value={body}
            placeholder={
              forwarding ? t("mail.forward.notePlaceholder") : t("mail.compose.bodyPlaceholder")
            }
            onChange={(e) => setBody(e.target.value)}
          />
          {canAttach ? (
            <div className="composer__attach">
              <div className="composer__attach-row">
                <button
                  type="button"
                  className="tone-chip composer__attach-btn"
                  disabled={attaching}
                  aria-busy={attaching || undefined}
                  onClick={() => fileInput.current?.click()}
                >
                  <MailGlyph name="paperclip" size={16} />
                  {attaching ? t("mail.attach.reading") : t("mail.attach.add")}
                </button>
                {driveOn ? (
                  <button
                    type="button"
                    className="tone-chip composer__attach-btn"
                    disabled={attaching}
                    onClick={() => setDriveOpen(true)}
                  >
                    <MailGlyph name="folder" size={16} />
                    {t("mail.attach.fromDrive")}
                  </button>
                ) : null}
              </div>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                data-testid="composer-file-input"
                onChange={(e) => {
                  void pick(e.target.files);
                  e.target.value = "";
                }}
              />
              <FileList
                files={files}
                onRemove={(key) => {
                  setFiles((prev) => prev.filter((f) => f.key !== key));
                  setAttachError(null);
                }}
              />
              {attachError ? (
                <p className="reply-form__error" role="alert">
                  {t(ATTACH_ERROR[attachError], {
                    max: MAX_ATTACHMENTS,
                    mb: MAX_ATTACHMENT_BYTES / (1024 * 1024),
                  })}
                </p>
              ) : null}
            </div>
          ) : null}
          {canAiDraft ? (
            <div className="composer__ai">
              {aiOpen ? (
                <form
                  className="ai-ask"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (aiIntent.trim() && aiBusy === null) void askAi(aiIntent.trim(), "draft");
                  }}
                >
                  <label className="ai-ask__label" htmlFor={aiId}>
                    {t("mail.ai.label")}
                  </label>
                  <textarea
                    id={aiId}
                    className="ai-ask__input"
                    rows={3}
                    maxLength={AI_INTENT_MAX}
                    value={aiIntent}
                    placeholder={t("mail.ai.placeholder")}
                    onChange={(e) => setAiIntent(e.target.value)}
                  />
                  <div className="ai-ask__actions">
                    <button
                      type="button"
                      className="tone-chip"
                      disabled={aiBusy !== null}
                      onClick={() => setAiOpen(false)}
                    >
                      {t("mail.ai.close")}
                    </button>
                    <button
                      type="submit"
                      className="tone-chip ai-ask__write"
                      disabled={!aiIntent.trim() || aiBusy !== null}
                      aria-busy={aiBusy === "draft" || undefined}
                    >
                      {aiBusy === "draft" ? t("mail.ai.working") : t("mail.ai.write")}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="tone-chips" role="group" aria-label={t("mail.ai.group")}>
                  <button
                    type="button"
                    className="tone-chip composer__ai-open"
                    disabled={aiBusy !== null}
                    onClick={() => {
                      setAiError(null);
                      setAiOpen(true);
                    }}
                  >
                    <MailGlyph name="compose" size={16} />
                    {t("mail.ai.open")}
                  </button>
                  {body.trim()
                    ? TONES.map((tone) => (
                        <button
                          key={tone.key}
                          type="button"
                          className="tone-chip"
                          disabled={aiBusy !== null}
                          aria-busy={aiBusy === tone.key || undefined}
                          onClick={() => void askAi(newMailIntent(tone.intent), tone.key)}
                        >
                          {aiBusy === tone.key ? t("reader.tone.working") : t(tone.label)}
                        </button>
                      ))
                    : null}
                  {aiUndo ? (
                    <button
                      type="button"
                      className="tone-chip"
                      disabled={aiBusy !== null}
                      onClick={() => {
                        setSubject(aiUndo.subject);
                        setBody(aiUndo.body);
                        setAiUndo(null);
                      }}
                    >
                      {t("mail.ai.undo")}
                    </button>
                  ) : null}
                </div>
              )}
              {aiUndo && !aiOpen ? <p className="composer__ai-note">{t("mail.ai.note")}</p> : null}
              {aiError ? (
                <p className="reply-form__error" role="alert">
                  <WriteError messageKey={aiError} discards />
                </p>
              ) : null}
            </div>
          ) : null}
          {mode?.kind === "forward" ? (
            <ForwardedCard
              mail={mode.original}
              selected={forwardIds}
              onToggle={(id) =>
                setForwardIds((prev) =>
                  prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
                )
              }
            />
          ) : null}
          {forwarding ? (
            preview.data ? (
              <section aria-label={t("mail.forward.text")}>
                <ForwardedText content={preview.data} />
              </section>
            ) : preview.isError ? (
              <ProblemState kind="error" onRetry={() => void preview.refetch()} compact />
            ) : (
              <SkeletonRows rows={3} />
            )
          ) : null}
          {mode?.kind === "reply" ? (
            <div className="tone-chips" role="group" aria-label={t("reader.tone.label")}>
              {TONES.map((tone) => (
                <button
                  key={tone.key}
                  type="button"
                  className="tone-chip"
                  disabled={rewriting !== null}
                  aria-busy={rewriting === tone.key || undefined}
                  onClick={() => void rewrite(tone)}
                >
                  {rewriting === tone.key ? t("reader.tone.working") : t(tone.label)}
                </button>
              ))}
            </div>
          ) : null}
          {rewriteError ? (
            <p className="reply-form__error" role="alert">
              <WriteError messageKey={rewriteError} discards />
            </p>
          ) : null}
          {touched && (recipients === null || ccList === null || bccList === null) ? (
            <p className="reply-form__error" role="alert">
              {t("mail.compose.badRecipient")}
            </p>
          ) : !oneTo ? (
            // Shown at once: Review stays disabled, so it must say why.
            <p className="reply-form__error" role="alert">
              {t("mail.compose.oneTo")}
            </p>
          ) : total > MAX_RECIPIENTS ? (
            <p className="reply-form__error" role="alert">
              {t("mail.compose.tooMany", { max: MAX_RECIPIENTS })}
            </p>
          ) : null}
        </div>
      </Sheet>
      <Sheet
        open={askDiscard}
        onClose={() => setAskDiscard(false)}
        title={t("mail.compose.discardTitle")}
        width={400}
      >
        <div className="discard-actions">
          {canKeep ? (
            <button
              type="button"
              className="sheet-cta"
              data-autofocus
              onClick={() => {
                keep();
                setAskDiscard(false);
                onClose();
              }}
            >
              {t("mail.compose.keepDraft")}
            </button>
          ) : null}
          <button
            type="button"
            className="button button--quiet discard-actions__delete"
            onClick={() => {
              if (mode) removeDraft(composerDraftKey(mode));
              hapticWarning();
              setAskDiscard(false);
              onClose();
            }}
          >
            {t("mail.compose.deleteDraft")}
          </button>
          <button
            type="button"
            className="button button--quiet"
            onClick={() => setAskDiscard(false)}
          >
            {t("mail.compose.keepWriting")}
          </button>
        </div>
      </Sheet>
      {canAttach ? (
        <DrivePickerSheet
          open={open && driveOpen}
          onClose={() => setDriveOpen(false)}
          current={files}
          onPick={(item) => void pickDrive(item)}
        />
      ) : null}
    </>
  );
}

// ── Confirm + receipt ───────────────────────────────────────────────────────

type SendState =
  | { kind: "confirm" }
  | { kind: "sending" }
  /** The server holds it for the user's send delay (held-send.ts). */
  | { kind: "held"; id: string }
  | { kind: "sent"; hash: string | null; result: SendMailResponse; at: Date }
  | { kind: "failed"; message: MessageKey; unknown: boolean };

export function ConfirmSendSheet({
  mail,
  onClose,
  onEdit,
  onTaken,
  onSent,
  onBack,
  onReturned,
}: {
  mail: OutgoingMail | null;
  onClose: () => void;
  onEdit: () => void;
  /** The server has the mail, sent or held: nothing here may offer to send it again. */
  onTaken?: (mail: OutgoingMail) => void;
  /** It has left. Can come after this sheet, or its screen, is gone. */
  onSent: (mail: OutgoingMail) => void;
  /** Held, and then it did not leave (or nobody can say): keep its text. */
  onBack?: (mail: OutgoingMail) => void;
  /** Taken back after this sheet closed: true when this screen reopened it (else Mail does). */
  onReturned?: (mail: OutgoingMail) => boolean;
}) {
  const { t, intlTag } = useI18n();
  const queryClient = useQueryClient();
  const [state, setState] = useState<SendState>({ kind: "confirm" });
  const sending = useRef(false);
  const heldId = state.kind === "held" ? state.id : null;
  const held = useHeldSend(heldId);
  const seconds = useSecondsLeft(held?.phase === "held" ? held.until : null);
  const onEnd = (end: HeldEnd) => {
    if (end.kind === "cancelled") return onEdit();
    if (end.kind === "sent") {
      hapticSuccess();
      setState({ kind: "sent", hash: shownHash.current, result: end.result, at: new Date() });
      return;
    }
    hapticWarning();
    setState(
      end.kind === "unknown"
        ? { kind: "failed", message: "reader.send.unknown", unknown: true }
        : { kind: "failed", message: "reader.send.failed", unknown: false },
    );
  };
  /** This phone's hash of the mail being sent; null when there is none to compare. */
  const shownHash = useRef<string | null>(null);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  // Closing the sheet, or leaving the screen, hands a held mail to the bar.
  const watching = mail ? heldId : null;
  useEffect(
    () => (watching ? heldSends.watch(watching, (end) => onEndRef.current(end)) : undefined),
    [watching],
  );
  useEffect(() => {
    if (mail) setState({ kind: "confirm" });
  }, [mail]);

  const send = async () => {
    if (!mail || sending.current) return;
    sending.current = true;
    setState({ kind: "sending" });
    const cc = mail.cc ?? [];
    const bcc = mail.bcc ?? [];
    const extras = {
      ...(cc.length > 0 ? { cc } : {}),
      ...(bcc.length > 0 ? { bcc } : {}),
    };
    // Hash exactly what was shown, before anything leaves.
    const forward = mail.kind === "forward" && mail.emailId ? mail.forward : undefined;
    const forwardIds = forward ? (mail.forwardIds ?? []) : [];
    const files = forward ? [] : (mail.files ?? []);
    // POST /compose trims the subject it receives; hash what it will hash.
    const subject = files.length > 0 ? mail.subject.trim() : mail.subject;
    const hash = forward
      ? await forwardPayloadHash({
          gmailId: forward.gmailId,
          to: mail.to,
          note: mail.body,
          ...extras,
          ...(forwardIds.length > 0 ? { attachmentIds: forwardIds } : {}),
        })
      : await sendPayloadHash({
          to: mail.to,
          subject,
          body: mail.body,
          ...extras,
          ...(files.length > 0 ? { attachments: files } : {}),
        });
    // With the text bound (confirmedTextHash) a forward's receipt covers the bytes of its
    // files, which this phone does not have: there is no hash of its own to compare.
    shownHash.current = forward?.content ? null : hash;
    try {
      const { ep } = getServices();
      const answer: SendMailResponse | HeldSendResponse =
        forward && mail.emailId
          ? // The server builds the forwarded text from the stored mail and
            // refuses (409) when its hash of this request is not the one shown.
            await ep.compose.forward(mail.emailId, {
              to: mail.to,
              ...(mail.body.trim() ? { note: mail.body } : {}),
              ...extras,
              ...(forwardIds.length > 0 ? { attachmentIds: forwardIds } : {}),
              confirmedHash: hash,
              ...(forward.content ? { confirmedTextHash: forward.content.textHash } : {}),
              requestId: forwardRequestId(mail.emailId),
            })
          : files.length > 0
            ? // Files go as multipart to /compose; it hashes what arrived and
              // refuses (409) when that is not what this sheet showed.
              await ep.compose.sendWithFiles(
                composeForm({
                  to: mail.to,
                  subject,
                  body: mail.body,
                  cc,
                  bcc,
                  files,
                  confirmedHash: hash,
                  ...(mail.kind === "reply" && mail.emailId
                    ? { inReplyToEmailId: mail.emailId }
                    : { linkedInboxAccountId: sendAccountId(mail.from) }),
                }),
              )
            : mail.kind === "reply" && mail.emailId
              ? cc.length > 0 || bcc.length > 0
                ? // A reply with Cc / Bcc (reply-all) goes through /send: it answers
                  // the mail (inReplyToEmailId: threaded, recorded as a reply) and
                  // leaves from the mail's own account, as /:id/reply does.
                  await ep.compose.send({
                    to: mail.to,
                    subject: mail.subject,
                    body: mail.body,
                    inReplyToEmailId: mail.emailId,
                    ...extras,
                  })
                : await ep.compose.sendReply(mail.emailId, mail.body)
              : await ep.compose.send({
                  to: mail.to,
                  subject: mail.subject,
                  body: mail.body,
                  linkedInboxAccountId: sendAccountId(mail.from),
                  ...extras,
                });
      if (forward && mail.emailId) renewForwardRequest(mail.emailId);
      onTaken?.(mail);
      if (isHeld(answer)) {
        heldSends.hold(
          answer,
          mail,
          { onSent, onBack: onBack ?? (() => {}), reopen: onReturned },
          (end) => onEndRef.current(end),
        );
        setState({ kind: "held", id: answer.outboxId });
        return;
      }
      hapticSuccess();
      setState({ kind: "sent", hash: shownHash.current, result: answer, at: new Date() });
      onSent(mail);
    } catch (err) {
      hapticWarning();
      // The stored mail changed: what the composer shows next is read again.
      if (forward && isApiError(err) && err.status === 409) {
        queryClient.removeQueries({ queryKey: forwardPreviewKey(mail.emailId ?? "") });
      }
      // The server itself cannot say, and the user is told to look in Sent first:
      // sending again is then their own second mail. A lost answer keeps the id.
      if (forward && mail.emailId && isApiError(err) && err.serverCode === "SEND_OUTCOME_UNKNOWN") {
        renewForwardRequest(mail.emailId);
      }
      const failure = sendFailure(err, { kind: mail.kind, accountId: sendAccountId(mail.from) });
      setState({ kind: "failed", ...failure });
    } finally {
      sending.current = false;
    }
  };

  const sent = state.kind === "sent" ? state : null;
  const mismatch =
    sent &&
    mail &&
    sent.result.to &&
    sent.result.to.toLowerCase() !== addressOf(mail.to).toLowerCase();

  return (
    <Sheet
      open={mail !== null}
      onClose={state.kind === "sending" ? () => {} : onClose}
      title={t(
        sent ? "reader.receipt.title" : heldId ? "reader.held.title" : "reader.confirm.title",
      )}
      subtitle={sent ? undefined : t(heldId ? "reader.held.subtitle" : "reader.confirm.subtitle")}
      width={520}
      footer={
        sent ? (
          <button type="button" className="sheet-cta" onClick={onClose}>
            {t("reader.receipt.close")}
          </button>
        ) : heldId ? (
          <>
            {held?.problem ? (
              <p className="reply-form__error" role="alert">
                {t(held.problem === "tooLate" ? "reader.held.tooLate" : "reader.held.cancelFailed")}
              </p>
            ) : null}
            {held?.phase === "held" ? (
              <button
                type="button"
                className="sheet-cta"
                disabled={held.cancelling}
                onClick={() => void heldSends.cancel(heldId)}
              >
                {t(held.cancelling ? "reader.held.cancelling" : "reader.held.undo")}
              </button>
            ) : null}
            <button type="button" className="sheet-cta sheet-cta--quiet" onClick={onClose}>
              {t("reader.held.close")}
            </button>
          </>
        ) : (
          <>
            {state.kind === "failed" ? (
              <p className="reply-form__error" role="alert">
                <WriteError messageKey={state.message} discards />
              </p>
            ) : null}
            <button
              type="button"
              className="sheet-cta"
              disabled={state.kind === "sending" || (state.kind === "failed" && state.unknown)}
              onClick={() => void send()}
            >
              <MailGlyph name="send" size={18} />
              {state.kind === "sending" ? t("reader.confirm.sending") : t("reader.confirm.send")}
            </button>
            <button
              type="button"
              className="sheet-cta sheet-cta--quiet"
              disabled={state.kind === "sending"}
              onClick={onEdit}
            >
              {t("reader.confirm.edit")}
            </button>
          </>
        )
      }
    >
      {mail ? (
        <dl className="send-review" data-sent={sent ? "true" : undefined}>
          {heldId ? (
            <div className="send-review__ok send-review__ok--held">
              <MailGlyph name="send" size={22} strokeWidth={2.2} />
              <span aria-hidden="true">
                {held?.phase === "held"
                  ? t("reader.held.countdown", { count: seconds })
                  : t("reader.confirm.sending")}
              </span>
              {/* Said once, not every second. */}
              <span className="sr-only" role="status">
                {t(held?.phase === "held" ? "reader.held.spoken" : "reader.confirm.sending")}
              </span>
            </div>
          ) : null}
          {sent ? (
            <div className="send-review__ok" role="status">
              <MailGlyph name="done" size={22} strokeWidth={2.2} />
              {t("reader.receipt.sent", {
                time: new Intl.DateTimeFormat(intlTag, {
                  hour: "numeric",
                  minute: "2-digit",
                }).format(sent.at),
              })}
            </div>
          ) : null}
          {mail.from ? (
            <div className="send-review__row">
              <dt>{t("mail.compose.from")}</dt>
              <dd className="send-review__from">
                <SourceBadge inbox={mail.from} size={16} />
                {mail.from.email ?? t("mail.account.primary")}
              </dd>
            </div>
          ) : null}
          <div className="send-review__row">
            <dt>{t("mail.compose.to")}</dt>
            <dd className="selectable">{sent?.result.to ?? mail.to}</dd>
          </div>
          {mail.cc && mail.cc.length > 0 ? (
            <div className="send-review__row">
              <dt>{t("mail.compose.cc")}</dt>
              <dd className="selectable">{mail.cc.join(", ")}</dd>
            </div>
          ) : null}
          {mail.bcc && mail.bcc.length > 0 ? (
            <div className="send-review__row">
              <dt>{t("mail.compose.bcc")}</dt>
              <dd className="selectable">
                {mail.bcc.join(", ")}
                <span className="send-review__note">{t("mail.compose.bccNote")}</span>
              </dd>
            </div>
          ) : null}
          <div className="send-review__row">
            <dt>{t("mail.compose.subject")}</dt>
            <dd className="selectable">{mail.subject}</dd>
          </div>
          {mail.forward ? (
            <>
              {mail.body.trim() ? (
                <div className="send-review__row send-review__row--body">
                  <dt>{t("mail.forward.note")}</dt>
                  <dd className="send-review__body selectable">{mail.body}</dd>
                </div>
              ) : null}
              <div className="send-review__row send-review__row--body">
                <dt>{t("mail.forward.original")}</dt>
                <dd>
                  <ForwardedCard mail={mail.forward} selected={mail.forwardIds ?? []} />
                  {mail.forward.content ? <ForwardedText content={mail.forward.content} /> : null}
                </dd>
              </div>
            </>
          ) : (
            <>
              <div className="send-review__row send-review__row--body">
                <dt>{t("reader.confirm.body")}</dt>
                <dd className="send-review__body selectable">{mail.body}</dd>
              </div>
              {mail.files && mail.files.length > 0 ? (
                <div className="send-review__row">
                  <dt>{t("mail.attach.label")}</dt>
                  <dd>
                    <FileList files={mail.files} />
                  </dd>
                </div>
              ) : null}
            </>
          )}
          {sent ? <ReceiptRow hash={sent.hash} result={sent.result} /> : null}
          {mismatch ? (
            <p className="reply-form__error" role="alert">
              {t("reader.receipt.mismatch")}
            </p>
          ) : null}
        </dl>
      ) : null}
    </Sheet>
  );
}

export const forwardPreviewKey = (emailId: string) => ["mail", "forward", emailId] as const;

/** Exactly the text that leaves under the note, as the server will send it. */
function ForwardedText({ content }: { content: ForwardPreviewResponse }) {
  const { t } = useI18n();
  return (
    <div className="forwarded-text">
      <span className="forwarded-card__note">{t("mail.forward.plain")}</span>
      {content.complete ? null : (
        <span className="forwarded-card__note">{t("mail.forward.partial")}</span>
      )}
      <div className="send-review__body selectable">{content.text}</div>
    </div>
  );
}

/** A message back in the composer: Edit, or taken back before it left. */
export function composerModeOf(m: OutgoingMail): ComposerMode {
  const extra = { cc: m.cc?.join(", "), bcc: m.bcc?.join(", ") };
  const base = { to: m.to, subject: m.subject, body: m.body, from: m.from, ...extra };
  if (m.kind === "forward" && m.emailId && m.forward) {
    return {
      kind: "forward",
      emailId: m.emailId,
      ...base,
      original: m.forward,
      attachmentIds: m.forwardIds ?? [],
    };
  }
  return m.kind === "reply" && m.emailId
    ? { kind: "reply", emailId: m.emailId, ...base, files: m.files }
    : { kind: "new", ...base, files: m.files };
}

/**
 * The mail a forward carries: who sent it, its subject, and its attachments.
 * With `onToggle` (the composer) each file is a checkbox; without it (the
 * confirm sheet) only the files that go are listed. Either way it says how
 * many stay behind.
 */
function ForwardedCard({
  mail,
  selected,
  onToggle,
}: {
  mail: ForwardedMail;
  selected: readonly string[];
  onToggle?: (id: string) => void;
}) {
  const { t, intlTag } = useI18n();
  const files = mail.files ?? [];
  const going = files.filter((f) => selected.includes(f.id));
  const left = Math.max(0, mail.attachments - going.length);
  const shown = onToggle ? files : going;
  return (
    <div className="forwarded-card">
      <span className="forwarded-card__from">{mail.from}</span>
      <span className="forwarded-card__subject">{mail.subject}</span>
      {shown.length > 0 ? (
        <ul className="forwarded-card__files" aria-label={t("mail.attach.label")}>
          {shown.map((f) => (
            <li key={f.id}>
              {onToggle ? (
                <label className="forwarded-card__file">
                  <input
                    type="checkbox"
                    checked={selected.includes(f.id)}
                    onChange={() => onToggle(f.id)}
                  />
                  <span className="attach-chip__name">{f.filename}</span>
                  {f.size !== null ? (
                    <span className="attach-chip__size">{fileSizeLabel(f.size, intlTag)}</span>
                  ) : null}
                </label>
              ) : (
                <span className="forwarded-card__file">
                  <MailGlyph name="paperclip" size={15} />
                  <span className="attach-chip__name">{f.filename}</span>
                  {f.size !== null ? (
                    <span className="attach-chip__size">{fileSizeLabel(f.size, intlTag)}</span>
                  ) : null}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {left > 0 ? (
        <span className="forwarded-card__note">
          {t("mail.forward.attachmentsLeft", { count: left })}
        </span>
      ) : null}
    </div>
  );
}

/** Files picked on the device: name and size, with a remove button in the composer. */
function FileList({
  files,
  onRemove,
}: {
  files: readonly PickedFile[];
  onRemove?: (key: string) => void;
}) {
  const { t, intlTag } = useI18n();
  if (files.length === 0) return null;
  return (
    <ul className="attach-list" aria-label={t("mail.attach.label")}>
      {files.map((f) => (
        <li key={f.key} className="attach-chip">
          <MailGlyph name="paperclip" size={15} />
          <span className="attach-chip__name selectable">{f.name}</span>
          <span className="attach-chip__size">{fileSizeLabel(f.size, intlTag)}</span>
          {onRemove ? (
            <button
              type="button"
              className="attach-chip__remove"
              aria-label={t("mail.attach.remove", { name: f.name })}
              onClick={() => onRemove(f.key)}
            >
              <MailGlyph name="close" size={16} />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const ATTACH_ERROR: Record<AttachRefusal | "read", MessageKey> = {
  type: "mail.attach.type",
  count: "mail.attach.tooManyFiles",
  size: "mail.attach.tooLarge",
  read: "mail.attach.readFailed",
};

/**
 * Which of the original's attachments a forward keeps by default: all of them,
 * in the reader's order, while they fit the server's caps (a size it does not
 * know counts as 0 here; the server checks again).
 */
export function defaultForwardIds(files: readonly ForwardableFile[]): string[] {
  const { accepted } = acceptFiles(
    [],
    files.map((f) => ({ id: f.id, type: "application/octet-stream", size: f.size ?? 0 })),
  );
  return accepted.map((f) => f.id);
}

/** The multipart form POST /compose reads (routes/email-mutations.ts). */
export function composeForm(input: {
  to: string;
  subject: string;
  body: string;
  cc: readonly string[];
  bcc: readonly string[];
  files: readonly PickedFile[];
  confirmedHash: string;
  inReplyToEmailId?: string;
  linkedInboxAccountId?: string | null;
}): FormData {
  const form = new FormData();
  form.append("to", input.to);
  form.append("subject", input.subject);
  form.append("body", input.body);
  if (input.cc.length > 0) form.append("cc", JSON.stringify(input.cc));
  if (input.bcc.length > 0) form.append("bcc", JSON.stringify(input.bcc));
  if (input.inReplyToEmailId) form.append("inReplyToEmailId", input.inReplyToEmailId);
  if (input.linkedInboxAccountId) form.append("linkedInboxAccountId", input.linkedInboxAccountId);
  form.append("confirmedHash", input.confirmedHash);
  // Each file under the name and type that were hashed.
  for (const f of input.files) form.append("files", new Blob([f.blob], { type: f.type }), f.name);
  return form;
}

/**
 * The receipt line: the server's ActionReceipt when it sent one (id +
 * payloadHash of the bytes the provider received), else the hash this device
 * computed from the confirmed bytes — labelled as such either way.
 */
function ReceiptRow({ hash, result }: { hash: string | null; result: SendMailResponse }) {
  const { t } = useI18n();
  const server = result.receipt ?? null;
  const shown = server?.payloadHash ?? hash;
  if (shown === null) return null;
  return (
    <div className="send-review__row">
      <dt>{t("reader.receipt.label")}</dt>
      <dd className="send-review__receipt">
        <span className="send-review__hash selectable" title={shown}>
          {t("reader.receipt.hash", { hash: shown.slice(0, 12) })}
        </span>
        {server ? (
          <span className="send-review__hash selectable">
            {t("reader.receipt.id", { id: server.id })}
          </span>
        ) : null}
        <span className="send-review__source">
          {t(server ? "reader.receipt.source.server" : "reader.receipt.source.device")}
        </span>
        {server && hash !== null && server.payloadHash !== hash ? (
          <span className="reply-form__error" role="alert">
            {t("reader.receipt.hashDiffers", { hash: hash.slice(0, 12) })}
          </span>
        ) : null}
      </dd>
    </div>
  );
}

export function replyTarget(
  email: { from: string; subject: string },
  draft?: ReplyDraftResponse | null,
) {
  return {
    to: draft?.to ?? addressOf(email.from),
    subject: draft?.subject ?? replySubject(email.subject),
  };
}

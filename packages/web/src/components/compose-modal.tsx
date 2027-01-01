"use client";

import type { InboxesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { type ChangeEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { API_BASE, apiFetch, getStoredAuthToken } from "../lib/api";
import { isEntitlementResponse } from "../lib/entitlement";
import { focusFirst } from "../lib/focus-first";
import { useT } from "../lib/i18n";
import { isPlainEscape } from "../lib/modal-stack";
import type { SendRefusal } from "../lib/own-send";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { useOwnSend } from "../lib/use-own-send";
import {
  isAnswerLost,
  isOffline,
  isRestartingCode,
  restartingMessage,
  sendFailure,
} from "../lib/write-failure";
import { trackWrite } from "../lib/writes-in-flight";
import { useConfirm } from "./confirm-dialog";
import {
  forgetComposeDraft,
  hasContent,
  keepComposeDraft,
  markComposeDraftSending,
  openComposeDraft,
} from "./mail/compose-draft-store";
import { fileRefusalKey, MAX_MAIL_FILES, MAX_MAIL_FILES_BYTES } from "./mail/compose-limits";
import { FromPicker } from "./mail/from-picker";
import { accountChips, dialogFrom, fromOptions, noSenderKey } from "./mail/mail-v3-model";
import { SendWaiting } from "./mail/send-waiting";
import { ProFeatureNotice } from "./pro-feature-notice";
import { useToast } from "./toast";
import ErrorAlert from "./ui/error-alert";
import { OverlayPortal } from "./ui/overlay-portal";

// Mirror the server caps (packages/api/src/routes/email-mutations.ts) so the
// user gets an instant client-side warning instead of a round-trip rejection.
const INBOXES_STALE_MS = 5 * 60 * 1000;

interface ComposeModalProps {
  open: boolean;
  onClose: () => void;
  /** The account the list is scoped to ("all", "primary" or a linked id): the default From. */
  facet: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const fieldClass =
  "w-full rounded-control border border-line bg-surface-panel/80 px-3 py-2 pointer-coarse:min-h-11 text-role-body text-ink outline-none transition duration-150 ease-out placeholder:text-ink-dim focus:border-accent/50 focus:bg-surface-panel focus:ring-2 focus:ring-accent/15 disabled:opacity-60";

export function ComposeModal({ open, onClose, facet }: ComposeModalProps) {
  if (!open) return null;
  return <ComposeDialog onClose={onClose} facet={facet} />;
}

function ComposeDialog({ onClose, facet }: Pick<ComposeModalProps, "onClose" | "facet">) {
  const { toast } = useToast();
  const { t } = useT();
  const { confirm } = useConfirm();
  const [{ id: draftId, draft: initial }] = useState(openComposeDraft);
  const inboxes = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: INBOXES_STALE_MS,
  });
  const options = useMemo(
    () => fromOptions(accountChips(inboxes.data?.inboxes ?? [])),
    [inboxes.data],
  );
  const [picked, setPicked] = useState(initial.from);
  const from = dialogFrom(options, { picked, facet });
  const [to, setTo] = useState(initial.to);
  const [subject, setSubject] = useState(initial.subject);
  const [body, setBody] = useState(initial.body);
  const [files, setFiles] = useState<File[]>(initial.files);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Who may not send is told so before they write; a refused send (403
  // ENTITLEMENT_REQUIRED) says it next to the button instead.
  const ownSend = useOwnSend();
  const [proGated, setProGated] = useState(false);
  const toldFirst = !ownSend.allowed && !proGated;
  const toInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    keepComposeDraft(draftId, { from, to, subject, body, files });
  }, [draftId, from, to, subject, body, files]);

  // The page can be left while its own request is still running.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Closing keeps the mail for the next compose (compose-draft-store.ts).
  const close = () => {
    if (hasContent({ from, to, subject, body, files })) toast(t("compose.toast.kept"), "info");
    onClose();
  };

  // Cancel is the way to throw a mail away, so it asks when there is one.
  const discard = async () => {
    if (hasContent({ from, to, subject, body, files })) {
      const confirmed = await confirm({
        title: t("compose.discard.title"),
        message: t("compose.discard.message"),
        confirmLabel: t("compose.discard.confirm"),
        dismissLabel: t("compose.discard.keep"),
        danger: true,
      });
      if (!confirmed) return;
    }
    forgetComposeDraft(draftId);
    onClose();
  };

  // Read sending/close inside the keydown handler via refs so the focus effect
  // can run once per open. Keying it on `sending` too would re-run the effect
  // mid-send, firing its cleanup (focus-restore) and yanking focus out of the
  // modal while a send is in flight.
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const closeRef = useRef(close);
  closeRef.current = close;

  // Focus the first field on open, TRAP Tab within the dialog (WCAG 2.1.2 /
  // 2.4.3 — focus must not leak to the page behind the modal), and RESTORE focus
  // to the trigger on close. Escape dismisses, but never mid-send so a stray
  // keypress can't abandon a request the server may already be running.
  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => focusFirst(toInputRef.current), 0);
    const onKey = (event: KeyboardEvent) => {
      if (isPlainEscape(event)) {
        if (!sendingRef.current) closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = getFocusableElements(dialogRef.current);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      previousFocusRef.current?.focus();
    };
  }, []);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const overSize = totalBytes > MAX_MAIL_FILES_BYTES;
  const tooMany = files.length > MAX_MAIL_FILES;

  const addFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    setError(null);
    setFiles((prev) => {
      const merged = [...prev];
      for (const file of incoming) {
        // De-dup by name+size so re-picking the same file doesn't double it.
        if (!merged.some((m) => m.name === file.name && m.size === file.size)) {
          merged.push(file);
        }
      }
      // Keep one past the cap so the "too many" warning renders instead of
      // silently dropping a file the user just chose.
      return merged.slice(0, MAX_MAIL_FILES + 1);
    });
  };

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    // Copied first: clearing the input below empties its live FileList.
    addFiles(Array.from(event.target.files ?? []));
    // Reset so selecting the same file again still fires onChange.
    event.target.value = "";
  };

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  // With one account there is nothing to choose, and the server says what is wrong.
  const choosesFrom = options.length > 1;
  const fromOption = options.find((option) => option.value === from);
  const noSender = noSenderKey(inboxes.data?.inboxes);
  const fromUsable =
    !noSender && (!choosesFrom || (fromOption !== undefined && !fromOption.disabled));
  const canSend =
    to.trim().length > 0 &&
    subject.trim().length > 0 &&
    body.trim().length > 0 &&
    !overSize &&
    !tooMany &&
    fromUsable &&
    !sending;

  const send = async () => {
    if (!canSend) return;
    const confirmed = await confirm({
      title: t("chat.action.send.title"),
      message: [
        ...(choosesFrom && fromOption
          ? [`${t("mailV3.from.label")}: ${fromOption.email ?? fromOption.label}`]
          : []),
        `${t("chat.action.send.to")}: ${to.trim()}`,
        `${t("chat.action.send.subject")}: ${subject.trim()}`,
        ...(files.length > 0
          ? [
              t("compose.confirm.attachments", {
                count: String(files.length),
                size: formatBytes(totalBytes),
              }),
            ]
          : []),
      ].join("\n"),
      confirmLabel: t("chat.action.send.approve"),
    });
    if (!confirmed) return;

    setSending(true);
    setError(null);
    setProGated(false);
    markComposeDraftSending(draftId, true);
    const failed = (message: string) => {
      markComposeDraftSending(draftId, false);
      setSending(false);
      setError(message);
      if (!mounted.current) toast(message, "error");
    };
    const offline = isOffline();
    try {
      const form = new FormData();
      form.append("to", to.trim());
      form.append("subject", subject.trim());
      form.append("body", body);
      if (from) form.append("linkedInboxAccountId", from);
      for (const file of files) form.append("files", file);

      // Raw fetch (not apiFetch): apiFetch forces Content-Type: application/json,
      // which would corrupt the multipart boundary. Let the browser set it.
      const token = getStoredAuthToken();
      const res = await trackWrite(
        fetch(`${API_BASE}/api/email/compose`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        }),
      );

      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as
          | (SendRefusal & { error?: string; code?: string })
          | null;
        // Expected for a FREE user, not a fault: no Sentry event.
        if (isEntitlementResponse(res.status, payload)) {
          markComposeDraftSending(draftId, false);
          setProGated(true);
          setSending(false);
          if (!mounted.current) toast(t("compose.toast.kept"), "info");
          return;
        }
        const refusal = fileRefusalKey(payload?.code);
        const said = refusal ? t(refusal) : ownSend.refusalText(payload);
        if (said) {
          failed(said);
          return;
        }
        const message =
          (isRestartingCode(payload?.code) && restartingMessage()) ||
          (payload?.code === "SENDER_NOT_CONNECTED" && t("mailV3.from.googleOff")) ||
          (isAnswerLost(res.status) && t("chat.action.sendUnknown")) ||
          (payload && typeof payload.error === "string" && payload.error) ||
          t("compose.error.sendFailed", { status: String(res.status) });
        // Emit a client signal too — a server-side outage is invisible here
        // when the API's own Sentry DSN is unset (the local/dev default).
        captureClientError(new Error(`compose HTTP ${res.status}: ${message}`), {
          context: "compose.send.http-error",
        });
        failed(message);
        return;
      }

      toast(
        files.length > 0
          ? t("compose.toast.sentWithFiles", { count: String(files.length) })
          : t("compose.toast.sent"),
      );
      forgetComposeDraft(draftId);
      if (mounted.current) onClose();
    } catch (err) {
      captureClientError(err, { context: "compose.send" });
      failed(sendFailure(err, t("compose.error.network"), offline));
    }
  };

  return (
    <OverlayPortal>
      <div
        data-overlay
        className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/40 px-4 py-6 backdrop-blur-[2px] transition-opacity duration-150 ease-strong starting:opacity-0 motion-reduce:transition-none"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !sending) close();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="panel-elevated flex max-h-[88vh] w-full max-w-xl origin-center flex-col overflow-hidden rounded-sheet border border-line/70 bg-surface-panel transition duration-150 ease-strong starting:scale-[0.97] starting:opacity-0 motion-reduce:transition-none"
        >
          <div className="flex items-center justify-between border-b border-line-soft px-5 py-4">
            <h2 id={titleId} className="text-role-title tracking-[-0.01em] text-ink">
              {t("compose.title")}
            </h2>
            <button
              type="button"
              onClick={close}
              disabled={sending}
              aria-label={t("common.close")}
              className="ease-strong flex h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 items-center justify-center rounded-control text-ink-dim transition duration-150 hover:bg-surface-hover hover:text-ink-soft active:scale-[0.97] disabled:opacity-50"
            >
              ✕
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
            {toldFirst && <ProFeatureNotice id={`${titleId}-plan`} messageKey="ownSend.pro" />}
            {(choosesFrom || noSender) && (
              <FromPicker
                options={options}
                none={noSender ? t(noSender) : undefined}
                value={from}
                onChange={setPicked}
                disabled={sending}
              />
            )}
            {!fromUsable && !noSender && (
              <p className="m-0 text-role-caption text-state-danger-ink">
                {t("mailV3.from.reconnect")}
              </p>
            )}
            <div>
              <label htmlFor="compose-to" className="sr-only">
                {t("compose.recipient")}
              </label>
              <input
                id="compose-to"
                ref={toInputRef}
                type="email"
                aria-describedby={toldFirst ? `${titleId}-plan` : undefined}
                inputMode="email"
                autoComplete="email"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                placeholder={t("compose.to")}
                disabled={sending}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="compose-subject" className="sr-only">
                {t("emailDetail.replyDraft.subjectLabel")}
              </label>
              <input
                id="compose-subject"
                type="text"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder={t("emailDetail.replyDraft.subjectLabel")}
                disabled={sending}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="compose-body" className="sr-only">
                {t("compose.message")}
              </label>
              <textarea
                id="compose-body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder={t("compose.messagePlaceholder")}
                rows={8}
                disabled={sending}
                className={`${fieldClass} resize-y leading-6`}
              />
            </div>

            {files.length > 0 && (
              <ul className="space-y-1.5">
                {files.map((file, index) => (
                  <li
                    key={`${file.name}-${file.size}`}
                    className="flex items-center justify-between gap-2 rounded-control border border-line bg-surface-raised px-3 py-2 text-role-caption"
                  >
                    <span className="min-w-0 flex-1 truncate text-ink" title={file.name}>
                      📎 {file.name}
                    </span>
                    <span className="shrink-0 text-ink-dim">{formatBytes(file.size)}</span>
                    <button
                      type="button"
                      onClick={() => removeFile(index)}
                      disabled={sending}
                      aria-label={t("compose.removeFile", { name: file.name })}
                      className="shrink-0 rounded px-1 text-ink-dim transition hover:text-state-danger-ink disabled:opacity-50"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {tooMany && (
              <p className="text-role-caption text-state-danger-ink">
                {t("compose.tooMany", { count: String(MAX_MAIL_FILES) })}
              </p>
            )}
            {overSize && (
              <p className="text-role-caption text-state-danger-ink">
                {t("compose.overSize", {
                  size: formatBytes(totalBytes),
                  limit: formatBytes(MAX_MAIL_FILES_BYTES),
                })}
              </p>
            )}
            {error && <ErrorAlert title={ownSend.headingFor(error)}>{error}</ErrorAlert>}
            {proGated && <ProFeatureNotice messageKey="ownSend.pro" />}
          </div>

          <SendWaiting sending={sending} className="px-5 pb-3" />
          <div className="flex items-center justify-between gap-3 border-t border-line-soft px-5 py-4">
            <input ref={fileInputRef} type="file" multiple hidden onChange={onFileInputChange} />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending}
              className="ease-strong inline-flex min-h-11 items-center rounded-control border border-line bg-surface-panel/70 px-3 text-role-caption font-medium text-ink-mid shadow-[0_1px_1px_rgba(15,23,42,0.04)] transition duration-150 hover:bg-surface-panel hover:text-ink active:scale-[0.97] disabled:opacity-50"
            >
              📎 {t("compose.attach")}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void discard()}
                disabled={sending}
                className="ease-strong inline-flex min-h-11 items-center rounded-control px-4 text-role-label text-ink-mid transition duration-150 hover:text-ink active:scale-[0.97] disabled:opacity-50"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={send}
                disabled={!canSend}
                className="glow-primary ease-strong inline-flex min-h-11 items-center rounded-control bg-accent-solid px-4 text-role-label text-accent-solid-ink transition duration-150 hover:bg-accent-solid-hover active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {sending ? t("compose.sending") : t("chat.send")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
}

function getFocusableElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      [
        "a[href]",
        "button:not([disabled])",
        "textarea:not([disabled])",
        "input:not([disabled])",
        "select:not([disabled])",
        '[tabindex]:not([tabindex="-1"])',
      ].join(","),
    ),
  ).filter((element) => !element.hasAttribute("disabled") && element.offsetParent !== null);
}

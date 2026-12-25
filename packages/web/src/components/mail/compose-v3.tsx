"use client";

/**
 * New mail, v3 (MAIL_V3, mail.md §7.4): a docked card at the bottom right on
 * the web (a sheet on a phone) with **From** · To · Subject · Body · Attach ·
 * Send. From is every connected account by its label (from-picker.tsx), the
 * default being the account the list is scoped to, then the last one used,
 * then the primary (MD-5); it is sent as `linkedInboxAccountId` on POST
 * /api/email/compose (A1), so a linked inbox's mail leaves from that inbox.
 *
 * Send is ⌘/Ctrl+Enter or the button. When the API holds the mail (HTTP 202,
 * undo send, MD-6) the card closes and the undo-send toast takes over; Undo
 * puts the same mail back in this card. A send the API does not hold (the
 * user set the delay to 0) is gone at once, as before. The receipt is written
 * server-side at the real send (the deterministic floor), never here.
 *
 * Non-modal (aria-modal false): the list stays usable beside it, as a docked
 * compose is. Escape closes it when nothing is being sent, and an unsent mail
 * is kept for the next open (compose-draft-store.ts); Cancel discards it,
 * after asking. Focus goes to To on open and back to the opener on close.
 */

import type { InboxesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { type ChangeEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { apiErrorField, isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { isPlainEscape } from "../../lib/modal-stack";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { serverErrorMessage } from "../../lib/server-error";
import { useConfirm } from "../confirm-dialog";
import { ProFeatureNotice } from "../pro-feature-notice";
import { useToast } from "../toast";
import Button from "../ui/button";
import ErrorAlert from "../ui/error-alert";
import { OverlayPortal } from "../ui/overlay-portal";
import {
  type ComposeDraft,
  forgetComposeDraft,
  hasContent,
  keepComposeDraft,
  markComposeDraftSending,
  openComposeDraft,
} from "./compose-draft-store";
import { fileRefusalKey, MAX_MAIL_FILES, MAX_MAIL_FILES_BYTES } from "./compose-limits";
import { FromPicker } from "./from-picker";
import { holdSend } from "./held-send-store";
import {
  accountChips,
  defaultFrom,
  fromOptions,
  isHeldSend,
  LAST_FROM_STORAGE_KEY,
} from "./mail-v3-model";

const INBOXES_STALE_MS = 5 * 60 * 1000;

interface ComposeV3Props {
  open: boolean;
  onClose: () => void;
  /** The list's account facet ("all", "primary" or a linked id): the default From. */
  facet: string | null;
  /** Undo send took a mail back and kept it: open a fresh card, which shows it. */
  onRestore: () => void;
}

const FIELD =
  "focus-ring w-full rounded-control border border-hairline-control bg-surface-panel px-3 py-2 text-role-body text-ink placeholder:text-ink-3 pointer-coarse:min-h-11 pointer-coarse:text-field disabled:opacity-60";

function readLastFrom(): string | null {
  try {
    return window.localStorage.getItem(LAST_FROM_STORAGE_KEY);
  } catch {
    return null;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ComposeV3(props: ComposeV3Props) {
  if (!props.open) return null;
  return <ComposeCard {...props} />;
}

function ComposeCard({ onClose, facet, onRestore }: ComposeV3Props) {
  const { t } = useT();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const titleId = useId();
  const inboxes = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
    staleTime: INBOXES_STALE_MS,
  });
  const options = useMemo(
    () => fromOptions(accountChips(inboxes.data?.inboxes ?? [])),
    [inboxes.data],
  );
  const [{ id: draftId, draft: initial }] = useState(openComposeDraft);
  const [from, setFrom] = useState<string | null>(initial.from);
  const [to, setTo] = useState(initial.to);
  const [subject, setSubject] = useState(initial.subject);
  const [body, setBody] = useState(initial.body);
  const [files, setFiles] = useState<File[]>(initial.files);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proGated, setProGated] = useState(false);
  const toRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    keepComposeDraft(draftId, { from, to, subject, body, files });
  }, [draftId, from, to, subject, body, files]);

  // An undone send can replace this card while its own request is still running.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The default From, once the accounts are known (and only if none is set).
  useEffect(() => {
    if (from !== null || options.length === 0) return;
    setFrom(defaultFrom(options, { facet, lastUsed: readLastFrom() }));
  }, [from, options, facet]);

  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => toRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      opener.current?.focus();
    };
  }, []);

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const tooMany = files.length > MAX_MAIL_FILES;
  const overSize = totalBytes > MAX_MAIL_FILES_BYTES;
  const fromUsable = options.length === 0 || options.some((o) => o.value === from && !o.disabled);
  const canSend =
    to.trim() !== "" &&
    subject.trim() !== "" &&
    body.trim() !== "" &&
    !tooMany &&
    !overSize &&
    fromUsable &&
    !sending;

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

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    setProGated(false);
    const draft: ComposeDraft = { from, to, subject, body, files };
    markComposeDraftSending(draftId, true);
    try {
      const form = new FormData();
      form.append("to", to.trim());
      form.append("subject", subject.trim());
      form.append("body", body);
      if (from) form.append("linkedInboxAccountId", from);
      for (const file of files) form.append("files", file);
      const result = await apiFetch<unknown>("/api/email/compose", { method: "POST", body: form });
      forgetComposeDraft(draftId);
      try {
        if (from) window.localStorage.setItem(LAST_FROM_STORAGE_KEY, from);
      } catch {
        // Storage blocked: the next mail just starts from the facet / primary.
      }
      if (isHeldSend(result)) {
        holdSend(result, {
          subject: subject.trim(),
          restore: () => {
            keepComposeDraft(draftId, draft);
            onRestore();
          },
        });
      } else {
        toast(
          files.length > 0
            ? t("compose.toast.sentWithFiles", { count: String(files.length) })
            : t("compose.toast.sent"),
          "success",
        );
      }
      if (mounted.current) onClose();
    } catch (err) {
      markComposeDraftSending(draftId, false);
      setSending(false);
      if (isEntitlementRefusal(err)) {
        setProGated(true);
        if (!mounted.current) toast(t("compose.toast.kept"), "info");
        return;
      }
      const refusal = fileRefusalKey(apiErrorField(err, "code"));
      // Waiting for a turn is no fault: no Sentry event.
      if (!refusal) captureClientError(err, { scope: "email.v3.compose" });
      const message = refusal ? t(refusal) : serverErrorMessage(err, t("compose.error.network"));
      setError(message);
      if (!mounted.current) toast(message, "error");
    }
  };

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    // Copied first: clearing the input empties its live FileList.
    const incoming = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (incoming.length === 0) return;
    setFiles((prev) => {
      const merged = [...prev];
      for (const file of incoming) {
        if (!merged.some((m) => m.name === file.name && m.size === file.size)) merged.push(file);
      }
      return merged.slice(0, MAX_MAIL_FILES + 1);
    });
  };

  return (
    <OverlayPortal>
      <div
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        data-testid="compose-v3"
        data-docked-compose=""
        onKeyDown={(event) => {
          if (isPlainEscape(event.nativeEvent) && !sending) {
            event.stopPropagation();
            close();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
        }}
        className="fixed inset-x-0 bottom-0 z-[105] flex max-h-[88dvh] flex-col overflow-hidden rounded-t-sheet border border-hairline-control bg-surface-panel shadow-sheet rail:inset-x-auto rail:right-6 rail:bottom-6 rail:h-[520px] rail:w-[560px] rail:max-w-[calc(100vw-3rem)] rail:rounded-sheet forced-colors:border-[CanvasText]"
      >
        <div className="flex items-center justify-between gap-2 border-b border-hairline py-1 pl-4 pr-1">
          <h2 id={titleId} className="m-0 text-role-head text-ink">
            {t("compose.title")}
          </h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("common.close")}
            onClick={close}
            disabled={sending}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <path d="m4 4 8 8M12 4l-8 8" />
            </svg>
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3">
          <FromPicker options={options} value={from} onChange={setFrom} disabled={sending} />
          <label className="sr-only" htmlFor={`${titleId}-to`}>
            {t("compose.recipient")}
          </label>
          <input
            id={`${titleId}-to`}
            ref={toRef}
            type="email"
            inputMode="email"
            autoComplete="email"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            placeholder={t("compose.to")}
            disabled={sending}
            className={FIELD}
          />
          <label className="sr-only" htmlFor={`${titleId}-subject`}>
            {t("emailDetail.replyDraft.subjectLabel")}
          </label>
          <input
            id={`${titleId}-subject`}
            type="text"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder={t("emailDetail.replyDraft.subjectLabel")}
            disabled={sending}
            className={FIELD}
          />
          <label className="sr-only" htmlFor={`${titleId}-body`}>
            {t("compose.message")}
          </label>
          <textarea
            id={`${titleId}-body`}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={t("compose.messagePlaceholder")}
            disabled={sending}
            rows={8}
            className={`${FIELD} min-h-32 flex-1 resize-none leading-6`}
          />
          {files.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {files.map((file, index) => (
                <li
                  key={`${file.name}-${file.size}`}
                  className="flex items-center gap-2 rounded-control border border-hairline-control px-3 py-1 text-role-caption"
                >
                  <span className="min-w-0 flex-1 truncate text-ink" title={file.name}>
                    {file.name}
                  </span>
                  <span className="shrink-0 text-ink-3">{formatBytes(file.size)}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={sending}
                    aria-label={t("compose.removeFile", { name: file.name })}
                    onClick={() => setFiles((prev) => prev.filter((_, i) => i !== index))}
                  >
                    ✕
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {tooMany && (
            <p className="m-0 text-role-caption text-state-danger-ink">
              {t("compose.tooMany", { count: String(MAX_MAIL_FILES) })}
            </p>
          )}
          {overSize && (
            <p className="m-0 text-role-caption text-state-danger-ink">
              {t("compose.overSize", {
                size: formatBytes(totalBytes),
                limit: formatBytes(MAX_MAIL_FILES_BYTES),
              })}
            </p>
          )}
          {!fromUsable && (
            <p className="m-0 text-role-caption text-state-danger-ink">
              {t("mailV3.from.reconnect")}
            </p>
          )}
          {error && <ErrorAlert>{error}</ErrorAlert>}
          {proGated && <ProFeatureNotice />}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-hairline px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <input ref={fileRef} type="file" multiple hidden onChange={addFiles} />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => fileRef.current?.click()}
            disabled={sending}
          >
            {t("compose.attach")}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => void discard()} disabled={sending}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void send()}
              disabled={!canSend}
              loading={sending}
              title={t("mailV3.compose.sendHint")}
            >
              {sending ? t("compose.sending") : t("chat.send")}
            </Button>
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
}

export default ComposeV3;

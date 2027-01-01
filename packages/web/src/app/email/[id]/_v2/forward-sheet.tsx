"use client";

/**
 * Forward (COMPOSE_V2, offered only when the mail's `canForward` is true). A panel
 * on the right from 768px, a bottom sheet on a phone.
 *
 * What is on screen is what leaves: the server's own text of the mail is loaded
 * and shown (GET /api/email/:id/forward), its hash goes back with the send, and a
 * mail that changed meanwhile is refused and shown again. Every attachment is
 * ticked at first; one that cannot be read stops the send with a sentence.
 *
 * A held forward (202, undo send) is handed to the undo-send toast like a reply;
 * Undo, or a refusal by the mailbox, brings the sheet back with its text.
 * Closing keeps the text for this mail (forward-draft-store.ts); Cancel drops it.
 */

import type { ForwardPreviewResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useConfirm } from "../../../../components/confirm-dialog";
import {
  type ForwardDraft,
  forgetForwardDraft,
  forwardDraft,
  forwardRequestId,
  keepForwardDraft,
  renewForwardRequest,
  restoreForwardDraft,
} from "../../../../components/mail/forward-draft-store";
import { holdSend } from "../../../../components/mail/held-send-store";
import { isHeldSend } from "../../../../components/mail/mail-v3-model";
import { SendWaiting } from "../../../../components/mail/send-waiting";
import { ProFeatureNotice } from "../../../../components/pro-feature-notice";
import { useToast } from "../../../../components/toast";
import Button from "../../../../components/ui/button";
import { Checkbox } from "../../../../components/ui/checkbox";
import ErrorAlert from "../../../../components/ui/error-alert";
import { Sheet } from "../../../../components/ui/sheet";
import { Skeleton, SkeletonGroup } from "../../../../components/ui/skeleton";
import { apiFetch } from "../../../../lib/api";
import { useAuth } from "../../../../lib/auth";
import { apiErrorField, isEntitlementRefusal } from "../../../../lib/entitlement";
import { useT } from "../../../../lib/i18n";
import { sendRefusalOf } from "../../../../lib/own-send";
import { queryKeys } from "../../../../lib/query-keys";
import { captureClientError } from "../../../../lib/sentry";
import { settleUnsent } from "../../../../lib/unsent-mail";
import { useOwnSend } from "../../../../lib/use-own-send";
import { useVisualViewport } from "../../../../lib/use-visual-viewport";
import { formatBytes } from "../atoms";
import type { EmailDetail } from "../types";
import {
  badAddress,
  filesProblem,
  forwardErrorKey,
  forwardRequest,
  MAX_FORWARD_BYTES,
  MAX_FORWARD_FILES,
  MAX_FORWARD_NOTE,
  pickedFiles,
  splitAddresses,
} from "./forward-model";

const FIELD =
  "focus-ring w-full rounded-control border border-hairline-control bg-surface-panel px-3 py-2 text-role-body text-ink pointer-coarse:min-h-11 pointer-coarse:text-field disabled:opacity-60";

interface ForwardSheetProps {
  email: EmailDetail;
  /** The inbox the mail arrived in, and so the one the forward leaves from. */
  from: string | null;
  open: boolean;
  onClose: () => void;
}

export function ForwardSheet({ email, from, open, onClose }: ForwardSheetProps) {
  const { t } = useT();
  const visible = useVisualViewport(open);
  const [sending, setSending] = useState(false);
  const toRef = useRef<HTMLInputElement>(null);
  return (
    <Sheet
      open={open}
      onClose={() => {
        if (!sending) onClose();
      }}
      closeUnavailable={sending}
      title={t("keys.forward")}
      description={from ? t("forward.from", { account: from }) : undefined}
      closeLabel={t("common.close")}
      handle
      initialFocusRef={toRef}
      // On a phone the keyboard covers the sheet's bottom edge, where Send is.
      panelStyle={
        visible?.bottomInset
          ? { bottom: visible.bottomInset, maxHeight: visible.height }
          : undefined
      }
    >
      <ForwardForm
        email={email}
        toRef={toRef}
        sending={sending}
        onSending={setSending}
        onClose={onClose}
      />
    </Sheet>
  );
}

interface ForwardFormProps {
  email: EmailDetail;
  toRef: React.RefObject<HTMLInputElement | null>;
  sending: boolean;
  onSending: (sending: boolean) => void;
  onClose: () => void;
}

/** Mounted with the open sheet, so it starts from the kept text each time. */
function ForwardForm({ email, toRef, sending, onSending, onClose }: ForwardFormProps) {
  const { t } = useT();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const ids = useId();
  const userId = useAuth().user?.id;
  const [draft, setDraft] = useState<ForwardDraft>(() => forwardDraft(email.id));
  const [error, setError] = useState<string | null>(null);
  const ownSend = useOwnSend();
  const [proGated, setProGated] = useState(false);
  // Before they write; a refused send says it next to the button instead.
  const toldFirst = !ownSend.allowed && !proGated;
  const preview = useQuery({
    queryKey: queryKeys.email.forward(email.id),
    queryFn: () => apiFetch<ForwardPreviewResponse>(forwardPath(email.id)),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const change = (part: Partial<ForwardDraft>) => {
    const next = { ...draft, ...part };
    setDraft(next);
    keepForwardDraft(email.id, next);
  };

  const files = email.attachments ?? [];
  const picked = pickedFiles(files, draft);
  const problem = filesProblem(picked);
  const shown = preview.isFetching ? undefined : preview.data;
  const canSend =
    splitAddresses(draft.to).length > 0 && shown !== undefined && problem === null && !sending;

  const send = async () => {
    if (!canSend || !shown) return;
    const bad = badAddress(draft);
    if (bad) {
      setError(t("forward.badAddress", { address: bad }));
      return;
    }
    onSending(true);
    setError(null);
    setProGated(false);
    try {
      const result = await apiFetch<unknown>(forwardPath(email.id), {
        method: "POST",
        body: JSON.stringify(
          forwardRequest(draft, files, shown.textHash, forwardRequestId(email.id)),
        ),
      });
      forgetForwardDraft(email.id);
      settleUnsent(userId, draft.unsentId);
      if (isHeldSend(result)) {
        holdSend(result, {
          subject: shown.subject,
          restore: (unsentId) =>
            restoreForwardDraft(email.id, { ...draft, unsentId, refused: true }),
        });
      } else {
        toast(t("forward.sent"), "success");
      }
      onClose();
    } catch (err) {
      if (isEntitlementRefusal(err)) {
        setProGated(true);
        return;
      }
      const full = ownSend.refusalText(sendRefusalOf(err));
      if (full) {
        setError(full);
        return;
      }
      captureClientError(err, { scope: "email.v2.forward", id: email.id });
      const key = forwardErrorKey(err);
      setError(
        t(key, {
          limit: formatBytes(MAX_FORWARD_BYTES),
          file: apiErrorField(err, "file") ?? "",
        }),
      );
      // The text on screen is no longer the mail's: show the new one before another try.
      if (key === "forward.error.changed") void preview.refetch();
      // Told to look in Sent first: the next Send is the user's own second mail.
      if (key === "chat.action.sendUnknown") renewForwardRequest(email.id);
    } finally {
      onSending(false);
    }
  };

  // Closing keeps the text; Cancel throws it away, so it asks when there is some.
  const discard = async () => {
    if (draft.to.trim() || draft.cc.trim() || draft.note.trim()) {
      const confirmed = await confirm({
        title: t("compose.discard.title"),
        message: t("forward.discard"),
        confirmLabel: t("compose.discard.confirm"),
        dismissLabel: t("compose.discard.keep"),
        danger: true,
      });
      if (!confirmed) return;
    }
    forgetForwardDraft(email.id);
    settleUnsent(userId, draft.unsentId);
    onClose();
  };

  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || proGated) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error, proGated]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl/⌘+Enter sends from any field, as in compose
    <div
      className="flex flex-col gap-3"
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        void send();
      }}
    >
      {draft.refused && draft.unsentId && (
        <p role="alert" className="m-0 text-role-body font-medium text-ink">
          {t("unsent.here")}
        </p>
      )}
      {toldFirst && <ProFeatureNotice id={`${ids}-plan`} messageKey="ownSend.pro" />}
      <Field id={`${ids}-to`} label={t("compose.to")}>
        <input
          id={`${ids}-to`}
          ref={toRef}
          type="text"
          aria-describedby={toldFirst ? `${ids}-plan` : undefined}
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          value={draft.to}
          onChange={(event) => change({ to: event.target.value })}
          disabled={sending}
          className={FIELD}
        />
      </Field>
      <Field id={`${ids}-cc`} label={t("forward.cc")}>
        <input
          id={`${ids}-cc`}
          type="text"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={draft.cc}
          onChange={(event) => change({ cc: event.target.value })}
          disabled={sending}
          className={FIELD}
        />
      </Field>
      <Field id={`${ids}-note`} label={t("forward.note")}>
        <textarea
          id={`${ids}-note`}
          value={draft.note}
          maxLength={MAX_FORWARD_NOTE}
          onChange={(event) => change({ note: event.target.value })}
          disabled={sending}
          rows={4}
          className={`${FIELD} resize-y leading-6`}
        />
      </Field>

      {files.length > 0 && (
        <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" disabled={sending}>
          <legend className="mb-1 flex w-full flex-wrap justify-between gap-2 p-0 text-role-label text-ink-2">
            <span>{t("forward.files")}</span>
            <span className="text-role-caption text-ink-3">
              {t("forward.filesPicked", {
                count: String(picked.length),
                total: String(files.length),
              })}
            </span>
          </legend>
          {files.map((file) => (
            <Checkbox
              key={file.id}
              checked={!draft.leftOut.includes(file.id)}
              onCheckedChange={(checked) =>
                change({
                  leftOut: checked
                    ? draft.leftOut.filter((left) => left !== file.id)
                    : [...draft.leftOut, file.id],
                })
              }
              label={file.filename}
              description={file.size ? formatBytes(file.size) : undefined}
              className="[overflow-wrap:anywhere]"
            />
          ))}
          {problem && (
            <p role="alert" className="m-0 text-role-caption text-state-danger-ink">
              {problem === "tooMany"
                ? t("compose.tooMany", { count: String(MAX_FORWARD_FILES) })
                : t("compose.overSize", {
                    size: formatBytes(picked.reduce((sum, file) => sum + (file.size ?? 0), 0)),
                    limit: formatBytes(MAX_FORWARD_BYTES),
                  })}
            </p>
          )}
        </fieldset>
      )}

      <section aria-label={t("forward.text")} className="flex flex-col gap-1">
        <h3 className="m-0 text-role-label font-medium text-ink-2">{t("forward.text")}</h3>
        {preview.isFetching && (
          <SkeletonGroup label={t("emailDetail.loadingLabel")} className="flex flex-col gap-2">
            <Skeleton width="w-2/3" />
            <Skeleton variant="block" height="h-32" />
          </SkeletonGroup>
        )}
        {preview.isError && !preview.isFetching && (
          <div role="alert" className="flex items-center gap-2 text-role-body text-ink-2">
            <span className="min-w-0 flex-1">{t("forward.loadFailed")}</span>
            <Button variant="secondary" size="sm" onClick={() => void preview.refetch()}>
              {t("mailV2.retry")}
            </Button>
          </div>
        )}
        {shown && (
          <>
            {!shown.complete && (
              <p className="m-0 text-role-caption text-state-danger-ink">{t("forward.cut")}</p>
            )}
            <p className="m-0 text-role-caption text-ink-3">{t("forward.plain")}</p>
            <div className="rounded-control border border-hairline bg-surface-panel px-3 py-2">
              <p className="m-0 text-role-label font-medium text-ink [overflow-wrap:anywhere]">
                {shown.subject}
              </p>
              <pre className="m-0 mt-2 whitespace-pre-wrap font-sans text-role-body leading-6 text-ink-2 [overflow-wrap:anywhere]">
                {shown.text}
              </pre>
            </div>
          </>
        )}
      </section>

      <div
        data-sheet-foot=""
        className="sticky -bottom-4 -mx-5 -mb-4 flex flex-col gap-2 border-t border-hairline bg-surface-elevated px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <div ref={errorRef} className="empty:hidden">
          {error && <ErrorAlert title={ownSend.headingFor(error)}>{error}</ErrorAlert>}
          {proGated && <ProFeatureNotice messageKey="ownSend.pro" />}
        </div>
        <SendWaiting sending={sending} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={sending} onClick={() => void discard()}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!canSend}
            loading={sending}
            title={t("mailV3.compose.sendHint")}
            onClick={() => void send()}
          >
            {sending ? t("compose.sending") : t("chat.send")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-role-label text-ink-2" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

function forwardPath(emailId: string): string {
  return `/api/email/${encodeURIComponent(emailId)}/forward`;
}

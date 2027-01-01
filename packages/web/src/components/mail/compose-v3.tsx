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
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { splitAddresses } from "../../app/email/[id]/_v2/forward-model";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { apiErrorField, isEntitlementRefusal } from "../../lib/entitlement";
import { focusFirst } from "../../lib/focus-first";
import { useT } from "../../lib/i18n";
import { isPlainEscape } from "../../lib/modal-stack";
import { sendRefusalOf } from "../../lib/own-send";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { settleUnsent, wordsAreHere } from "../../lib/unsent-mail";
import { useOwnSend } from "../../lib/use-own-send";
import { isOffline, sendFailure } from "../../lib/write-failure";
import { useConfirm } from "../confirm-dialog";
import { useGoWithout } from "../go-without-files";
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
import { fileRefusalKey, mailFilesProblem } from "./compose-limits";
import { FromPicker } from "./from-picker";
import { holdSend } from "./held-send-store";
import { AttachFilesButton, MailFileList } from "./mail-files";
import {
  accountChips,
  defaultFrom,
  fromOptions,
  isHeldSend,
  LAST_FROM_STORAGE_KEY,
  noSenderKey,
} from "./mail-v3-model";
import { SendWaiting } from "./send-waiting";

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

export function ComposeV3(props: ComposeV3Props) {
  if (!props.open) return null;
  return <ComposeCard {...props} />;
}

function ComposeCard({ onClose, facet, onRestore }: ComposeV3Props) {
  const { t } = useT();
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const mayGoWithout = useGoWithout();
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
  const [cc, setCc] = useState(initial.cc ?? "");
  const [bcc, setBcc] = useState(initial.bcc ?? "");
  const { answers, unsentId, filesLost, refused } = initial;
  const writtenFrom = initial.writtenFrom ?? initial.from;
  const copies = Boolean(initial.cc || initial.bcc);
  const userId = useAuth().user?.id;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ownSend = useOwnSend();
  const [proGated, setProGated] = useState(false);
  // Before they write; a refused send says it next to the button instead.
  const toldFirst = !ownSend.allowed && !proGated;
  const toRef = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const more = { writtenFrom, cc, bcc, answers, unsentId, filesLost, refused };
    keepComposeDraft(draftId, { from, to, subject, body, files, ...more });
  }, [
    draftId,
    from,
    writtenFrom,
    to,
    subject,
    body,
    files,
    cc,
    bcc,
    answers,
    unsentId,
    filesLost,
    refused,
  ]);

  // An undone send can replace this card while its own request is still running.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The default From, once the accounts are known: when none is set, or the kept
  // one is not offered (any more).
  useEffect(() => {
    if (options.length === 0 || options.some((option) => option.value === from)) return;
    setFrom(defaultFrom(options, { facet, lastUsed: readLastFrom() }));
  }, [from, options, facet]);

  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => focusFirst(toRef.current), 0);
    return () => {
      window.clearTimeout(timer);
      opener.current?.focus();
    };
  }, []);

  const { tooMany, overSize } = mailFilesProblem(files);
  const noSender = noSenderKey(inboxes.data?.inboxes);
  const fromUsable =
    !noSender && (options.length === 0 || options.some((o) => o.value === from && !o.disabled));
  // Its account cannot send any more, so another one took its place: never silently.
  const now = options.find((option) => option.value === from);
  const replaced =
    writtenFrom !== null &&
    now !== undefined &&
    !options.some((option) => option.value === writtenFrom);
  const was = replaced
    ? accountChips(inboxes.data?.inboxes ?? []).find((chip) => chip.scope === writtenFrom)?.email
    : null;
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
    if (refused) settleUnsent(userId, unsentId);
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
    settleUnsent(userId, unsentId);
    onClose();
  };

  const send = async () => {
    if (!canSend) return;
    if (files.length === 0 && !(await mayGoWithout(filesLost))) return;
    setSending(true);
    setError(null);
    setProGated(false);
    const draft: ComposeDraft = { from, to, subject, body, files, cc, bcc, answers };
    markComposeDraftSending(draftId, true);
    const offline = isOffline();
    try {
      const form = new FormData();
      form.append("to", to.trim());
      form.append("subject", subject.trim());
      form.append("body", body);
      if (from) form.append("linkedInboxAccountId", from);
      if (answers) form.append("inReplyToEmailId", answers);
      for (const [name, people] of Object.entries({ cc, bcc })) {
        const list = splitAddresses(people);
        if (list.length > 0) form.append(name, JSON.stringify(list));
      }
      for (const file of files) form.append("files", file);
      const result = await apiFetch<unknown>("/api/email/compose", { method: "POST", body: form });
      forgetComposeDraft(draftId);
      settleUnsent(userId, unsentId);
      try {
        if (from) window.localStorage.setItem(LAST_FROM_STORAGE_KEY, from);
      } catch {
        // Storage blocked: the next mail just starts from the facet / primary.
      }
      if (isHeldSend(result)) {
        holdSend(result, {
          subject: subject.trim(),
          restore: (refusedId) => {
            wordsAreHere(refusedId);
            keepComposeDraft(draftId, { ...draft, unsentId: refusedId, refused: true });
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
      const said = refusal ? t(refusal) : ownSend.refusalText(sendRefusalOf(err));
      // Waiting for a turn, or a full day on Free, is no fault: no Sentry event.
      if (!said) captureClientError(err, { scope: "email.v3.compose" });
      const message = said ?? sendFailure(err, t("compose.error.network"), offline);
      setError(message);
      if (!mounted.current) toast(message, "error");
    }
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
        {/* Out of the scrolled part: read before the window is closed. */}
        {refused && unsentId && (
          <p role="alert" className="m-0 px-4 pt-3 text-role-body font-medium text-ink">
            {t("unsent.here")} {t("unsent.here.closing")}
          </p>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3">
          {toldFirst && <ProFeatureNotice id={`${titleId}-plan`} messageKey="ownSend.pro" />}
          <FromPicker
            options={options}
            none={noSender ? t(noSender) : undefined}
            value={from}
            onChange={setFrom}
            disabled={sending}
          />
          {replaced && (
            <p role="status" className="m-0 text-role-body text-ink [overflow-wrap:anywhere]">
              {was ? t("compose.from.was", { account: was }) : t("compose.from.gone")}{" "}
              {t("compose.from.now", { account: now.email ?? now.label })}
            </p>
          )}
          <label className="sr-only" htmlFor={`${titleId}-to`}>
            {t("compose.recipient")}
          </label>
          <input
            id={`${titleId}-to`}
            ref={toRef}
            type="email"
            aria-describedby={toldFirst ? `${titleId}-plan` : undefined}
            inputMode="email"
            autoComplete="email"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            placeholder={t("compose.to")}
            disabled={sending}
            className={FIELD}
          />
          {unsentId && !refused && to.trim() === "" && (
            <p className="m-0 text-role-body text-ink">{t("unsent.noRecipient")}</p>
          )}
          {copies &&
            (
              [
                ["cc", cc, setCc],
                ["bcc", bcc, setBcc],
              ] as const
            ).map(([name, people, change]) => (
              <input
                key={name}
                type="text"
                inputMode="email"
                spellCheck={false}
                aria-label={t(`unsent.${name}`)}
                placeholder={t(`unsent.${name}`)}
                value={people}
                onChange={(event) => change(event.target.value)}
                disabled={sending}
                className={FIELD}
              />
            ))}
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
          {filesLost?.length && files.length === 0 ? (
            <p className="m-0 text-role-body text-ink">
              {t("unsent.files", { names: filesLost.join(", ") })}
            </p>
          ) : null}
          <MailFileList files={files} onChange={setFiles} disabled={sending} />
          {!fromUsable && !noSender && (
            <p className="m-0 text-role-caption text-state-danger-ink">
              {t("mailV3.from.reconnect")}
            </p>
          )}
          {error && <ErrorAlert title={ownSend.headingFor(error)}>{error}</ErrorAlert>}
          {proGated && <ProFeatureNotice messageKey="ownSend.pro" />}
        </div>
        <SendWaiting sending={sending} className="px-4 pb-2" />
        <div className="flex items-center justify-between gap-2 border-t border-hairline px-4 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <AttachFilesButton files={files} onChange={setFiles} disabled={sending} />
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

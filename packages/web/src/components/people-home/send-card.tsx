"use client";

import type { SendEmailRequest } from "@klorn/contract";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { SEND_PATH } from "../../app/email/[id]/reply-draft-send";
import { apiFetch } from "../../lib/api";
import { apiErrorStatus, isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { sendRefusalOf } from "../../lib/own-send";
import { captureClientError } from "../../lib/sentry";
import { useConnectedAccounts } from "../../lib/use-connected-accounts";
import { useOwnSend } from "../../lib/use-own-send";
import { isAnswerLost, isOffline, isRestarting, sendFailure } from "../../lib/write-failure";
import { Icon, Icons } from "../icons";
import { holdSend } from "../mail/held-send-store";
import { isHeldSend } from "../mail/mail-v3-model";
import { SendWaiting } from "../mail/send-waiting";
import { ProFeatureNotice } from "../pro-feature-notice";
import { useToast } from "../toast";
import { ProviderMark } from "../ui/provider-mark";
import { usePeopleHome } from "./people-context";

export interface OutgoingMail {
  to: string;
  toName: string;
  /** `toName` is an address to read before sending: never cut short. */
  wholeAddress?: boolean;
  subject: string;
  /** The account it leaves from (null = primary). */
  accountId: string | null;
  /** The mail it answers; absent for a new mail. */
  inReplyToEmailId?: string;
  /** The user's own sent mail it follows up, by provider id. */
  followUpGmailId?: string;
}

/** A held mail leaves a moment after its time is up. */
const HELD_SEND_MARGIN_MS = 4_000;

/**
 * One mail about to go out: to whom, from which account, and the exact words.
 * What is on screen is what is sent, only on the Send click, through the same
 * route as the reader's reply (which writes the receipt and holds it for Undo
 * where undo send is on).
 */
export function SendCard({
  sendId,
  mail,
  text,
  sendLabel,
  editing: startEditing = false,
  focusOnOpen = false,
  onDraft,
  onSent,
  onGone,
  onRestored,
  children,
}: {
  /** The mail this send belongs to: it can have one send on its way at a time. */
  sendId: string;
  mail: OutgoingMail;
  text: string;
  sendLabel: string;
  /** Open with the text box, for a mail the user writes. */
  editing?: boolean;
  /** The control that opened the card is gone: move focus here. */
  focusOnOpen?: boolean;
  /** The words changed or are about to leave: keep them until the mail is gone. */
  onDraft: (text: string) => void;
  /** `leavesInMs`: how long the mail can still be taken back (0: it has left). */
  onSent: (leavesInMs: number) => void;
  /** It is certain that it went out: only now may the words be dropped. */
  onGone?: (text: string) => void;
  onRestored?: () => void;
  /** More actions beside Send. */
  children?: ReactNode;
}) {
  const { t } = useT();
  const { toast } = useToast();
  const { accounts } = useConnectedAccounts();
  const [body, setBody] = useState(text);
  const [editing, setEditing] = useState(startEditing);
  const people = usePeopleHome();
  const sending = people?.sending.has(sendId) === true;
  const [error, setError] = useState<string | null>(null);
  const ownSend = useOwnSend();
  // The server refused; before that, its answer on the account says it (ownSend).
  const [refused, setRefused] = useState(false);
  const needsPlan = refused || !ownSend.allowed;
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const boxId = useId();
  const planId = `${boxId}-plan`;
  const account = accounts.find((a) => a.linkedId === mail.accountId);
  const ready = body.trim().length > 0 && mail.to !== "" && !sending;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the card opens
  useEffect(() => {
    if (focusOnOpen && !startEditing) cardRef.current?.focus();
  }, []);

  // The box grows with its words, so the whole mail is on screen before Send.
  // biome-ignore lint/correctness/useExhaustiveDependencies: body is what changes the height
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [body, editing]);

  const send = async () => {
    if (!ready || !people?.beginSend(sendId)) return;
    onDraft(body);
    setError(null);
    setRefused(false);
    const request: SendEmailRequest = {
      to: mail.to,
      subject: mail.subject,
      body: body.trim(),
      linkedInboxAccountId: mail.accountId ?? "primary",
      ...(mail.inReplyToEmailId ? { inReplyToEmailId: mail.inReplyToEmailId } : {}),
      ...(mail.followUpGmailId ? { followUpGmailId: mail.followUpGmailId } : {}),
    };
    const offline = isOffline();
    try {
      const result = await apiFetch<unknown>(SEND_PATH, {
        method: "POST",
        body: JSON.stringify(request),
      });
      if (isHeldSend(result)) {
        holdSend(result, {
          subject: mail.subject || null,
          restore: onRestored,
          sent: () => onGone?.(body),
        });
      } else {
        toast(t("peopleHome.sent", { name: mail.toName }), "success");
      }
      onSent(isHeldSend(result) ? result.delaySeconds * 1000 + HELD_SEND_MARGIN_MS : 0);
      if (!isHeldSend(result)) onGone?.(body);
    } catch (err) {
      const planRefused = isEntitlementRefusal(err);
      const full = ownSend.refusalText(sendRefusalOf(err));
      if (!planRefused && !full) captureClientError(err, { scope: "peopleHome.send" });
      if (!mounted.current && full) {
        toast(full, "error");
      } else if (!mounted.current) {
        // The user has moved on: say it where they are now.
        const sentence = t("peopleHome.sendFailed", { name: mail.toName });
        const known = !isRestarting(err) && !isAnswerLost(apiErrorStatus(err));
        toast(known ? sentence : sendFailure(err, sentence, offline), "error");
      } else if (planRefused) {
        setRefused(true);
      } else {
        setError(full ?? sendFailure(err, t("emailDetail.error.sendReply"), offline));
      }
    } finally {
      people.endSend(sendId);
    }
  };

  return (
    <div ref={cardRef} tabIndex={-1} className="ph-send" data-testid="people-send-card">
      <div className="ph-send-to">
        <span
          className={mail.wholeAddress ? "min-w-0 [overflow-wrap:anywhere]" : "min-w-0 truncate"}
        >
          {t("peopleHome.to")} <b title={mail.to}>{mail.toName}</b>
        </span>
        {account && (
          <span className="ph-send-from">
            <ProviderMark provider={account.provider} />
            <span className="min-w-0 truncate">
              {t("peopleHome.from", { account: account.email ?? account.provider })}
            </span>
          </span>
        )}
      </div>
      {/* Above the words: whoever cannot send reads it before they write. */}
      {needsPlan && <ProFeatureNotice id={planId} messageKey="ownSend.pro" />}
      {editing ? (
        <>
          <label htmlFor={boxId} className="sr-only">
            {t("peopleHome.body")}
          </label>
          <textarea
            ref={boxRef}
            id={boxId}
            value={body}
            onChange={(event) => {
              setBody(event.target.value);
              onDraft(event.target.value);
            }}
            placeholder={t("peopleHome.body.placeholder")}
            rows={3}
            aria-describedby={needsPlan ? planId : undefined}
            readOnly={sending}
            // biome-ignore lint/a11y/noAutofocus: the user just asked to write
            autoFocus
            className="ph-send-box"
          />
        </>
      ) : (
        <p className="ph-send-text">{body}</p>
      )}
      {error && (
        <p role="alert" className="ph-send-error">
          {error}
        </p>
      )}
      <div className="ph-actions">
        {/* In the row that stays in sight: above it, the row would cover the line. */}
        <SendWaiting sending={sending} className="w-full" />
        <button
          type="button"
          onClick={() => void send()}
          disabled={!ready}
          aria-busy={sending}
          className="ph-primary focus-ring"
        >
          {sending ? t("peopleHome.sending") : sendLabel}
          <Icon icon={Icons.send} size={16} />
        </button>
        {!editing && !sending && (
          <button type="button" onClick={() => setEditing(true)} className="ph-ghost focus-ring">
            {t("peopleHome.edit")}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

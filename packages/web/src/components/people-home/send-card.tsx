"use client";

import type { SendEmailRequest } from "@klorn/contract";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { SEND_PATH } from "../../app/email/[id]/reply-draft-send";
import { apiFetch } from "../../lib/api";
import { isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { captureClientError } from "../../lib/sentry";
import { serverErrorMessage } from "../../lib/server-error";
import { useConnectedAccounts } from "../../lib/use-connected-accounts";
import { Icon, Icons } from "../icons";
import { holdSend } from "../mail/held-send-store";
import { isHeldSend } from "../mail/mail-v3-model";
import { ProFeatureNotice } from "../pro-feature-notice";
import { useToast } from "../toast";
import { ProviderMark } from "../ui/provider-mark";

export interface OutgoingMail {
  to: string;
  toName: string;
  subject: string;
  /** The account it leaves from (null = primary). */
  accountId: string | null;
  /** The mail it answers; absent for a new mail. */
  inReplyToEmailId?: string;
}

/**
 * One mail about to go out: to whom, from which account, and the exact words.
 * What is on screen is what is sent, only on the Send click, through the same
 * route as the reader's reply (which writes the receipt and holds it for Undo
 * where undo send is on).
 */
export function SendCard({
  mail,
  text,
  sendLabel,
  editing: startEditing = false,
  onDraft,
  onSent,
  onRestored,
  children,
}: {
  mail: OutgoingMail;
  text: string;
  sendLabel: string;
  /** Open with the text box, for a mail the user writes. */
  editing?: boolean;
  /** The words changed or are about to leave: keep them until the mail is gone. */
  onDraft: (text: string) => void;
  onSent: () => void;
  onRestored?: () => void;
  /** More actions beside Send. */
  children?: ReactNode;
}) {
  const { t } = useT();
  const { toast } = useToast();
  const { accounts } = useConnectedAccounts();
  const [body, setBody] = useState(text);
  const [editing, setEditing] = useState(startEditing);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPlan, setNeedsPlan] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const boxId = useId();
  const account = accounts.find((a) => a.linkedId === mail.accountId);
  const ready = body.trim().length > 0 && !sending;

  // The box grows with its words, so the whole mail is on screen before Send.
  // biome-ignore lint/correctness/useExhaustiveDependencies: body is what changes the height
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [body, editing]);

  const send = async () => {
    if (!ready) return;
    onDraft(body);
    setSending(true);
    setError(null);
    setNeedsPlan(false);
    const request: SendEmailRequest = {
      to: mail.to,
      subject: mail.subject,
      body: body.trim(),
      linkedInboxAccountId: mail.accountId ?? "primary",
      ...(mail.inReplyToEmailId ? { inReplyToEmailId: mail.inReplyToEmailId } : {}),
    };
    try {
      const result = await apiFetch<unknown>(SEND_PATH, {
        method: "POST",
        body: JSON.stringify(request),
      });
      if (isHeldSend(result)) {
        holdSend(result, { subject: mail.subject || null, restore: onRestored });
      } else {
        toast(t("peopleHome.sent", { name: mail.toName }), "success");
      }
      onSent();
    } catch (err) {
      if (isEntitlementRefusal(err)) {
        setNeedsPlan(true);
      } else {
        captureClientError(err, { scope: "peopleHome.send" });
        setError(serverErrorMessage(err, t("emailDetail.error.sendReply")));
      }
      setSending(false);
    }
  };

  return (
    <div className="ph-send" data-testid="people-send-card">
      <div className="ph-send-to">
        <span className="min-w-0 truncate">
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
      {needsPlan && <ProFeatureNotice />}
      <div className="ph-actions">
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
        {!editing && (
          <button type="button" onClick={() => setEditing(true)} className="ph-ghost focus-ring">
            {t("peopleHome.edit")}
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

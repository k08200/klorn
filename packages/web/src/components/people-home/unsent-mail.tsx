"use client";

import type { UnsentMail as Mail, UnsentMailResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { keptReply, restoreReply } from "../../app/email/[id]/reply-text";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { openExternal } from "../../lib/native/shell";
import { queryKeys } from "../../lib/query-keys";
import {
  doneUnsent,
  settleOwed,
  settleUnsent,
  subscribeUnsent,
  unsentWindow,
} from "../../lib/unsent-mail";
import { useConnectedAccounts } from "../../lib/use-connected-accounts";
import { useConfirm } from "../confirm-dialog";
import { openUnsentDraft } from "../mail/compose-draft-store";
import { forwardDraft, restoreForwardDraft } from "../mail/forward-draft-store";

const ComposeV3 = dynamic(() => import("../mail/compose-v3").then((m) => m.ComposeV3), {
  ssr: false,
});

const SHOWN = 2;
/** Where each mailbox is on the web (packages/api/src/mail: gmail, outlook, imap-providers). */
const MAILBOX: Readonly<Record<string, string | undefined>> = {
  OUTLOOK: "https://outlook.live.com/mail/",
  NAVER: "https://mail.naver.com/",
  ICLOUD: "https://www.icloud.com/mail/",
};
/**
 * With several Gmail accounts in one browser the first would open, and its Sent
 * folder would not hold the mail. `authuser` asks for this one; Google has no
 * page on it, and it has not been tried with a real account.
 */
const gmailSent = (address: string) =>
  `https://mail.google.com/mail/?authuser=${encodeURIComponent(address)}#sent`;
const NONE: ReadonlySet<string> = new Set();

/**
 * Mails that could not be sent, first on Home until each is opened and sent
 * again, or discarded (lib/unsent-mail.ts). One nobody can be sure of is never
 * called "not sent".
 */
export function UnsentMail() {
  const { user } = useAuth();
  return user?.failedSendKept ? <UnsentList userId={user.id} /> : null;
}

function UnsentList({ userId }: { userId: string }) {
  const { t } = useT();
  const router = useRouter();
  const { confirm } = useConfirm();
  const [all, setAll] = useState(false);
  // The mail open in the new mail's window; each opening is a window of its own.
  const [open, setOpen] = useState<{ id: string | null; round: number } | null>(null);
  const { accounts } = useConnectedAccounts();
  const sentFrom = ({ fromInboxId }: Mail) =>
    accounts.find((account) => account.linkedId === fromInboxId);
  const mailbox = (mail: Mail) => {
    const account = sentFrom(mail);
    return account?.provider === "GOOGLE" && account.email
      ? gmailSent(account.email)
      : MAILBOX[account?.provider ?? ""];
  };
  const heading = (mail: Mail) => {
    if (mail.state === "not_sent") return t("unsent.title");
    const account = sentFrom(mail)?.email;
    return account ? t("unsent.unconfirmedFrom", { account }) : t("unsent.unconfirmed");
  };
  const done = useSyncExternalStore(subscribeUnsent, doneUnsent, () => NONE);
  const { data } = useQuery({
    queryKey: queryKeys.email.unsent(),
    queryFn: () => apiFetch<UnsentMailResponse>("/api/email/unsent"),
  });
  useEffect(() => settleOwed(userId), [userId]);

  const mails = (data?.mails ?? []).filter((mail) => !done.has(mail.id) && mail.id !== open?.id);
  const show = (mail: Mail) => {
    const target = unsentWindow(mail);
    if (target.kind === "compose") {
      openUnsentDraft(target.draft);
      setOpen({ id: mail.id, round: (open?.round ?? 0) + 1 });
      return;
    }
    // Opened before in this window: as it was left there.
    if (target.kind === "reply") {
      if (keptReply(target.emailId)?.unsentId !== mail.id) {
        restoreReply(target.emailId, target.draft);
      }
    } else {
      const kept = forwardDraft(target.emailId);
      restoreForwardDraft(target.emailId, kept.unsentId === mail.id ? kept : target.draft);
    }
    router.push(`/email/${encodeURIComponent(target.emailId)}?markRead=false`);
  };
  const discard = async (mail: Mail) => {
    const confirmed = await confirm({
      title: t("compose.discard.title"),
      message: t("unsent.discard.message"),
      confirmLabel: t("unsent.discard"),
      dismissLabel: t("common.cancel"),
      danger: true,
    });
    if (confirmed) settleUnsent(userId, mail.id);
  };

  return (
    <>
      {(all ? mails : mails.slice(0, SHOWN)).map((mail) => (
        <section
          key={mail.id}
          aria-labelledby={`unsent-${mail.id}`}
          className="ph-unsent"
          data-testid="unsent-mail"
          data-state={mail.state}
        >
          <div className="min-w-0 flex-1">
            <h2 id={`unsent-${mail.id}`} className="[overflow-wrap:anywhere]">
              {heading(mail)}
            </h2>
            <p>
              {!mail.to && <span>{t("unsent.noRecipient")}</span>}
              {mail.to && <span>{t("unsent.to", { to: [mail.to, ...mail.cc].join(", ") })}</span>}
              <b>{mail.subject}</b>
            </p>
            {mail.files.length > 0 && (
              <p>{t("unsent.files", { names: mail.files.map((file) => file.name).join(", ") })}</p>
            )}
          </div>
          <div className="ph-actions">
            {/* Whether it left is seen in the mailbox: that comes first. */}
            {mail.state === "unconfirmed" && mailbox(mail) && (
              <button
                type="button"
                onClick={() => void openExternal(mailbox(mail) as string, { referrer: false })}
                className="ph-second focus-ring"
              >
                {t("unsent.look")}
              </button>
            )}
            <button
              type="button"
              onClick={() => show(mail)}
              className={
                mail.state === "unconfirmed" ? "ph-ghost focus-ring" : "ph-second focus-ring"
              }
            >
              {t(mail.state === "unconfirmed" ? "unsent.again" : "peopleHome.open")}
            </button>
            <button
              type="button"
              onClick={() => void discard(mail)}
              className="ph-ghost focus-ring"
            >
              {t("unsent.discard")}
            </button>
          </div>
        </section>
      ))}
      {!all && mails.length > SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="ph-link focus-ring">
          {t("unsent.more", { count: String(mails.length - SHOWN) })}
        </button>
      )}
      {open && (
        <ComposeV3
          key={open.round}
          open
          facet={null}
          onClose={() => setOpen(null)}
          onRestore={() => setOpen({ id: null, round: open.round + 1 })}
        />
      )}
    </>
  );
}

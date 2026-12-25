"use client";

/**
 * Who a reply goes to (REPLY_ALL_ENABLED; drawn only when the mail's `replyAll`
 * is there). The sender alone is what every reply starts as. Reply all shows
 * every address in full, each one can be unticked, and says which are left out
 * and why, so nobody gets the reply unseen.
 */

import type { ReplyAllWire } from "@klorn/contract";
import { useId } from "react";
import { Checkbox } from "../../../../components/ui/checkbox";
import { SegmentedControl } from "../../../../components/ui/segmented-control";
import { useT } from "../../../../lib/i18n";
import {
  extraRecipients,
  MAX_REPLY_RECIPIENTS,
  type ReplyRecipients,
  reachedCount,
  recipientsProblem,
} from "./reply-all-model";

const FIELD =
  "focus-ring w-full rounded-control border border-hairline-control bg-surface-panel px-3 py-2 text-role-body text-ink pointer-coarse:min-h-11 pointer-coarse:text-field disabled:opacity-60";

interface ReplyAllFieldsProps {
  offer: ReplyAllWire;
  /** The reply's To as it stands in the box. */
  to: string;
  recipients: ReplyRecipients;
  onChange: (recipients: ReplyRecipients) => void;
  disabled: boolean;
}

export function ReplyAllFields({ offer, to, recipients, onChange, disabled }: ReplyAllFieldsProps) {
  const { t } = useT();
  const ids = useId();
  const extra = extraRecipients(offer, recipients);
  const problem = recipientsProblem(to, extra);
  const change = (patch: Partial<ReplyRecipients>) => onChange({ ...recipients, ...patch });

  return (
    <div className="mb-3 flex flex-col gap-3">
      <SegmentedControl
        ariaLabel={t("replyAll.choice")}
        segments={[
          { id: "sender", label: t("replyAll.sender") },
          { id: "all", label: t("replyAll.all", { count: String(offer.people.length) }) },
        ]}
        value={recipients.everyone ? "all" : "sender"}
        onChange={(id) => change({ everyone: id === "all" })}
        disabled={disabled}
        className="self-start"
      />
      {recipients.everyone && (
        <>
          <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" disabled={disabled}>
            <legend className="mb-1 p-0 text-role-label text-ink-2">{t("replyAll.people")}</legend>
            <p className="m-0 text-role-body text-ink [overflow-wrap:anywhere]">
              {t("replyAll.to", { address: to })}
            </p>
            {offer.people.map((person) => (
              <Checkbox
                key={person.address}
                checked={!recipients.leftOut.includes(person.address)}
                onCheckedChange={(checked) =>
                  change({
                    leftOut: checked
                      ? recipients.leftOut.filter((address) => address !== person.address)
                      : [...recipients.leftOut, person.address],
                  })
                }
                label={person.name ? `${person.name} <${person.address}>` : person.address}
                description={person.list ? t("replyAll.list") : undefined}
                className="[overflow-wrap:anywhere]"
              />
            ))}
          </fieldset>
          {offer.ownLeftOut && (
            <p className="m-0 text-role-caption text-ink-3">{t("replyAll.own")}</p>
          )}
          {offer.noReply.length > 0 && (
            <p className="m-0 text-role-caption text-ink-3 [overflow-wrap:anywhere]">
              {t("replyAll.noReply", { addresses: offer.noReply.join(", ") })}
            </p>
          )}
          {offer.incomplete && (
            <p className="m-0 text-role-caption text-state-danger-ink">
              {t("replyAll.incomplete")}
            </p>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            {(["cc", "bcc"] as const).map((field) => (
              <div key={field} className="flex flex-col gap-1">
                <label className="text-role-label text-ink-2" htmlFor={`${ids}-${field}`}>
                  {t(field === "cc" ? "replyAll.cc" : "replyAll.bcc")}
                </label>
                <input
                  id={`${ids}-${field}`}
                  type="text"
                  inputMode="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={recipients[field]}
                  onChange={(event) => change({ [field]: event.target.value })}
                  disabled={disabled}
                  className={FIELD}
                />
              </div>
            ))}
          </div>
          <p aria-live="polite" className="m-0 text-role-label text-ink-2">
            {t("replyAll.reach", { count: String(reachedCount(to, extra)) })}
          </p>
          {problem && (
            <p
              role="alert"
              className="m-0 text-role-caption text-state-danger-ink [overflow-wrap:anywhere]"
            >
              {problem.kind === "address"
                ? t("forward.badAddress", { address: problem.address })
                : t("replyAll.tooMany", { count: String(MAX_REPLY_RECIPIENTS) })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

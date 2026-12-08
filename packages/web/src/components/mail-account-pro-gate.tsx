"use client";

import { useT } from "../lib/i18n";
import { ProOfferActions } from "./pro-trial-offer";

/**
 * The Pro gate for connecting a mailbox, shared by every connect section
 * (Google, Outlook, iCloud, Naver). Free covers ONE mail account whatever the
 * provider; a second one is Pro (api billing/mail-account-entitlement.ts).
 * Paid-launch B4: it says exactly that, how to switch on Free, and offers the
 * trial directly instead of only linking to /billing. Quiet, because Settings
 * → Accounts shows it in every provider section at once.
 */

/** The one refusal check (lib/entitlement.ts), re-exported for the connect sections. */
export { isEntitlementRefusal } from "../lib/entitlement";

export function MailAccountProGate() {
  const { t } = useT();
  return (
    <div className="rounded-control border border-state-info-line bg-state-info-bg p-4">
      <p role="status" className="text-role-body text-ink">
        {t("mailAccount.proGate.title")}
      </p>
      <p className="mt-1 text-role-caption text-ink-mid">{t("mailAccount.proGate.body")}</p>
      <ProOfferActions className="mt-2" quiet />
    </div>
  );
}

"use client";

import Link from "next/link";
import { useT } from "../lib/i18n";

/**
 * The upgrade notice for a paid action a FREE user tried: the API answered 403
 * ENTITLEMENT_REQUIRED (lib/entitlement.ts). One sentence and a link to /billing
 * instead of the server's English refusal or a silent failure. The mailbox
 * connect sections keep their own MailAccountProGate.
 */
export function ProFeatureNotice({
  messageKey,
  className = "",
  id,
}: {
  /** Names the thing that was asked for, as the price page does. */
  messageKey: string;
  className?: string;
  /** For a field that is described by this notice. */
  id?: string;
}) {
  const { t } = useT();
  return (
    <div
      id={id}
      role="status"
      className={`rounded-control border border-state-info-line bg-state-info-bg px-3 py-2 ${className}`}
    >
      <p className="text-role-body text-ink">{t(messageKey)}</p>
      <Link
        href="/billing"
        className="focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline"
      >
        {t("proFeature.upgrade")}
      </Link>
    </div>
  );
}

/**
 * One line in place of a Pro panel a FREE user would otherwise never know
 * about (the thread brief on a mail): what Pro adds, and the way to /billing.
 * Shown only after the API refused with ENTITLEMENT_REQUIRED, never as a nag
 * on top of a working panel.
 */
export function ProTeaser({
  messageKey,
  className = "",
}: {
  messageKey: string;
  className?: string;
}) {
  const { t } = useT();
  return (
    <p
      className={`flex flex-wrap items-center gap-x-2 rounded-card border border-line/70 bg-surface-panel px-4 text-role-caption text-ink-mid ${className}`}
    >
      <span className="py-2">{t(messageKey)}</span>
      <Link
        href="/billing"
        className="focus-ring inline-flex min-h-11 items-center rounded-control font-medium text-accent-deep underline"
      >
        {t("proFeature.upgrade")}
      </Link>
    </p>
  );
}

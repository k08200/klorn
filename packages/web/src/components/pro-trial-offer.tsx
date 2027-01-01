"use client";

import Link from "next/link";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { canStartWebCheckout, proOfferLine } from "../lib/pro-moments";
import { useProCheckout } from "../lib/use-pro-checkout";
import Button from "./ui/button";

const QUIET_ACTION =
  "focus-ring inline-flex min-h-11 items-center rounded-control text-role-label text-accent-deep underline";

/**
 * The Pro offer every in-app Pro moment shares (paid-launch B1, B3, B4): the
 * price line, then the way to get it. On the web with checkout configured that
 * is a direct "Get Pro" (the same checkout /billing opens); inside the native app, or with web checkout off, it is the
 * link to /billing, where the store purchase lives (App Store 3.1.1). The
 * "See what Pro adds" link is always there, so the offer never dead-ends.
 *
 * `quiet` gives that action link weight instead of a primary button, for
 * a gate that can appear in several sections of one page (the mailbox gate in
 * Settings → Accounts): one loud button per page, not one per section.
 */
export function ProOfferActions({
  className = "",
  quiet = false,
}: {
  className?: string;
  quiet?: boolean;
}) {
  const { t } = useT();
  const { user } = useAuth();
  const native = isNativePlatform();
  // A stale page: the subscription already exists and /billing manages it.
  const { busy, busyLabel, start } = useProCheckout(() => window.location.assign("/billing"));
  const line = proOfferLine(native);
  const canStart = canStartWebCheckout({
    native,
    webCheckoutAvailable: user?.webCheckoutAvailable,
  });
  const startText = busy ? busyLabel : t("billing.getPro");

  return (
    <div className={className}>
      <p className="text-role-caption text-ink-mid">{t(line.key, line.vars)}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        {canStart &&
          (quiet ? (
            <button
              type="button"
              className={`${QUIET_ACTION} font-semibold disabled:opacity-60`}
              disabled={busy}
              onClick={() => void start()}
            >
              {startText}
            </button>
          ) : (
            <Button size="lg" disabled={busy} onClick={() => void start()}>
              {startText}
            </Button>
          ))}
        <Link href="/billing" className={QUIET_ACTION}>
          {t("proOffer.seePro")}
        </Link>
      </div>
    </div>
  );
}

/**
 * A Pro feature a Free user reached for (the reply drafter): one sentence on
 * what Pro adds, then the offer. The sentence is announced politely when it
 * appears; the actions are not part of the live region.
 */
export function ProTrialOffer({
  messageKey,
  className = "",
}: {
  messageKey: string;
  className?: string;
}) {
  const { t } = useT();
  return (
    <div
      className={`rounded-control border border-state-info-line bg-state-info-bg px-3 py-2 ${className}`}
    >
      <p role="status" className="text-role-body text-ink">
        {t(messageKey)}
      </p>
      <ProOfferActions className="mt-1" />
    </div>
  );
}

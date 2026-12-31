"use client";

/**
 * Klorn's own lines about an open mail (GET /api/email/:id/notes), on Home, in
 * Mail and on /code. Renders nothing when there is nothing to say.
 */

import type { HigherBill, KeptCouponWire } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { couponWorth, moneyWords } from "../lib/coupon-worth";
import { useT } from "../lib/i18n";
import { MAIL_TIDY_KEY, saveTidySettings } from "../lib/mail-tidy";
import { captureClientError } from "../lib/sentry";
import { useCopyCode } from "../lib/use-copy-code";
import { MAIL_NOTES_KEY, useMailNotes } from "../lib/use-mail-notes";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { TIDY_SETTINGS_HREF } from "./mail-tidy-notice";
import Button from "./ui/button";

const NOTE = "rounded-card border border-hairline bg-surface-panel px-4 py-3";

/** Turn on the 10-minute delete for code mail, from the next one on. */
function CodeTidyOffer() {
  const { t } = useT();
  const client = useQueryClient();
  const [state, setState] = useState<"off" | "saving" | "on" | "failed">("off");
  // "On" stays on screen until the mail is left; what was kept of the offer goes then.
  const turnedOn = useRef(false);
  useEffect(
    () => () => {
      if (turnedOn.current) client.removeQueries({ queryKey: MAIL_NOTES_KEY });
    },
    [client],
  );
  const turnOn = async () => {
    setState("saving");
    try {
      await saveTidySettings({ codes: true });
      turnedOn.current = true;
      setState("on");
      void client.invalidateQueries({ queryKey: MAIL_TIDY_KEY });
    } catch (err) {
      captureClientError(err, { scope: "mail-notes.code-tidy" });
      setState("failed");
    }
  };
  return (
    <section
      aria-label={t("mailTidy.title")}
      data-testid="code-tidy-offer"
      className={`${NOTE} flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2`}
    >
      <div className="min-w-0 flex-[1_1_16rem]">
        <p role="status" className="text-role-body text-ink">
          {t(
            state === "on"
              ? "mailNotes.code.on"
              : state === "failed"
                ? "mailNotes.code.failed"
                : "mailNotes.code.offer",
          )}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 text-role-caption text-ink-2">
          {t("mailNotes.code.where")}
          <Link
            href={TIDY_SETTINGS_HREF}
            className="focus-ring inline-flex min-h-11 items-center rounded-chip font-medium underline"
          >
            {t("mailNotes.code.settings")}
          </Link>
        </p>
      </div>
      {state !== "on" && (
        <Button
          variant="secondary"
          className="min-h-11"
          disabled={state === "saving"}
          onClick={() => void turnOn()}
        >
          {t("mailNotes.code.turnOn")}
        </Button>
      )}
    </section>
  );
}

/** "₩84,000 more than last month", the bills before it, and the mail's own reason. */
function HigherBillLine({ bill }: { bill: HigherBill }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const money = (amount: number) => moneyWords(amount, bill.currency, locale);
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone });
  const before = bill.earlier
    .map((row) => `${month.format(new Date(row.receivedAt))} ${money(row.amount)}`)
    .join(", ");
  return (
    <section aria-label={t("mailNotes.bill.label")} data-testid="higher-bill" className={NOTE}>
      <p className="text-role-body font-medium text-ink">
        {t(bill.lastMonth ? "mailNotes.bill.lastMonth" : "mailNotes.bill.lastTime", {
          more: money(bill.more),
        })}
      </p>
      <p className="text-role-body text-ink-2">{t("mailNotes.bill.before", { before })}</p>
      {bill.reason && (
        <p className="break-words text-role-body text-ink-2">
          {t("mailNotes.bill.reason", { reason: bill.reason })}
        </p>
      )}
    </section>
  );
}

/** A coupon without a last day, said where it can be used. */
function ShopCoupon({ coupon }: { coupon: KeptCouponWire }) {
  const { t, locale } = useT();
  const copy = useCopyCode();
  const { code } = coupon;
  return (
    <section
      aria-label={t("peopleHome.coupons.title")}
      data-testid="shop-coupon"
      className={`${NOTE} flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2`}
    >
      <p className="min-w-0 flex-[1_1_16rem] text-role-body text-ink">
        {t("mailNotes.coupon.shop", { worth: couponWorth(coupon, t, locale) })}
      </p>
      {code && (
        <Button
          variant="secondary"
          className="min-h-11"
          aria-label={t("peopleHome.coupons.copy.label", { code })}
          onClick={() => void copy(code)}
        >
          {code} {t("peopleHome.coupons.copy")}
        </Button>
      )}
    </section>
  );
}

export function MailNotes({ emailId }: { emailId: string }) {
  const { t } = useT();
  const notes = useMailNotes(emailId);
  if (notes?.bill) return <HigherBillLine bill={notes.bill} />;
  if (notes?.billWentUp) {
    return (
      <section aria-label={t("mailNotes.bill.label")} data-testid="higher-bill" className={NOTE}>
        <p className="text-role-body text-ink">{t("taste.bill.note")}</p>
      </section>
    );
  }
  if (notes?.coupon) return <ShopCoupon coupon={notes.coupon} />;
  if (!notes?.offerCodeTidy) return null;
  return <CodeTidyOffer key={emailId} />;
}

"use client";

import type { KeptCouponWire } from "@klorn/contract";
import Link from "next/link";
import { useAuth } from "../../lib/auth";
import { couponWorth } from "../../lib/coupon-worth";
import { useT } from "../../lib/i18n";
import { useCopyCode } from "../../lib/use-copy-code";
import { useKeptRows } from "./use-kept-rows";

function CouponRow({ coupon, onDone }: { coupon: KeptCouponWire; onDone: () => void }) {
  const { t, locale } = useT();
  const copy = useCopyCode();
  const worth = couponWorth(coupon, t, locale);
  const { code, lastDay, sender } = coupon;
  const until = lastDay
    ? t("peopleHome.coupons.until", {
        day: new Intl.DateTimeFormat(locale, {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }).format(new Date(`${lastDay}T00:00:00Z`)),
      })
    : t("peopleHome.coupons.noEnd");
  return (
    <li className="ph-kept-row">
      <p className="ph-kept-what">
        <b>{worth}</b>
        <span>
          {sender}, {until}
        </span>
      </p>
      <div className="ph-kept-do">
        {code && (
          <button
            type="button"
            onClick={() => void copy(code)}
            aria-label={t("peopleHome.coupons.copy.label", { code })}
            className="ph-pill focus-ring"
          >
            <span className="ph-kept-code">{code}</span>
            {t("peopleHome.coupons.copy")}
          </button>
        )}
        <Link
          href={`/email/${encodeURIComponent(coupon.emailId)}?markRead=false&queue=all`}
          aria-label={t("peopleHome.coupons.open.label", { sender })}
          className="ph-ghost focus-ring"
        >
          {t("peopleHome.coupons.open")}
        </Link>
        <button
          type="button"
          onClick={onDone}
          aria-label={t("peopleHome.coupons.done.label", { worth, sender })}
          className="ph-ghost focus-ring"
        >
          {t("peopleHome.coupons.done")}
        </button>
      </div>
    </li>
  );
}

/**
 * Coupons, credits and gifts kept from the user's mail (COUPON_KEEP_ENABLED), at
 * the quiet end of Home's sheet. Nothing shows when there are none.
 */
export function CouponRows() {
  const { t } = useT();
  const { user } = useAuth();
  const kept = useKeptRows<KeptCouponWire>("coupons", user?.couponKeep === true);
  if (kept.shown.length === 0) return null;
  return (
    <section aria-labelledby="people-coupons" className="ph-kept" data-testid="people-coupons">
      <h2 id="people-coupons" ref={kept.headingRef} tabIndex={-1}>
        {t("peopleHome.coupons.title")}
      </h2>
      <ul>
        {kept.shown.map((coupon) => (
          <CouponRow key={coupon.id} coupon={coupon} onDone={() => void kept.done(coupon.id)} />
        ))}
      </ul>
      {kept.hidden > 0 && (
        <button type="button" onClick={kept.showAll} className="ph-ghost focus-ring">
          {t("peopleHome.kept.more", { count: String(kept.hidden) })}
        </button>
      )}
    </section>
  );
}

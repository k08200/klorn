"use client";

import type { KeptCouponsResponse, KeptCouponWire } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { captureClientError } from "../../lib/sentry";
import { useToast } from "../toast";

const KEY = ["people-home", "coupons"] as const;
const STALE_MS = 5 * 60_000;
/** Rows before "N more": this is the sheet's quiet end, not a list to work through. */
const SHOWN = 2;

/** "15% off", "$25 credit", or only what it is. */
function useWorth() {
  const { t, locale } = useT();
  return ({ kind, percent, amount, currency }: KeptCouponWire): string => {
    if (percent !== null) return t("peopleHome.coupons.percent", { percent: String(percent) });
    if (amount === null || currency === null) return t(`peopleHome.coupons.${kind}`);
    const value = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
    return t(`peopleHome.coupons.${kind}.worth`, { value });
  };
}

function CouponRow({ coupon, onDone }: { coupon: KeptCouponWire; onDone: () => void }) {
  const { t, locale } = useT();
  const { toast } = useToast();
  const worth = useWorth()(coupon);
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
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code ?? "");
      toast(t("peopleHome.coupons.copied"), "success");
    } catch {
      toast(t("peopleHome.coupons.copyFailed"), "error");
    }
  };
  return (
    <li className="ph-coupon">
      <p className="ph-coupon-what">
        <b>{worth}</b>
        <span>
          {sender}, {until}
        </span>
      </p>
      <div className="ph-coupon-do">
        {code && (
          <button
            type="button"
            onClick={() => void copy()}
            aria-label={t("peopleHome.coupons.copy.label", { code })}
            className="ph-pill focus-ring"
          >
            <span className="ph-coupon-code">{code}</span>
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
  const { toast } = useToast();
  const client = useQueryClient();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  const [removed, setRemoved] = useState(0);
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => apiFetch<KeptCouponsResponse>("/api/coupons"),
    enabled: user?.couponKeep === true,
    staleTime: STALE_MS,
    retry: false,
  });
  // The button that had focus is gone with its row, or with "N more".
  useEffect(() => {
    if (all || removed > 0) headingRef.current?.focus();
  }, [all, removed]);
  const coupons = (user?.couponKeep === true && data?.coupons) || [];
  if (coupons.length === 0) return null;
  const shown = all ? coupons : coupons.slice(0, SHOWN);
  const hidden = coupons.length - shown.length;

  const done = async (id: string) => {
    const before = client.getQueryData<KeptCouponsResponse>(KEY);
    client.setQueryData<KeptCouponsResponse>(KEY, {
      coupons: coupons.filter((coupon) => coupon.id !== id),
    });
    setRemoved((count) => count + 1);
    try {
      await apiFetch(`/api/coupons/${encodeURIComponent(id)}/close`, { method: "POST" });
    } catch (err) {
      captureClientError(err, { scope: "peopleHome.coupons" });
      client.setQueryData(KEY, before);
      toast(t("peopleHome.coupons.failed"), "error");
    }
  };

  return (
    <section aria-labelledby="people-coupons" className="ph-coupons" data-testid="people-coupons">
      <h2 id="people-coupons" ref={headingRef} tabIndex={-1}>
        {t("peopleHome.coupons.title")}
      </h2>
      <ul>
        {shown.map((coupon) => (
          <CouponRow key={coupon.id} coupon={coupon} onDone={() => void done(coupon.id)} />
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" onClick={() => setAll(true)} className="ph-ghost focus-ring">
          {t("peopleHome.coupons.more", { count: String(hidden) })}
        </button>
      )}
    </section>
  );
}

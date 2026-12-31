import type { KeptCouponWire } from "@klorn/contract";
import type { useT } from "./i18n";

/** "₩50,000", "$12.50": the amount as the reader's language writes it. */
export function moneyWords(amount: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}

/** "15% off", "$25 credit", or only what it is. */
export function couponWorth(
  { kind, percent, amount, currency }: KeptCouponWire,
  t: ReturnType<typeof useT>["t"],
  locale: string,
): string {
  if (percent !== null) return t("peopleHome.coupons.percent", { percent: String(percent) });
  if (amount === null || currency === null) return t(`peopleHome.coupons.${kind}`);
  return t(`peopleHome.coupons.${kind}.worth`, { value: moneyWords(amount, currency, locale) });
}

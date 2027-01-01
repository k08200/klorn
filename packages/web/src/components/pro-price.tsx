"use client";

import { useT } from "../lib/i18n";
import { formerProPrice, PRO_PRICE_WEB } from "../lib/pricing";

/**
 * The web price of Pro with the former one struck through beside it, while that
 * is shown (lib/pricing.ts). A screen reader hears "Was …, now …": the line
 * through a number says nothing by itself.
 */
export function ProWebPrice() {
  const { t } = useT();
  const former = formerProPrice(new Date());
  if (!former) return <>{PRO_PRICE_WEB}</>;
  return (
    <>
      <span className="sr-only">{t("billing.priceWas", { price: former })} </span>
      <s aria-hidden="true" className="mr-2 text-role-body font-normal text-ink-2">
        {former}
      </s>
      {PRO_PRICE_WEB}
    </>
  );
}

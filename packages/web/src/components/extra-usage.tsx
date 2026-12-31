"use client";

import { useState } from "react";
import { type AiShare, leftoverOf } from "../lib/ai-share";
import { useT } from "../lib/i18n";
import { isNativePlatform } from "../lib/native/capacitor";
import { EXTRA_USAGE_PRICE } from "../lib/pricing";
import { startExtraUsageCheckout } from "../lib/pro-checkout";
import { useToast } from "./toast";
import Button from "./ui/button";

/**
 * Extra AI usage (EXTRA_USAGE_ENABLED): what is left of it, and the button that
 * buys more. In shares of the account's own week, never in money or tokens but
 * for its price. The phone app shows what is left and sells nothing here.
 */
export function ExtraUsage({ share, heading: Heading }: { share: AiShare; heading: "h3" | "h4" }) {
  const { t } = useT();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const { extra } = share;
  const forSale = extra?.onSale === true && !isNativePlatform();
  if (!extra || (!forSale && extra.leftPercent === 0)) return null;

  async function buy() {
    if (busy) return;
    setBusy(true);
    const outcome = await startExtraUsageCheckout();
    if (outcome === "navigating") return;
    setBusy(false);
    if (outcome === "external") toast(t("billing.external.checkoutOpened"), "info");
    else if (outcome === "unsafe") toast(t("billing.error.unsafeRedirect"), "error");
    else toast(t("billing.error.checkoutFailed"), "error");
  }

  return (
    <div className="mt-5 border-t border-hairline pt-4">
      <Heading className="text-role-body font-medium text-ink">{t("extraUsage.title")}</Heading>
      <p className="mt-1 text-role-body text-ink">{t(...leftoverOf(extra))}</p>
      <p className="mt-1 text-role-caption text-ink-2">{t("extraUsage.how")}</p>
      {forSale && (
        <>
          <p className="mt-3 text-role-body text-ink-2">
            {t("extraUsage.offer", {
              price: EXTRA_USAGE_PRICE,
              percent: String(extra.packPercent),
            })}
          </p>
          <Button variant="secondary" size="lg" className="mt-3" onClick={buy} disabled={busy}>
            {t("extraUsage.buy", { price: EXTRA_USAGE_PRICE })}
          </Button>
        </>
      )}
    </div>
  );
}

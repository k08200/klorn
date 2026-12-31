/**
 * "Clear all advertising" (PLANS_V2_ENABLED with MAIL_CLEANUP_ENABLED, `/me`
 * user.clearAds): the calls and the small sums of components/clear-ads.tsx. Pure
 * apart from the calls; tested from the API package (web-clear-ads.test.ts).
 */

import type { AdsFound, AdsPlan, ClearAdsResult } from "@klorn/contract";
import { apiFetch } from "./api";

/** Home shows the button from this many advertising mails on; Mail from the first. */
export const ADS_ON_HOME = 5;
/** Senders listed before "Show all". */
export const ADS_SENDERS_SHOWN = 6;

interface Envelope<T> {
  success: boolean;
  data?: T;
}

function dataOf<T>(body: Envelope<T> | null | undefined): T {
  if (!body?.success || body.data === undefined) throw new Error("API envelope: no data");
  return body.data;
}

/** "all" is every account, which the routes take as no account at all. */
const scoped = (account: string): Record<string, string> => (account === "all" ? {} : { account });

export async function findAds(account: string): Promise<AdsFound> {
  const query = new URLSearchParams(scoped(account)).toString();
  return dataOf(await apiFetch(`/api/email/actions/ads${query ? `?${query}` : ""}`));
}

export async function planAds(account: string): Promise<AdsPlan> {
  return dataOf(
    await apiFetch("/api/email/actions/ads/plan", {
      method: "POST",
      body: JSON.stringify(scoped(account)),
    }),
  );
}

export async function clearAds(
  plan: AdsPlan,
  leftOut: ReadonlySet<string>,
  unsubscribe: boolean,
): Promise<ClearAdsResult> {
  return dataOf(
    await apiFetch("/api/email/actions/ads/clear", {
      method: "POST",
      body: JSON.stringify({
        planId: plan.planId,
        idsHash: plan.idsHash,
        leaveOut: [...leftOut],
        unsubscribe,
      }),
    }),
  );
}

/** What is still chosen once some senders are taken out. */
export function chosenAds(
  plan: AdsPlan,
  leftOut: ReadonlySet<string>,
): { mails: number; unsubscribable: number } {
  const senders = plan.senders.filter((sender) => !leftOut.has(sender.address));
  return {
    mails: senders.reduce((sum, sender) => sum + sender.count, 0),
    unsubscribable: senders.filter((sender) => sender.unsubscribable).length,
  };
}

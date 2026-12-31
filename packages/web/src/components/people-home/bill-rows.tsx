"use client";

import type { KeptBillWire } from "@klorn/contract";
import { useAuth } from "../../lib/auth";
import { moneyWords } from "../../lib/coupon-worth";
import { useT } from "../../lib/i18n";
import { OpenKeptMail } from "./open-kept-mail";
import { useKeptRows } from "./use-kept-rows";

/**
 * Bills clearly higher than the user's own last ones (BILL_COMPARE_ENABLED), at the
 * quiet end of Home's sheet for two weeks or until Done. Both amounts, no verdict;
 * on Free under the new plans only that it went up.
 */
export function BillRows() {
  const { t, locale } = useT();
  const { user } = useAuth();
  const kept = useKeptRows<KeptBillWire>("bills", user?.billCompare === true);
  if (kept.shown.length === 0) return null;
  return (
    <section aria-labelledby="people-bills" className="ph-kept" data-testid="people-bills">
      <h2 id="people-bills" ref={kept.headingRef} tabIndex={-1}>
        {t("peopleHome.bills.title")}
      </h2>
      <ul>
        {kept.shown.map(
          ({ id, emailId, mailHere, sender, currency, amount, previous, lastMonth }) => (
            <li key={id} className="ph-kept-row">
              <p className="ph-kept-what">
                <b>
                  {currency !== undefined && amount !== undefined && previous !== undefined
                    ? t(lastMonth ? "peopleHome.bills.lastMonth" : "peopleHome.bills.lastTime", {
                        now: moneyWords(amount, currency, locale),
                        before: moneyWords(previous, currency, locale),
                      })
                    : t(lastMonth ? "taste.bill.lastMonth" : "taste.bill.lastTime")}
                </b>
                <span>{sender}</span>
              </p>
              <div className="ph-kept-do">
                <OpenKeptMail row={{ emailId, mailHere, sender }} />
                <button
                  type="button"
                  onClick={() => void kept.done(id)}
                  aria-label={t("peopleHome.bills.done.label", { sender })}
                  className="ph-ghost focus-ring"
                >
                  {t("peopleHome.coupons.done")}
                </button>
              </div>
            </li>
          ),
        )}
      </ul>
      {kept.hidden > 0 && (
        <button type="button" onClick={kept.showAll} className="ph-ghost focus-ring">
          {t("peopleHome.kept.more", { count: String(kept.hidden) })}
        </button>
      )}
    </section>
  );
}

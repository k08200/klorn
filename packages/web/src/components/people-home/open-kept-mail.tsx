"use client";

import type { KeptCouponWire } from "@klorn/contract";
import Link from "next/link";
import { useT } from "../../lib/i18n";

/** "Open mail" of a kept row; nothing when Klorn no longer has that mail. */
export function OpenKeptMail({
  row,
}: {
  row: Pick<KeptCouponWire, "emailId" | "mailHere" | "sender">;
}) {
  const { t } = useT();
  if (!row.mailHere) return null;
  return (
    <Link
      href={`/email/${encodeURIComponent(row.emailId)}?markRead=false&queue=all`}
      aria-label={t("peopleHome.coupons.open.label", { sender: row.sender })}
      className="ph-ghost focus-ring"
    >
      {t("peopleHome.coupons.open")}
    </Link>
  );
}

/**
 * Today's "Due soon" group (DUE_DIGEST): the pure words of a row, its D-n
 * chip and who it is owed to. The component is due-soon.tsx.
 */

import type { DueSoonItem } from "@klorn/contract";

export type Translate = (key: string, params?: Record<string, string>) => string;

/** The D-n chip: its words and its tone. Pure. */
export function dueChip(
  item: Pick<DueSoonItem, "dueBucket" | "dueDays">,
  t: Translate,
): { label: string; tone: "danger" | "warn" } {
  if (item.dueBucket === "overdue") {
    const days = Math.abs(item.dueDays);
    return {
      label:
        days === 0
          ? t("today.dueSoon.chip.overdueToday")
          : t("today.dueSoon.chip.overdue", { days: String(days) }),
      tone: "danger",
    };
  }
  if (item.dueBucket === "today") return { label: t("today.dueSoon.chip.today"), tone: "warn" };
  return {
    label: t("today.dueSoon.chip.dayN", { days: String(Math.max(1, item.dueDays)) }),
    tone: "warn",
  };
}

/** Who it is owed to, or that the user promised it. Pure. */
export function dueOriginLine(
  item: Pick<DueSoonItem, "origin" | "counterpartyName" | "counterpartyEmail">,
  t: Translate,
): string | null {
  if (item.origin === "promise") return t("today.dueSoon.origin.promise");
  const name = item.counterpartyName || item.counterpartyEmail;
  if (item.origin === "ask") {
    return name ? t("today.dueSoon.origin.ask", { name }) : t("today.dueSoon.origin.askAnon");
  }
  return name ? t("today.dueSoon.origin.ledger", { name }) : null;
}

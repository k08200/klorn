"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { useT } from "../lib/i18n";
import { dismissTasteNotice, onTasteNotice, tasteDay, tasteNotice } from "../lib/taste-notice";
import { useDisplayTimeZone } from "../lib/use-time-zone";
import { Icon, Icons } from "./icons";

/**
 * "You have used this week's …": what is used up, when it comes back, what Pro
 * does, and one button. It sits above the page and takes nothing away: the text
 * the person was writing stays where it is, and so does the focus.
 */
export function TasteNotice() {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const taste = useSyncExternalStore(onTasteNotice, tasteNotice, () => null);
  return (
    // Above an open sheet, whose button may be what was refused.
    // The live region is there before its text, or it is often not read out.
    <div
      role="status"
      data-testid="taste-notice"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(max(134px+env(safe-area-inset-bottom),152px)+var(--notice-room,0px))] z-[125] flex justify-center rail:bottom-[calc(24px+var(--notice-room,0px))]"
    >
      {taste && (
        <div className="pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-card border border-hairline bg-surface-panel p-4 shadow-menu">
          <div className="min-w-0 flex-1">
            <p className="text-role-body text-ink [word-break:keep-all]">
              {t(`taste.used.${taste.kind}`, {
                limit: String(taste.limit),
                day: tasteDay(taste.resetsAt, locale, timeZone),
              })}
            </p>
            <Link
              href="/billing"
              onClick={dismissTasteNotice}
              className="focus-ring mt-3 inline-flex min-h-11 items-center rounded-control bg-accent-solid px-5 text-role-label font-semibold text-accent-solid-ink hover:bg-accent-solid-hover"
            >
              {t("taste.seePro")}
            </Link>
          </div>
          <button
            type="button"
            onClick={dismissTasteNotice}
            aria-label={t("common.dismiss")}
            className="focus-ring -mr-2 -mt-2 inline-flex size-11 shrink-0 items-center justify-center rounded-control text-ink-2"
          >
            <Icon icon={Icons.close} />
          </button>
        </div>
      )}
    </div>
  );
}

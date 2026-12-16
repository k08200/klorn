"use client";

/**
 * Brief (shell-ia.md §3.3, §4.1; SHELL_V3) — the day's stored briefing as one
 * paragraph under Needs you, with "Full brief" opening /today/brief. It takes
 * over the briefing half of the old Today Assistant card. Reading it calls no
 * model: the briefing is read as stored. Before the first one exists it says
 * when it arrives, or how to switch it on — never an empty box.
 */

import { useT } from "../../lib/i18n";
import { dayOneCopy } from "./assistant-column";
import { BlockError, BlockLink, CARD_CLASS, LinesSkeleton } from "./block";
import { briefLink } from "./needs-you-model";
import { useBriefing } from "./use-today-data";

const HEADING_ID = "today-brief";

export function TodayBrief({ className = "" }: { className?: string }) {
  const { t } = useT();
  const briefing = useBriefing(true);
  const preview = briefing.status?.note?.preview?.trim() ?? "";
  const link = briefLink({
    hasPreview: preview.length > 0,
    scheduled: briefing.status?.automation.enabled === true,
  });
  return (
    <section
      aria-labelledby={HEADING_ID}
      className={`${CARD_CLASS} flex min-w-0 flex-col px-4 pt-3 ${className}`}
    >
      <h2 id={HEADING_ID} className="text-role-body font-semibold text-ink">
        {t("today.v3.brief.title")}
      </h2>
      {briefing.loading && <LinesSkeleton lines={3} label={t("today.briefing.loading")} />}
      {briefing.failed && (
        <BlockError message={t("today.briefing.error")} onRetry={briefing.retry} />
      )}
      {!briefing.loading && !briefing.failed && (
        <>
          <p
            className={`mt-1 line-clamp-4 whitespace-pre-line text-role-body [word-break:keep-all] ${preview ? "text-ink" : "text-ink-3"}`}
          >
            {preview || dayOneCopy(briefing.status, t)}
          </p>
          <BlockLink href={link.href}>{t(link.labelKey)}</BlockLink>
        </>
      )}
    </section>
  );
}

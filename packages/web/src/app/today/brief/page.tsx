"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import AuthGuard from "../../../components/auth-guard";
import { useAuth } from "../../../lib/auth";
import { ASSISTANT_BRIEFING, TODAY_HOME } from "../../../lib/home";
import { useT } from "../../../lib/i18n";
import { BriefingView } from "../../assistant/briefing/briefing-view";
import { todayShellV3 } from "../needs-you-model";

/**
 * /today/brief — the Full brief (shell-ia.md §3.2; SHELL_V3): the briefing
 * page moved under Today, reached from the Brief paragraph's "Full brief".
 * While SHELL_V3 is off the route is dark and hands the visitor to the old
 * Briefing page (/assistant/briefing, which in turn falls back to the legacy
 * route when UNIFIED_HOME is off), query and hash kept.
 */
export default function FullBriefPage() {
  return (
    <AuthGuard>
      <FullBriefGate />
    </AuthGuard>
  );
}

function FullBriefGate() {
  const { user } = useAuth();
  const { t } = useT();
  const router = useRouter();
  const enabled = todayShellV3(user);
  useEffect(() => {
    if (!user || enabled) return;
    router.replace(`${ASSISTANT_BRIEFING}${window.location.search}${window.location.hash}`);
  }, [user, enabled, router]);
  if (!enabled) return null;
  return (
    <div className="flex w-full max-w-[calc(1120px+4rem)] flex-col px-4 md:px-8">
      <nav aria-label={t("today.v3.brief.breadcrumb")} className="pt-4">
        <Link
          href={TODAY_HOME}
          className="focus-ring inline-flex min-h-9 items-center gap-1 rounded-control text-role-label text-ink-3 hover:text-ink pointer-coarse:min-h-11"
        >
          <span aria-hidden="true">←</span>
          {t("nav.v2.today")}
        </Link>
      </nav>
      <BriefingView />
    </div>
  );
}

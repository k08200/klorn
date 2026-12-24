"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import AuthGuard from "../../components/auth-guard";
import { PeopleHome } from "../../components/people-home/people-home";
import { useAuth } from "../../lib/auth";
import { LEGACY_HOME } from "../../lib/home";
import { peopleHomeOn } from "../../lib/people-home";
import { todayShellV3 } from "./needs-you-model";
import { TodayV3View } from "./today-v3-view";
import { TodayView } from "./today-view";

/**
 * /today — the home under UNIFIED_HOME (productization plan P6). While the
 * flag is off the route is dark: it hands the visitor to the legacy home and
 * renders nothing of its own. Under SHELL_V3 (on top of UNIFIED_HOME) it is
 * the redesigned Today: Needs you, the Brief, then the rest (today-v3-view).
 */
export default function TodayPage() {
  return (
    <AuthGuard>
      <TodayGate />
    </AuthGuard>
  );
}

function TodayGate() {
  const { user } = useAuth();
  const router = useRouter();
  const enabled = user?.unifiedHome === true;
  useEffect(() => {
    if (user && !enabled) router.replace(LEGACY_HOME);
  }, [user, enabled, router]);
  if (!enabled) return null;
  if (peopleHomeOn(user)) return <PeopleHome />;
  return todayShellV3(user) ? <TodayV3View /> : <TodayView />;
}

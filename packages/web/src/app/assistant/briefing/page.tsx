"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "../../../lib/auth";
import { briefingRedirect, todayShellV3 } from "../../today/needs-you-model";
import { BriefingView } from "./briefing-view";

/**
 * /assistant/briefing — the hub layout gates the flag and the session. Under
 * SHELL_V3 the briefing lives under Today (shell-ia.md §3.2): this route then
 * forwards to /today/brief, query and hash kept, so old links and briefing
 * pushes still land.
 */
export default function AssistantBriefingPage() {
  const { user } = useAuth();
  const router = useRouter();
  const v3 = todayShellV3(user);
  useEffect(() => {
    const target = briefingRedirect(v3, window.location.search, window.location.hash);
    if (target) router.replace(target);
  }, [v3, router]);
  return v3 ? null : <BriefingView />;
}

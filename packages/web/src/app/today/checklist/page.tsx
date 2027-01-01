"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import AuthGuard from "../../../components/auth-guard";
import { useAuth } from "../../../lib/auth";
import { homePath } from "../../../lib/home";

const ChecklistPage = dynamic(() => import("./checklist-view").then((m) => m.ChecklistPage), {
  ssr: false,
});

/** /today/checklist (CHECKLIST_ENABLED). While the flag is off it hands the visitor to Home. */
export default function Page() {
  return (
    <AuthGuard>
      <ChecklistGate />
    </AuthGuard>
  );
}

function ChecklistGate() {
  const { user } = useAuth();
  const router = useRouter();
  const enabled = user?.checklist === true;
  useEffect(() => {
    if (user && !enabled) router.replace(homePath(user));
  }, [user, enabled, router]);
  return enabled ? <ChecklistPage /> : null;
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import AuthGuard from "../../components/auth-guard";
import { useAuth } from "../../lib/auth";
import { SettingsShell } from "./_sections/settings-shell";
import { settingsIndexTarget } from "./sections";
import { settingsPagesEnabled } from "./shell-v3";

/**
 * `/settings` on a phone is the list of pages (with LIQUID_GLASS). On a wider
 * screen, and for every link that carries a query or a fragment, it forwards to
 * the first section with both intact (sections.ts settingsIndexTarget). It is a
 * client redirect so the static export can serve it too; the server redirect it
 * replaces already reached the browser as a client-side navigation (Next
 * streamed it as NEXT_REDIRECT in a 200). It sits outside the `(sections)` group
 * so, as before, the redirect happens before AuthGuard runs on the section it
 * lands on.
 */

/** The router now and then never finishes a move it was given while the page starts. */
const STUCK_MS = 2_000;
/** From here on the section nav is a column beside the page (Tailwind's `md`). */
const WIDE = "(min-width: 768px)";

/** Null until the browser has said whether this can be the list at all. */
function useMayList(): boolean | null {
  const [mayList, setMayList] = useState<boolean | null>(null);
  useEffect(() => {
    const wide = window.matchMedia(WIDE);
    const read = () =>
      setMayList(!wide.matches && !window.location.search && !window.location.hash);
    read();
    wide.addEventListener("change", read);
    return () => wide.removeEventListener("change", read);
  }, []);
  return mayList;
}

export default function SettingsIndexPage() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const mayList = useMayList();
  const list = mayList === true && settingsPagesEnabled(user);
  const forward = mayList === false || (mayList === true && !loading && !list);
  useEffect(() => {
    if (!forward) return;
    const target = settingsIndexTarget(window.location.search, window.location.hash);
    router.replace(target);
    // This page is empty: rather a whole load than nothing at all.
    const stuck = window.setTimeout(() => window.location.replace(target), STUCK_MS);
    return () => window.clearTimeout(stuck);
  }, [forward, router]);
  if (!list) return null;
  return (
    <AuthGuard>
      <SettingsShell>{null}</SettingsShell>
    </AuthGuard>
  );
}

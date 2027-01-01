"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { settingsIndexTarget } from "./sections";

/**
 * `/settings` has no content of its own: it forwards to the first section with
 * the query string and fragment intact (sections.ts settingsIndexTarget). It
 * is a client redirect so the static export can serve it too; the server
 * redirect it replaces already reached the browser as a client-side
 * navigation (Next streamed it as NEXT_REDIRECT in a 200). It sits outside the
 * `(sections)` group so, as before, the redirect happens before AuthGuard runs
 * on the section it lands on.
 */

/** The router now and then never finishes a move it was given while the page starts. */
const STUCK_MS = 2_000;

export default function SettingsIndexPage() {
  const router = useRouter();
  useEffect(() => {
    const target = settingsIndexTarget(window.location.search, window.location.hash);
    router.replace(target);
    // This page is empty: rather a whole load than nothing at all.
    const stuck = window.setTimeout(() => window.location.replace(target), STUCK_MS);
    return () => window.clearTimeout(stuck);
  }, [router]);
  return null;
}

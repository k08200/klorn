import type { Metadata } from "next";
import type { ReactNode } from "react";

// The sign-in screen has no business in a search result: a visitor who finds
// Klorn through Google should land on klorn.ai, not on a form. Google had it at
// average position 5.3 with 86 impressions and 0 clicks over the 90 days to
// 2026-11-29, plus query-string variants of it (?lp= / ?mode=register / ?next=)
// filed as duplicates. `follow` stays on so the links out of this page (privacy,
// terms) keep their crawl path. page.tsx is a client component and cannot export
// metadata, so it lives in this layout.
export const metadata: Metadata = {
  title: "Sign in - Klorn",
  robots: { index: false, follow: true },
};

export default function LoginLayout({ children }: { children: ReactNode }) {
  return children;
}

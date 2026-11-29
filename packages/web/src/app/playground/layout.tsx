import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TIER_COUNT } from "@/lib/tiers";

const TITLE = "Klorn Playground — see how Klorn sorts one email";
// No key in the pitch: the share card is what an external post previews, and
// the sort is free by default now (#1686). Bringing a key is still offered on
// the page, as the alternative rather than the price of entry.
const DESCRIPTION = `Try Klorn's ${TIER_COUNT}-lane email firewall without signing in — no API key needed. Paste an email and see which lane Klorn's real judge puts it in, and the four scores that decided it.`;

// Own OpenGraph/Twitter card so a shared /playground link previews as the demo
// (not the generic homepage it would inherit from the root layout). metadataBase
// + the og image come from the root layout; this just overrides the copy.
export const metadata: Metadata = {
  // Self-referencing canonical. klorn.ai decorates every app link with the
  // first-touch attribution params (?lp= / ?utm_* / ?ref=, lib/attribution.ts),
  // so Google crawled hundreds of query variants of this one page and filed them
  // as "Duplicate without user-selected canonical" (237 URLs in Search Console on
  // 2026-11-29, first seen 2026-09-04). An absolute path resolves against
  // metadataBase (https://app.klorn.ai) and drops the query, so every variant
  // points at the one indexable URL. Attribution still works: the params are read
  // client-side, the canonical only tells crawlers which URL is the page.
  alternates: { canonical: "/playground" },
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/playground",
    type: "website",
    images: [{ url: "/brand/og-image.png?v=k3", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["/brand/og-image.png?v=k3"],
  },
};

export default function PlaygroundLayout({ children }: { children: ReactNode }) {
  return children;
}

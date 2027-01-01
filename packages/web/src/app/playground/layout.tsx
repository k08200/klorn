import "../people-home.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

const TITLE = "Klorn Playground — see how Klorn sorts one email";
// No key in the pitch: the share card is what an external post previews, and
// the sort is free by default now (#1686). Bringing a key is still offered on
// the page, as the alternative rather than the price of entry.
const DESCRIPTION =
  "Try Klorn on one email without signing in — no API key needed. Paste it and see whether it needs you, and why.";

// Own OpenGraph/Twitter card so a shared /playground link previews as the demo
// (not the generic homepage it would inherit from the root layout). metadataBase
// + the og image come from the root layout; this just overrides the copy.
export const metadata: Metadata = {
  // Self-canonical: collapses the ?lp= / ?utm_* / ?ref= variants klorn.ai
  // appends to every app link. See web-app-canonical.test.ts for why.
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

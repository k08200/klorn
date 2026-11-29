import type { Metadata } from "next";
import Link from "next/link";
import RefundPolicy from "../../components/refund-policy";

export const metadata: Metadata = {
  // Self-referencing canonical. klorn.ai decorates every app link with the
  // first-touch attribution params (?lp= / ?utm_* / ?ref=, lib/attribution.ts),
  // so Google crawled hundreds of query variants of this one page and filed them
  // as "Duplicate without user-selected canonical" (237 URLs in Search Console on
  // 2026-11-29, first seen 2026-09-04). An absolute path resolves against
  // metadataBase (https://app.klorn.ai) and drops the query, so every variant
  // points at the one indexable URL. Attribution still works: the params are read
  // client-side, the canonical only tells crawlers which URL is the page.
  alternates: { canonical: "/refund" },
  title: "Refund Policy - Klorn",
  description: "Klorn Pro cancellation and refund policy.",
};

const updatedAt = "October 17, 2026";

export default function RefundPage() {
  return (
    <main id="main" className="min-h-screen sky-bg text-ink">
      <nav className="mx-auto flex max-w-4xl items-center justify-between px-6 py-5">
        <Link href="/" className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-control bg-[#f5f0e8]">
            <img src="/brand/mark.svg?v=matte2" alt="" className="h-9 w-9" />
          </div>
          <span className="text-lg font-bold tracking-tight">Klorn</span>
        </Link>
        <div className="flex items-center gap-5 text-role-body text-ink-mid">
          <Link href="/terms" className="transition hover:text-ink">
            Terms
          </Link>
          <Link href="/privacy" className="transition hover:text-ink">
            Privacy
          </Link>
          <Link href="/login" className="transition hover:text-ink">
            Log in
          </Link>
        </div>
      </nav>

      <article className="mx-auto max-w-4xl px-6 py-14">
        <p className="text-role-body font-medium uppercase tracking-[0.18em] text-accent-deep">
          REFUND POLICY
        </p>
        <h1 className="mt-4 max-w-3xl text-role-page text-ink">Cancellation and Refunds</h1>
        <p className="mt-5 max-w-2xl text-role-body leading-6 text-ink-mid">
          Last updated: {updatedAt}. This policy is also part of the{" "}
          <Link href="/terms#billing-cancellation-and-refunds" className="underline">
            Klorn Terms of Service
          </Link>
          .
        </p>

        <div className="mt-12 space-y-3 text-role-body leading-7 text-ink-mid">
          <RefundPolicy />
        </div>
      </article>
    </main>
  );
}

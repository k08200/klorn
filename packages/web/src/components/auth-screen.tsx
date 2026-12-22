"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useT } from "../lib/i18n";

interface AuthScreenProps {
  title: ReactNode;
  description?: string;
  children: ReactNode;
}

export default function AuthScreen({ title, description, children }: AuthScreenProps) {
  const { locale } = useT();
  return (
    <main id="main" className="glass-auth pt-safe">
      <div className="auth-frame">
        <header>
          <a
            className="glass-logo focus-ring"
            href={locale === "en" ? "https://klorn.ai/" : `https://klorn.ai/${locale}/`}
          >
            Klorn
          </a>
        </header>
        <div className="auth-card rise">
          <h1>{title}</h1>
          {description && (
            <p className="mb-5 text-center text-role-body text-ink-mid">{description}</p>
          )}
          {children}
        </div>
        <AuthFooter />
      </div>
    </main>
  );
}

function AuthFooter() {
  const { t, locale } = useT();
  const linkClass =
    "focus-ring inline-flex min-h-11 items-center rounded-control text-ink-mid transition-colors duration-120 ease-fluid hover:text-ink";
  return (
    <footer className="flex shrink-0 flex-col gap-1 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 text-role-caption text-ink-mid sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <a
        href={
          locale === "en" ? "https://klorn.ai/security/" : `https://klorn.ai/${locale}/security/`
        }
        target="_blank"
        rel="noopener noreferrer"
        className={`${linkClass} text-pretty underline decoration-line-strong underline-offset-2`}
      >
        {t("auth.trustLine")}
      </a>
      <nav aria-label={t("auth.legalNav")} className="flex shrink-0 items-center gap-4">
        <Link href="/privacy" className={linkClass}>
          {t("auth.privacy")}
        </Link>
        <Link href="/terms" className={linkClass}>
          {t("auth.terms")}
        </Link>
      </nav>
    </footer>
  );
}

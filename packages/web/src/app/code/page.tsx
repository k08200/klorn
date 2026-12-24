"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import AuthGuard from "../../components/auth-guard";
import { PAGE_SHELL } from "../../components/page-shell";
import { useT } from "../../lib/i18n";
import { CodeCopy } from "./code-copy";

/**
 * /code?mail=<id>: where "Copy code" on a notification lands. The URL names the
 * mail only; the code comes from a signed-in request and stays on this page.
 */
function CodePage() {
  const { t } = useT();
  const mailId = useSearchParams().get("mail") ?? "";
  return (
    <div className={PAGE_SHELL}>
      <h1 className="text-role-page text-ink">{t("codeCopy.title")}</h1>
      <CodeCopy key={mailId} mailId={mailId} />
    </div>
  );
}

export default function Page() {
  return (
    <AuthGuard>
      <Suspense>
        <CodePage />
      </Suspense>
    </AuthGuard>
  );
}

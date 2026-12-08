"use client";

import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import { detectInAppBrowser } from "../lib/in-app-browser";

// Shown on the login / connect surfaces when the page is running inside an
// embedded in-app browser (KakaoTalk, Naver, Instagram, ...). Google blocks
// OAuth there with `403: disallowed_useragent`, so we tell the user to reopen
// the page in a real browser and give them a one-tap copy of the URL.
export default function InAppBrowserNotice() {
  // Detect on the client only — `navigator` is undefined during SSR, and a
  // client-only initial value of null matches the server render (no hydration
  // mismatch). The banner appears after mount if a WebView is detected.
  const [appName, setAppName] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { t } = useT();

  useEffect(() => {
    setAppName(detectInAppBrowser());
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  if (!appName) return null;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      // Clipboard API is blocked in some WebViews — the instructions below
      // still let the user open the menu manually, so fail quietly here.
      setCopied(false);
    }
  };

  return (
    <div
      role="alert"
      className="mb-4 rounded-control border border-state-warn-line bg-state-warn-bg px-3 py-3 text-role-caption leading-5 text-state-warn-ink"
    >
      <p className="font-semibold">{t("inAppBrowser.title")}</p>
      <p className="mt-1">
        {t("inAppBrowser.body.before", { app: appName })}{" "}
        <span className="font-mono">403: disallowed_useragent</span>
        {t("inAppBrowser.body.middle")}{" "}
        <span className="font-medium">{t("inAppBrowser.openInBrowser")}</span>{" "}
        {t("inAppBrowser.body.after")}
      </p>
      <button
        type="button"
        onClick={copyLink}
        className="focus-ring mt-2 inline-flex min-h-11 items-center rounded-control border border-state-warn-line px-3 text-role-caption font-medium underline-offset-2 hover:underline"
      >
        {copied ? t("inAppBrowser.copied") : t("inAppBrowser.copy")}
      </button>
    </div>
  );
}

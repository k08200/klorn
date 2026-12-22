"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import AuthStatus from "../../../components/auth/auth-status";
import { McpConsentScreen } from "../../../components/mcp-consent-screen";
import { getStoredAuthToken } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import {
  type ConsentDetails,
  type ConsentPermission,
  type ConsentProblem,
  consentHandles,
  consentViewOutcome,
  decisionOutcome,
  MCP_CONSENT_SIGN_IN_HREF,
  mcpOAuthApiBase,
  readConsentHandle,
} from "../../../lib/mcp-oauth-consent";
import { browserSessionStorage } from "../../../lib/pending-handle-store";

/**
 * Where an MCP OAuth authorisation lands (step A7): Claude or ChatGPT sent the
 * browser to the API's /authorize, which parked the request, set a binding
 * cookie on the API host, and redirected here with `#request=<handle>`.
 *
 * Every call goes to the OAuth issuer host from the build switch (never the
 * URL), with this browser's session and `credentials: "include"` so the
 * binding cookie travels. No session yet: the handle waits in this tab's
 * sessionStorage while the user signs in through the normal web sign-in, which
 * returns here. Leaving uses location.replace, so the consent page does not
 * stay in history.
 */

const API_BASE = mcpOAuthApiBase(process.env.NEXT_PUBLIC_MCP_OAUTH_API_URL, {
  allowLoopbackHttp: process.env.NODE_ENV !== "production",
});

type View =
  | { readonly kind: "working" }
  | { readonly kind: "ready"; readonly handle: string; readonly details: ConsentDetails }
  | { readonly kind: "leaving"; readonly client: string }
  | ConsentProblem;

const MESSAGES: Record<ConsentProblem["kind"], string> = {
  signIn: "mcpConsent.signIn",
  wrongBrowser: "mcpConsent.wrongBrowser",
  needsPro: "mcpConsent.needsPro",
  expired: "mcpConsent.expired",
  unavailable: "mcpConsent.unavailable",
  failed: "mcpConsent.failed",
};

const ACTIONS: Partial<Record<ConsentProblem["kind"], { href: string; label: string }>> = {
  signIn: { href: MCP_CONSENT_SIGN_IN_HREF, label: "mcpConsent.signInToContinue" },
  needsPro: { href: "/billing", label: "mcpConsent.seePlans" },
};

async function callConsentApi(
  base: string,
  path: string,
  token: string,
  payload?: unknown,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}/api/mcp-oauth${path}`, {
    method: payload === undefined ? "GET" : "POST",
    credentials: "include",
    // The API never redirects these calls; refusing one keeps the session token
    // from following a redirect anywhere.
    redirect: "error",
    headers: {
      Authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body: unknown = await res.json().catch(() => null);
  return { status: res.status, body };
}

/**
 * The handle to use now: a fresh one in the fragment wins (and is removed from
 * the address bar), else the one kept while this tab signed in. Without a
 * session the fragment's handle is stored for after sign-in.
 */
function handleToUse(token: string | null): { handle: string | null; waiting: boolean } {
  const storage = browserSessionStorage();
  const now = Date.now();
  const fromHash = readConsentHandle(window.location.hash);
  window.history.replaceState(null, "", window.location.pathname);
  if (!token) {
    if (fromHash) consentHandles.store(storage, fromHash, now);
    return { handle: null, waiting: consentHandles.has(storage, now) };
  }
  if (fromHash) {
    consentHandles.clear(storage);
    return { handle: fromHash, waiting: false };
  }
  return { handle: consentHandles.take(storage, now), waiting: false };
}

export default function McpOAuthConsentPage() {
  const { t } = useT();
  const started = useRef(false);
  // Two clicks in one tick would both pass the `busy` check; a ref does not wait for a render.
  const deciding = useRef(false);
  const [view, setView] = useState<View>({ kind: "working" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!API_BASE) {
      // Switched off: drop the handle from the address bar, keep nothing.
      window.history.replaceState(null, "", window.location.pathname);
      return setView({ kind: "unavailable" });
    }
    const token = getStoredAuthToken();
    const { handle, waiting } = handleToUse(token);
    if (!handle || !token) return setView({ kind: waiting ? "signIn" : "expired" });
    callConsentApi(API_BASE, `/requests/${handle}`, token)
      .then(({ status, body }) => {
        const outcome = consentViewOutcome(status, body);
        if (outcome.kind === "signIn")
          consentHandles.store(browserSessionStorage(), handle, Date.now());
        setView(
          outcome.kind === "ready" ? { kind: "ready", handle, details: outcome.details } : outcome,
        );
      })
      .catch(() => setView({ kind: "failed" }));
  }, []);

  const decide = useCallback(
    (approve: boolean, permission: ConsentPermission) => {
      const token = getStoredAuthToken();
      if (view.kind !== "ready" || !API_BASE || !token || deciding.current) return;
      const { handle, details } = view;
      deciding.current = true;
      setBusy(true);
      callConsentApi(API_BASE, `/requests/${handle}/decision`, token, { approve, permission })
        .then(({ status, body }) => {
          const outcome = decisionOutcome(status, body, details.client.redirectHost);
          // The session lapsed with the screen open: the API refused before taking
          // the request, so keep the handle for after sign-in.
          if (outcome.kind === "signIn") {
            consentHandles.store(browserSessionStorage(), handle, Date.now());
          }
          if (outcome.kind !== "navigate") return setView(outcome);
          setView({ kind: "leaving", client: details.client.label });
          window.location.replace(outcome.url);
        })
        .catch(() => setView({ kind: "failed" }))
        .finally(() => {
          deciding.current = false;
          setBusy(false);
        });
    },
    [view],
  );

  if (view.kind === "working") return <AuthStatus label={t("mcpConsent.working")} />;
  if (view.kind === "leaving")
    return <AuthStatus label={t("mcpConsent.leaving", { client: view.client })} />;
  if (view.kind === "ready")
    return <McpConsentScreen details={view.details} busy={busy} onDecide={decide} />;

  const action = ACTIONS[view.kind];
  return (
    <main
      id="main"
      className="glass-status flex min-h-dvh flex-col items-center justify-center gap-5 bg-surface-panel px-4 text-ink"
    >
      <img src="/brand/mark.svg?v=matte2" alt="" className="h-9 w-9" />
      <p role="status" className="max-w-md text-center text-role-label text-ink-mid">
        {t(MESSAGES[view.kind])}
      </p>
      {action ? (
        <Link
          href={action.href}
          className="focus-ring inline-flex min-h-11 items-center justify-center rounded-control bg-accent-solid px-5 text-role-label font-medium text-accent-solid-ink transition hover:bg-accent-solid-hover"
        >
          {t(action.label)}
        </Link>
      ) : null}
    </main>
  );
}

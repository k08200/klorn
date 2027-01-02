"use client";

/**
 * First run, step 1 — "Bring in your accounts" (productization plan P8).
 *
 * The grid shows only what GET /api/providers/available offers. Pressing a
 * tile runs the connect flow Settings already uses, unchanged: the OAuth start
 * helpers for Google and Microsoft, and Settings' own credential forms (in a
 * Sheet) for Naver, iCloud and the app-password presets — each provider its
 * own form, posting to its own routes. No credential is handled in this file.
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { ICloudImapSection } from "../../../components/icloud-imap-section";
import { ImapPresetSection } from "../../../components/imap-preset-section";
import {
  isEntitlementRefusal,
  MailAccountProGate,
} from "../../../components/mail-account-pro-gate";
import { NaverImapSection } from "../../../components/naver-imap-section";
import Button from "../../../components/ui/button";
import { Sheet } from "../../../components/ui/sheet";
import { Skeleton, SkeletonGroup } from "../../../components/ui/skeleton";
import { startGoogleConnect, startLinkInbox, startLinkOutlookInbox } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { imapPresetFor } from "../../../lib/imap-presets";
import { isNativeShell } from "../../../lib/native/shell";
import {
  type ConnectResult,
  forgetConnect,
  markConnectStarted,
} from "../../../lib/onboarding-return";
import { queryKeys } from "../../../lib/query-keys";
import { captureClientError } from "../../../lib/sentry";
import type { ConnectedAccountsState } from "../../../lib/use-connected-accounts";
import {
  canAddMailAccount,
  type FormSheet,
  formSheetFor,
  hasPrimaryGoogle,
  type ProviderTile,
  providerTiles,
} from "./model";
import { ProviderTileCard } from "./provider-tile";
import { ReturnNotice } from "./return-notice";
import { useProviderAvailability } from "./use-provider-availability";

type Translate = (key: string, vars?: Record<string, string>) => string;

/** The sheet's title and description: Naver and iCloud have their own, a preset names itself. */
function sheetCopy(sheet: FormSheet | null, t: Translate): { title: string; body: string } {
  const preset = sheet ? imapPresetFor(sheet) : null;
  if (preset) {
    return {
      title: t("onboardingV2.sheet.preset.title", { provider: preset.label }),
      body: t("onboardingV2.sheet.preset.body", { provider: preset.label }),
    };
  }
  if (sheet === "ICLOUD") {
    return {
      title: t("onboardingV2.sheet.icloud.title"),
      body: t("onboardingV2.sheet.icloud.body"),
    };
  }
  return { title: t("onboardingV2.sheet.naver.title"), body: t("onboardingV2.sheet.naver.body") };
}

interface ConnectStepProps {
  accounts: ConnectedAccountsState;
  /** The result of an OAuth connect that just came back, if any. */
  returned: ConnectResult | null;
  onDismissReturned: () => void;
  onContinue: () => void;
  onSkip: () => void;
}

export function ConnectStep(props: ConnectStepProps) {
  const { accounts, returned, onDismissReturned, onContinue, onSkip } = props;
  const { t } = useT();
  const { googleNeedsReconnect, user } = useAuth();
  const queryClient = useQueryClient();
  const availability = useProviderAvailability();
  const [sheet, setSheet] = useState<FormSheet | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  // The server refused a start with the second-account gate.
  const [proRefused, setProRefused] = useState(false);
  // The start request has answered and the browser is leaving for the
  // provider: the tiles stay inert until this page is shown again (a return
  // through the back/forward cache does not remount it).
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const onShow = () => setLeaving(false);
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // `entitled` is server-computed (true while the paywall is off).
  const canAdd = canAddMailAccount(user?.entitled !== false, accounts.accounts);
  const tiles = providerTiles(availability.providers, accounts.accounts, canAdd);
  const connected = accounts.accounts.length > 0;
  const refreshAccounts = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.email.inboxes() });

  // useMutation so a second press cannot start a second OAuth flow before the
  // browser has left for the provider.
  const oauth = useMutation({
    mutationFn: (tile: ProviderTile): Promise<void> => {
      const provider = tile.provider === "OUTLOOK" ? "OUTLOOK" : "GOOGLE";
      // In a native shell the consent screen opens in the system browser and
      // never returns to this view, so there is nothing to come back to.
      if (!isNativeShell()) markConnectStarted(provider);
      if (provider === "OUTLOOK") return startLinkOutlookInbox();
      return hasPrimaryGoogle(accounts.accounts) ? startLinkInbox() : startGoogleConnect();
    },
    onMutate: () => {
      setStartError(null);
      setProRefused(false);
      onDismissReturned();
    },
    onSuccess: () => {
      if (!isNativeShell()) setLeaving(true);
    },
    onError: (err, tile) => {
      forgetConnect();
      if (err instanceof Error && isEntitlementRefusal(err.message)) {
        setProRefused(true);
        return;
      }
      captureClientError(err, { scope: "onboarding-v2.connect", provider: tile.provider });
      setStartError(t("onboardingV2.connect.failed"));
    },
  });

  const onAction = (tile: ProviderTile) => {
    if (tile.kind === "form") {
      setStartError(null);
      setProRefused(false);
      // Each form provider opens its own sheet; one this client has no form for opens none.
      setSheet(formSheetFor(tile.provider));
      return;
    }
    oauth.mutate(tile);
  };
  const sheetPreset = sheet ? imapPresetFor(sheet) : null;
  const copy = sheetCopy(sheet, t);
  // "Done" only once there is something done; before that the sheet has its close button.
  const sheetConnected = accounts.accounts.some((account) => account.provider === sheet);

  const closeSheet = () => {
    setSheet(null);
    refreshAccounts();
  };

  return (
    <section aria-labelledby="onboarding-connect-title">
      <h1
        id="onboarding-connect-title"
        tabIndex={-1}
        className="text-role-page text-ink outline-none"
      >
        {t("onboardingV2.connect.title")}
      </h1>
      <p className="mt-2 max-w-xl text-role-body text-ink-mid">{t("onboardingV2.connect.body")}</p>

      <div className="mt-6 flex flex-col gap-3">
        {googleNeedsReconnect && (
          <p
            role="status"
            className="rounded-control border border-notice-border bg-notice-bg px-4 py-3 text-role-body text-notice-ink"
          >
            <span className="font-semibold text-notice-ink-strong">
              {t("reconnect.googleExpiredTitle")}
            </span>{" "}
            {t("reconnect.googleExpiredBody")}
          </p>
        )}
        {returned && <ReturnNotice result={returned} onDismiss={onDismissReturned} />}
        {proRefused && <MailAccountProGate />}
        {startError && (
          <p
            role="alert"
            className="rounded-control border border-state-danger-line bg-state-danger-bg px-4 py-3 text-role-body text-state-danger-ink"
          >
            {startError}
          </p>
        )}
      </div>

      <ProviderGrid
        loading={availability.loading || accounts.loading}
        failed={availability.failed || accounts.failed}
        onRetry={() => {
          availability.retry();
          accounts.retry();
        }}
      >
        {tiles.map((tile) => (
          <ProviderTileCard
            key={tile.provider}
            tile={tile}
            busy={(oauth.isPending || leaving) && oauth.variables?.provider === tile.provider}
            disabled={oauth.isPending || leaving}
            onAction={onAction}
          />
        ))}
      </ProviderGrid>

      <p className="mt-4 text-role-caption text-ink-muted">{t("onboardingV2.connect.lanesNote")}</p>

      <div className="mt-8 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <Button variant="ghost" onClick={onSkip}>
          {t("onboardingV2.connect.skip")}
        </Button>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
          {!connected && (
            <p id="onboarding-continue-hint" className="text-role-caption text-ink-muted">
              {t("onboardingV2.connect.continueHint")}
            </p>
          )}
          <Button
            size="lg"
            disabled={!connected}
            aria-describedby={connected ? undefined : "onboarding-continue-hint"}
            onClick={onContinue}
          >
            {t("onboardingV2.continue")}
          </Button>
        </div>
      </div>

      <Sheet
        open={sheet !== null}
        onClose={closeSheet}
        title={copy.title}
        description={copy.body}
        closeLabel={t("onboardingV2.sheet.close")}
        footer={
          sheetConnected ? (
            <Button variant="secondary" onClick={closeSheet}>
              {t("onboardingV2.sheet.done")}
            </Button>
          ) : undefined
        }
      >
        {sheet === "NAVER" && <NaverImapSection embedded onChanged={refreshAccounts} />}
        {sheet === "ICLOUD" && <ICloudImapSection embedded onChanged={refreshAccounts} />}
        {sheetPreset && (
          <ImapPresetSection
            key={sheetPreset.provider}
            preset={sheetPreset}
            embedded
            onChanged={refreshAccounts}
          />
        )}
      </Sheet>
    </section>
  );
}

interface ProviderGridProps {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  children: ReactNode;
}

/** The grid, or what stands in for it: nothing is drawn that the server did not offer. */
function ProviderGrid({ loading, failed, onRetry, children }: ProviderGridProps) {
  const { t } = useT();
  if (loading) {
    return (
      <SkeletonGroup
        label={t("onboardingV2.connect.loading")}
        className="mt-4 grid gap-3 sm:grid-cols-2"
      >
        <Skeleton variant="block" height="h-36" />
        <Skeleton variant="block" height="h-36" />
      </SkeletonGroup>
    );
  }
  if (failed) {
    return (
      <div
        role="alert"
        className="mt-4 flex flex-wrap items-center gap-3 rounded-control border border-line bg-surface-panel px-4 py-3"
      >
        <p className="min-w-0 flex-1 text-role-body text-ink">
          {t("onboardingV2.connect.loadError")}
        </p>
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {t("onboardingV2.retry")}
        </Button>
      </div>
    );
  }
  return <ul className="mt-4 grid gap-3 sm:grid-cols-2">{children}</ul>;
}

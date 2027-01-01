"use client";

/**
 * The SHELL_V3 settings sections that differ from the legacy ones
 * (shell-ia.md §6.1). Each reuses the legacy panels; what is new is the
 * Density row, account labels, the shortcut list and the Quick Ask switch.
 */

import { useId, useState, useSyncExternalStore } from "react";
import AppearanceSection from "../../../../components/appearance-section";
import Kbd from "../../../../components/ui/kbd";
import Switch from "../../../../components/ui/switch";
import Tabs from "../../../../components/ui/tabs";
import { useAuth } from "../../../../lib/auth";
import { useT } from "../../../../lib/i18n";
import { fourStatesOn } from "../../../../lib/mail-state";
import {
  densityV3Enabled,
  setDensity,
  useCoarsePointer,
  usePlatform,
} from "../../../../lib/platform";
import { AccountsSection } from "../accounts-section";
import { LaunchAtLoginRow } from "../launch-at-login-row";
import { NotificationsSection } from "../notifications-section";
import { ProfilePanel } from "../profile-panel";
import { ProfilePhotoPanel } from "../profile-photo-panel";
import { SecurityPanel } from "../security-panel";
import { PANEL, SECTION_TITLE } from "../shared";
import { WindowFrameRow } from "../window-frame-row";
import { AccountLabelsForm } from "./account-labels-form";
import {
  DENSITY_CHOICES,
  DENSITY_STORAGE_KEY,
  type DensityChoice,
  densityChoiceFromStored,
  QUICK_ASK_EVENT,
  QUICK_ASK_HOTKEY,
  QUICK_ASK_STORAGE_KEY,
  quickAskEnabledFromStored,
  shortcutGroups,
  storedDensityFor,
  storedQuickAskFor,
} from "./app-prefs";

// ─── You ─────────────────────────────────────────────────────────────────

/** Profile & sign-in: name, then password and sessions. */
export function ProfileSection() {
  return (
    <>
      <ProfilePanel fields="identity" />
      <ProfilePhotoPanel />
      <SecurityPanel />
    </>
  );
}

/** Appearance & language: theme, density, then language and time zone. */
export function AppearanceV3Section() {
  const { t } = useT();
  return (
    <>
      <section className="mb-8">
        <h2 className={SECTION_TITLE}>{t("settings.section.appearance")}</h2>
        <div className={`${PANEL} divide-y divide-hairline`}>
          <div className="p-5">
            <AppearanceSection />
          </div>
          {densityV3Enabled() && <DensityRow />}
        </div>
      </section>
      <ProfilePanel fields="locale" />
    </>
  );
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Density (founder decision F2): Automatic, Compact or Comfortable. Writes
 * `klorn.density` and re-stamps `data-density` on <html> (lib/platform
 * setDensity), so the change shows at once. Shown only while DENSITY_V3 is
 * on: with it off every device renders the default density and the choice
 * would do nothing. Absent on touch for the same reason: touch is always
 * comfortable.
 */
function DensityRow() {
  const { t } = useT();
  const { density } = usePlatform();
  const coarsePointer = useCoarsePointer();
  const [choice, setChoice] = useState<DensityChoice>(() =>
    densityChoiceFromStored(readStored(DENSITY_STORAGE_KEY)),
  );
  const descId = useId();
  if (coarsePointer) return null;
  const tabs = DENSITY_CHOICES.map((id) => ({ id, label: t(`settings.density.${id}`) }));
  return (
    <div className="flex flex-col gap-2 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-role-body text-ink">{t("settings.density.title")}</p>
        <p id={descId} className="mt-0.5 text-role-caption text-ink-2">
          {choice === "auto"
            ? t("settings.density.autoDesc", { density: t(`settings.density.now.${density}`) })
            : t("settings.density.desc")}
        </p>
      </div>
      <Tabs
        tabs={tabs}
        active={choice}
        onChange={(id) => {
          const next = id as DensityChoice;
          setChoice(next);
          setDensity(storedDensityFor(next));
        }}
        ariaLabel={t("settings.density.title")}
      />
    </div>
  );
}

/** Notifications without "Start at sign-in", which moved to Keyboard & app. */
export function NotificationsV3Section() {
  return <NotificationsSection launchAtLogin={false} />;
}

// ─── Mail & AI ───────────────────────────────────────────────────────────

/** Accounts: the account names first, then every connection panel. */
export function AccountsV3Section() {
  const { t } = useT();
  return (
    <>
      <section className="mb-8" aria-labelledby="account-labels-heading">
        <h2 id="account-labels-heading" className={SECTION_TITLE}>
          {t("accountLabels.title")}
        </h2>
        <div className={`${PANEL} p-5`}>
          <p className="mb-4 max-w-2xl text-role-body text-ink-2">
            {t("accountLabels.settingsDesc")}
          </p>
          <AccountLabelsForm submitLabel={t("accountLabels.save")} />
        </div>
      </section>
      <AccountsSection />
    </>
  );
}

/** Keyboard & app: Quick Ask, start at sign-in, title bar (desktop shell), shortcuts. */
export function KeyboardAppSection() {
  const { t } = useT();
  const { isDesktopShell } = usePlatform();
  return (
    <>
      {isDesktopShell && (
        <section className="mb-8">
          <h2 className={SECTION_TITLE}>{t("settings.app.desktopTitle")}</h2>
          <div className={`${PANEL} divide-y divide-hairline`}>
            <QuickAskRow />
            <LaunchAtLoginRow />
            <WindowFrameRow />
          </div>
        </section>
      )}
      <ShortcutsPanel />
    </>
  );
}

function subscribeQuickAsk(onChange: () => void): () => void {
  window.addEventListener(QUICK_ASK_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(QUICK_ASK_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const quickAskSnapshot = () => quickAskEnabledFromStored(readStored(QUICK_ASK_STORAGE_KEY));

/**
 * Quick Ask (README F3): the global hotkey that opens a small ask window from
 * any app. ON by default. Only the desktop shell registers a global hotkey,
 * so the row is shown only there; the shell reads the same storage key and
 * listens for `klorn:quick-ask-pref`.
 */
function QuickAskRow() {
  const { t } = useT();
  const enabled = useSyncExternalStore(subscribeQuickAsk, quickAskSnapshot, () => true);
  const descId = useId();
  const toggle = (next: boolean) => {
    try {
      window.localStorage.setItem(QUICK_ASK_STORAGE_KEY, storedQuickAskFor(next));
    } catch {
      // Storage blocked: the event still tells a listening shell for this run.
    }
    window.dispatchEvent(new CustomEvent(QUICK_ASK_EVENT, { detail: { enabled: next } }));
  };
  return (
    <div className="flex items-start justify-between gap-4 p-5">
      <div>
        <h3 className="font-medium">{t("settings.quickAsk.title")}</h3>
        <p id={descId} className="text-role-body text-ink-2">
          {t("settings.quickAsk.desc")} <Kbd keys={QUICK_ASK_HOTKEY} />
        </p>
      </div>
      <Switch
        checked={enabled}
        onChange={toggle}
        label={t("settings.quickAsk.title")}
        hideLabel
        describedBy={descId}
        className="shrink-0"
      />
    </div>
  );
}

/** Every shortcut that works for this person, grouped as in the `?` sheet. */
function ShortcutsPanel() {
  const { t } = useT();
  const { user } = useAuth();
  const groups = shortcutGroups({
    triage: user?.keyboardTriage === true,
    unifiedHome: user?.unifiedHome === true,
    states: fourStatesOn(user),
    forward: user?.webForward === true,
  });
  return (
    <section className="mb-8" aria-labelledby="shortcuts-heading">
      <h2 id="shortcuts-heading" className={SECTION_TITLE}>
        {t("settings.shortcuts.title")}
      </h2>
      <div className={`${PANEL} space-y-6 p-5`}>
        {user?.keyboardTriage !== true && (
          <p className="text-role-body text-ink-2">{t("settings.shortcuts.basicOnly")}</p>
        )}
        {groups.map(({ group, rows }) => (
          <section key={group} aria-labelledby={`settings-shortcuts-${group}`}>
            <h3 id={`settings-shortcuts-${group}`} className="mb-2 text-role-label text-ink-2">
              {t(`keys.group.${group}`)}
            </h3>
            <dl className="divide-y divide-hairline">
              {rows.map((row) => (
                <div key={row.labelKey} className="flex items-center justify-between gap-4 py-2">
                  <dt className="text-role-body text-ink [word-break:keep-all]">
                    {t(row.labelKey)}
                  </dt>
                  <dd className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    {row.keys.map((keys) => (
                      <Kbd key={keys} keys={keys} />
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </section>
  );
}

/**
 * Settings: the account (the sidebar's profile block on phones and the rail:
 * name, "Owner · Acme" or the plan, teammates; then the team card and its
 * members for a member of an organization), Accounts & sources, app language (this app only —
 * notification language is the server's and lives under Notifications),
 * appearance, notifications, the plan, legal links, the version, sign out and
 * account deletion (App Store 5.1.1(v): self-service, reachable in the app).
 */
import { useEffect, useState } from "react";
import { useInboxes, useMe } from "../../api/queries";
import { useBillingStatus, useOrg } from "../../api/queries-hub";
import { useAppLock } from "../../app/AppLock";
import { shortcutsHelpRequest } from "../../app/requests";
import { useTheme } from "../../app/theme";
import { useSession } from "../../auth/session";
import { signOutDevice } from "../../auth/sign-out";
import {
  AGENT_MODE,
  APP_VERSION,
  CONNECTED_APPS,
  LANE_RULES,
  PROFILE_DATA,
  SPAM_BLOCK,
  TEAM_ADMIN,
} from "../../config";
import { isLocale, LOCALE_NAMES, LOCALES } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import {
  ProfileIdentity,
  TeamCard,
  TeamMembers,
  useProfileSubtitle,
} from "../../layout/sidebar-parts";
import { openExternal } from "../../platform/external";
import { type PushPermission, pushPermission } from "../../platform/push";
import type { SettingsSection } from "../../router/routes";
import { Icon } from "../../ui/Icon";
import { SkeletonRows } from "../../ui/StateView";
import { Switch } from "../../ui/Switch";
import { AgentModeScreen } from "./AgentModeScreen";
import { BlockedSendersScreen } from "./BlockedSendersScreen";
import { ConnectedAppsScreen, useConnectedApps } from "./ConnectedAppsScreen";
import { DeleteAccountScreen } from "./DeleteAccountScreen";
import { LaneRulesScreen } from "./LaneRulesScreen";
import { NotificationsScreen } from "./NotificationsScreen";
import { PlansScreen } from "./PlansScreen";
import { ProfileScreen } from "./ProfileScreen";
import { HELP_URL, PRIVACY_URL, SettingsBack, SettingsRow, TERMS_URL } from "./parts";
import { planLabel } from "./plans-model";
import { blockedSendersOpen } from "./sections";
import { TeamScreen, useTeam } from "./TeamScreen";
import "./settings.css";

function SettingsHome() {
  const { t, locale, override, setOverride } = useI18n();
  const { choice, setChoice } = useTheme();
  const { signOut } = useSession();
  const me = useMe();
  const inboxes = useInboxes();
  const billing = useBillingStatus();
  const apps = useConnectedApps();
  const lock = useAppLock();
  const org = useOrg(me.data?.teams === true);
  const subtitle = useProfileSubtitle(me.data, org.view);
  const [permission, setPermission] = useState<PushPermission>("unsupported");
  useEffect(() => {
    void pushPermission().then(setPermission);
  }, []);
  const user = me.data;
  const accounts = inboxes.data?.inboxes.filter(
    (i) => i.kind === "linked" || user?.googleConnected !== false,
  ).length;

  return (
    <div className="settings">
      <SettingsBack to={{ name: "today" }} label={t("tab.today")} />
      <h1 className="screen-title">{t("settings.title")}</h1>

      {user ? (
        <section className="set-profile card" aria-label={t("settings.profile")}>
          <ProfileIdentity
            user={user}
            subtitle={subtitle}
            members={org.members}
            size="settings"
            email
          />
        </section>
      ) : null}

      {org.view ? (
        <section className="set-team" aria-label={t("sidebar.team.title")}>
          <TeamCard view={org.view} members={org.members} />
          <div className="set-team__members card">
            <TeamMembers view={org.view} org={org} />
          </div>
          {TEAM_ADMIN ? (
            <ul className="set-list card">
              <SettingsRow
                icon="calendar"
                label={t("sidebar.team.settings")}
                to={{ name: "settings", section: "team" }}
              />
            </ul>
          ) : null}
        </section>
      ) : null}

      <ul className="set-list card">
        {PROFILE_DATA ? (
          <SettingsRow
            icon="people"
            label={t("profile.title")}
            to={{ name: "settings", section: "profile" }}
          />
        ) : null}
        <SettingsRow
          icon="mail"
          label={t("accounts.title")}
          value={
            accounts === undefined ? undefined : t("settings.accountsCount", { count: accounts })
          }
          to={{ name: "accounts" }}
        />
        {apps.open ? (
          <SettingsRow
            icon="lock"
            label={t("apps.title")}
            to={{ name: "settings", section: "connected-apps" }}
          />
        ) : null}
        {LANE_RULES ? (
          <SettingsRow
            icon="mail"
            label={t("rules.title")}
            to={{ name: "settings", section: "lane-rules" }}
          />
        ) : null}
        {blockedSendersOpen(SPAM_BLOCK, user) ? (
          <SettingsRow
            icon="alert"
            label={t("blocks.title")}
            to={{ name: "settings", section: "blocked-senders" }}
          />
        ) : null}
      </ul>

      <section className="set-group" aria-labelledby="set-app">
        <h2 id="set-app" className="section-label set-group__title">
          {t("settings.group.app")}
        </h2>
        <ul className="set-list card">
          <li className="set-row">
            <label className="set-row__control">
              <Icon name="globe" size={20} className="set-row__icon" />
              <span className="set-row__label">{t("accounts.language")}</span>
              <select
                className="set-row__select"
                value={override ?? "device"}
                onChange={(e) => setOverride(isLocale(e.target.value) ? e.target.value : null)}
              >
                <option value="device">
                  {t("accounts.theme.system")} ({LOCALE_NAMES[locale]})
                </option>
                {LOCALES.map((l) => (
                  <option key={l} value={l}>
                    {LOCALE_NAMES[l]}
                  </option>
                ))}
              </select>
            </label>
          </li>
          <li className="set-row set-row--stack">
            <span className="set-row__control set-row__control--static">
              <Icon name="assistant" size={20} className="set-row__icon" />
              <span className="set-row__label" id="theme-label">
                {t("accounts.theme")}
              </span>
            </span>
            <div className="segmented set-theme" role="radiogroup" aria-labelledby="theme-label">
              {(["system", "light", "dark"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={choice === c}
                  className="segmented__item"
                  onClick={() => setChoice(c)}
                >
                  {t(`accounts.theme.${c}`)}
                </button>
              ))}
            </div>
          </li>
          <SettingsRow
            icon="bell"
            label={t("settings.notifications")}
            value={
              permission === "unsupported"
                ? undefined
                : t(
                    permission === "granted"
                      ? "settings.push.on"
                      : permission === "denied"
                        ? "settings.push.off"
                        : "settings.push.ask",
                  )
            }
            to={{ name: "settings", section: "notifications" }}
          />
          {AGENT_MODE ? (
            <SettingsRow
              icon="assistant"
              label={t("agent.title")}
              to={{ name: "settings", section: "assistant" }}
            />
          ) : null}
          <SettingsRow
            icon="info"
            label={t("settings.keys")}
            onClick={() => shortcutsHelpRequest.request()}
          />
          {lock?.support?.available ? (
            <li className="set-row">
              <label className="set-row__control set-row__control--toggle">
                <Icon name="lock" size={20} className="set-row__icon" />
                <span className="set-row__stack">
                  <span className="set-row__label">{t("settings.lock.label")}</span>
                  <span className="set-row__hint">
                    {t("settings.lock.hint", { method: t(`lock.method.${lock.support.method}`) })}
                  </span>
                </span>
                <Switch checked={lock.preference} onChange={(on) => void lock.setPreference(on)} />
              </label>
            </li>
          ) : null}
        </ul>
      </section>

      <section className="set-group" aria-labelledby="set-plan">
        <h2 id="set-plan" className="section-label set-group__title">
          {t("settings.group.plan")}
        </h2>
        <ul className="set-list card">
          <SettingsRow
            icon="card"
            label={t("plans.title")}
            value={planLabel(t, billing.data?.planName ?? user?.plan)}
            to={{ name: "settings", section: "plans" }}
          />
        </ul>
      </section>

      <section className="set-group" aria-labelledby="set-about">
        <h2 id="set-about" className="section-label set-group__title">
          {t("settings.group.about")}
        </h2>
        <ul className="set-list card">
          <SettingsRow
            icon="lock"
            label={t("welcome.privacy")}
            onClick={() => void openExternal(PRIVACY_URL)}
            external
          />
          <SettingsRow
            icon="doc"
            label={t("welcome.terms")}
            onClick={() => void openExternal(TERMS_URL)}
            external
          />
          <SettingsRow
            icon="info"
            label={t("sidebar.menu.help")}
            onClick={() => void openExternal(HELP_URL)}
            external
          />
          <SettingsRow icon="info" label={t("settings.version")} value={APP_VERSION} />
        </ul>
      </section>

      <button
        type="button"
        className="button button--quiet settings__signout"
        onClick={() => signOutDevice(signOut)}
      >
        {t("accounts.signOut")}
      </button>
      <ul className="set-list card">
        <SettingsRow
          icon="trash"
          label={t("settings.delete.title")}
          to={{ name: "settings", section: "delete-account" }}
          danger
        />
      </ul>
    </div>
  );
}

/** The same condition as the row; its address alone shows Settings. */
function BlockedSendersSection() {
  const { t } = useI18n();
  const me = useMe();
  if (SPAM_BLOCK && me.isPending) return <SkeletonRows rows={3} label={t("state.loading")} />;
  return blockedSendersOpen(SPAM_BLOCK, me.data) ? <BlockedSendersScreen /> : <SettingsHome />;
}

/** Outside a team its address shows Settings. */
function TeamSection() {
  const { t } = useI18n();
  const { org, pending } = useTeam();
  if (org.view) return <TeamScreen view={org.view} org={org} />;
  return pending ? <SkeletonRows rows={3} label={t("team.loading")} /> : <SettingsHome />;
}

/** While the server has no connected apps, its address alone shows Settings. */
function ConnectedAppsSection() {
  const { t } = useI18n();
  const { query, open } = useConnectedApps();
  if (CONNECTED_APPS && query.isPending) return <SkeletonRows rows={2} label={t("apps.loading")} />;
  return open ? <ConnectedAppsScreen /> : <SettingsHome />;
}

export function SettingsScreen({ section }: { section?: SettingsSection }) {
  return (
    <div className="screen settings-screen">
      {section === "notifications" ? (
        <NotificationsScreen />
      ) : section === "assistant" && AGENT_MODE ? (
        <AgentModeScreen />
      ) : section === "plans" ? (
        <PlansScreen />
      ) : section === "profile" && PROFILE_DATA ? (
        <ProfileScreen />
      ) : section === "blocked-senders" ? (
        <BlockedSendersSection />
      ) : section === "team" && TEAM_ADMIN ? (
        <TeamSection />
      ) : section === "connected-apps" ? (
        <ConnectedAppsSection />
      ) : section === "lane-rules" && LANE_RULES ? (
        <LaneRulesScreen />
      ) : section === "delete-account" ? (
        <DeleteAccountScreen />
      ) : (
        <SettingsHome />
      )}
    </div>
  );
}

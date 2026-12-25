/**
 * What the assistant may do in the background: on or off, and how much without
 * asking (SHADOW / SUGGEST / AUTO: delegation, not a lane). The server's own
 * setting (GET / PATCH /api/automations). Nothing is shown as changed until
 * the server has said so, and Auto asks first.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { isApiError } from "../../api/client";
import { useMe } from "../../api/queries";
import { hk, useNotificationSettings, useOrg } from "../../api/queries-hub";
import type { NotificationSettingsWire } from "../../api/wire";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticWarning } from "../../platform/haptics";
import { Sheet } from "../../ui/Sheet";
import { ProblemState, SkeletonRows } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { Switch } from "../../ui/Switch";
import { AGENT_MODE_TEXT, AGENT_MODES, type AgentMode, agentCap, agentModeOf } from "./agent-mode";
import { SettingsBack } from "./parts";

type AgentPatch = Pick<NotificationSettingsWire, "autonomousAgent" | "agentMode">;

export function AgentModeScreen() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const settings = useNotificationSettings();
  const me = useMe();
  const org = useOrg(me.data?.teams === true);
  const [saving, setSaving] = useState(false);
  const [askingAuto, setAskingAuto] = useState(false);

  const save = async (patch: AgentPatch) => {
    if (saving) return;
    setSaving(true);
    try {
      const next = await getServices().ep.settings.updateNotifications(patch);
      queryClient.setQueryData<NotificationSettingsWire>(hk.notifications, (old) => ({
        ...old,
        ...next,
      }));
    } catch (err) {
      hapticWarning();
      const unknown = isApiError(err) && err.isOffline;
      notify(t(unknown ? "agent.saveUnknown" : "settings.notify.saveFailed"), "error");
      // It may have gone through: show what the server has.
      if (unknown) void settings.refetch();
    } finally {
      setSaving(false);
    }
  };

  const data = settings.data;
  const on = data?.autonomousAgent === true;
  const mode = agentModeOf(data?.agentMode);
  const cap = agentCap(org.view?.org.agentModeCap);

  const pick = (next: AgentMode) => {
    if (next === mode || saving) return;
    if (next === "AUTO") setAskingAuto(true);
    else void save({ agentMode: next });
  };

  return (
    <div className="settings">
      <SettingsBack to={{ name: "settings" }} label={t("settings.title")} />
      <h1 className="screen-title">{t("agent.title")}</h1>
      <p className="settings__lede">{t("agent.lede")}</p>
      {!data ? (
        settings.isError ? (
          <ProblemState
            kind={isApiError(settings.error) && settings.error.isOffline ? "offline" : "error"}
            onRetry={() => void settings.refetch()}
          />
        ) : (
          <SkeletonRows rows={3} label={t("state.loading")} />
        )
      ) : (
        <div className="set-agent" aria-busy={saving}>
          <ul className="set-list card">
            <li className="set-row">
              <label className="set-row__control set-row__control--toggle">
                <span className="set-row__stack">
                  <span className="set-row__label">{t("agent.enabled")}</span>
                  <span className="set-row__hint">{t("agent.enabledHint")}</span>
                </span>
                <Switch checked={on} onChange={(next) => void save({ autonomousAgent: next })} />
              </label>
            </li>
          </ul>
          {on ? (
            <fieldset className="set-group set-agent__modes">
              <legend className="section-label set-group__title">{t("agent.modes")}</legend>
              <div className="set-list card">
                {AGENT_MODES.map((m) => (
                  <label key={m} className="set-row set-row__control set-agent__mode">
                    <input
                      type="radio"
                      name="agent-mode"
                      value={m}
                      checked={m === mode}
                      onChange={() => pick(m)}
                    />
                    <span className="set-row__stack">
                      <span className="set-row__label">{t(AGENT_MODE_TEXT[m].name)}</span>
                      <span className="set-row__hint">{t(AGENT_MODE_TEXT[m].does)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {cap ? (
            <p className="set-group__foot">
              {cap === "OFF"
                ? t("agent.cap.off")
                : t("agent.cap.mode", { mode: t(AGENT_MODE_TEXT[cap].name) })}
            </p>
          ) : null}
          <p className="set-group__foot">{t("agent.always")}</p>
        </div>
      )}
      <Sheet
        open={askingAuto}
        onClose={() => setAskingAuto(false)}
        title={t("agent.auto.title")}
        footer={
          <button
            type="button"
            className="sheet-cta"
            onClick={() => {
              setAskingAuto(false);
              void save({ agentMode: "AUTO" });
            }}
          >
            {t("agent.auto.confirm")}
          </button>
        }
      >
        <p className="blocked__desc">{t("agent.auto.body")}</p>
      </Sheet>
    </div>
  );
}

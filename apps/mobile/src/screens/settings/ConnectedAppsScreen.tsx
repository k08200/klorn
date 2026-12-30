/**
 * Connected apps: the apps (Claude, ChatGPT) that can read the user's mail and
 * calendar through Klorn, and how to disconnect one. It is how someone finds an
 * app they did not mean to connect, so a list that cannot load is an error, and
 * an app leaves the list only after the server confirmed it.
 */
import type { ConnectedAppWire } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { isApiError } from "../../api/client";
import { getServices } from "../../app/services";
import { CONNECTED_APPS } from "../../config";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess, hapticWarning } from "../../platform/haptics";
import { Sheet } from "../../ui/Sheet";
import { EmptyState, ProblemState, SkeletonRows } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { appsOff, readApps } from "./apps-model";
import { SettingsBack } from "./parts";

const KEY = ["connected-apps"] as const;

/** `open`: the build has the screen and the server has not said that it is off. */
export function useConnectedApps() {
  const query = useQuery({
    queryKey: KEY,
    queryFn: async ({ signal }) => readApps(await getServices().ep.connectedApps.list({ signal })),
    enabled: CONNECTED_APPS,
    staleTime: 0,
    retry: (count, err) => !appsOff(err) && count < 1,
    // A failed read is asked again by its button only: the screens that show it
    // replace each other, and a read on every mount would never end.
    retryOnMount: false,
  });
  return { query, open: CONNECTED_APPS && !query.isPending && !appsOff(query.error) };
}

export function ConnectedAppsScreen() {
  const { t, intlTag } = useI18n();
  const qc = useQueryClient();
  const { query } = useConnectedApps();
  const [open, setOpen] = useState(false);
  /** Kept through the sheet's exit. */
  const [asking, setAsking] = useState<ConnectedAppWire | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const when = (iso: string) =>
    new Intl.DateTimeFormat(intlTag, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(iso),
    );

  const disconnect = async (app: ConnectedAppWire) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await getServices().ep.connectedApps.disconnect(app.id);
      hapticSuccess();
      await qc.cancelQueries({ queryKey: KEY });
      qc.setQueryData<ConnectedAppWire[]>(KEY, (apps) => apps?.filter((a) => a.id !== app.id));
      notify(t("apps.disconnected", { name: app.name }));
      setOpen(false);
      void qc.invalidateQueries({ queryKey: KEY });
    } catch {
      // Asking again is safe: the server answers the same for one already ended.
      hapticWarning();
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings">
      <SettingsBack to={{ name: "settings" }} label={t("settings.title")} />
      <h1 className="screen-title">{t("apps.title")}</h1>
      <p className="settings__lede">{t("apps.lede")}</p>
      {query.data ? (
        <>
          {query.isError ? (
            <p className="blocked__error" role="alert">
              {t("apps.stale")}
            </p>
          ) : null}
          {query.data.length === 0 ? (
            <EmptyState title={t("apps.empty.title")} body={t("apps.empty.body")} />
          ) : (
            <ul className="set-list card" aria-label={t("apps.title")}>
              {query.data.map((app) => (
                <li key={app.id} className="set-row">
                  <div className="set-row__control">
                    <span className="set-row__stack">
                      <span className="set-row__label blocked__name">{app.name}</span>
                      <span className="set-row__hint">
                        {t(app.permission === "read_write" ? "apps.canWrite" : "apps.canRead")}
                      </span>
                      <span className="set-row__hint">
                        {t("apps.connected", { date: when(app.connectedAt) })}
                      </span>
                      <span className="set-row__hint">
                        {app.lastUsedAt
                          ? t("apps.lastUsed", { date: when(app.lastUsedAt) })
                          : t("apps.neverUsed")}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="blocked__unblock"
                      aria-label={t("apps.disconnect.aria", {
                        name: app.name,
                        date: when(app.connectedAt),
                      })}
                      onClick={() => {
                        setAsking(app);
                        setFailed(false);
                        setOpen(true);
                      }}
                    >
                      {t("apps.disconnect")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : query.isError ? (
        <>
          <ProblemState
            kind={isApiError(query.error) && query.error.isOffline ? "offline" : "error"}
            onRetry={() => void query.refetch()}
          />
          <p className="settings__lede">{t("apps.unknown")}</p>
        </>
      ) : (
        <SkeletonRows rows={2} label={t("apps.loading")} />
      )}
      <Sheet
        open={open}
        onClose={() => (busy ? undefined : setOpen(false))}
        title={t("apps.confirm.title", { name: asking?.name ?? "" })}
        subtitle={asking ? t("apps.connected", { date: when(asking.connectedAt) }) : undefined}
        closeButton
        footer={
          <>
            {failed ? (
              <p className="blocked__error" role="alert">
                {t("apps.error")}
              </p>
            ) : null}
            <button
              type="button"
              className="button button--danger"
              disabled={busy}
              onClick={() => asking && void disconnect(asking)}
            >
              {t("apps.disconnect")}
            </button>
          </>
        }
      >
        <p className="blocked__desc">{t("apps.confirm.body")}</p>
      </Sheet>
    </div>
  );
}

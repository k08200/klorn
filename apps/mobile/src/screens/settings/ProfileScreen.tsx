/**
 * Settings → Profile and data (VITE_PROFILE_DATA), as on the web: the name,
 * the password (a first one for an account made with Google or Apple) and a
 * copy of the data Klorn keeps. A changed password ends every session on the
 * server, so the app signs itself out and says why on Welcome.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { isApiError } from "../../api/client";
import { qk, useMe } from "../../api/queries";
import type { MeUser } from "../../api/wire";
import { getServices } from "../../app/services";
import { useSession } from "../../auth/session";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { sharePrivateFile } from "../../platform/device-file";
import { forgetPushToken } from "../../platform/push";
import { ProblemState } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { SettingsBack } from "./parts";
import {
  EXPORT_FILE,
  EXPORT_SLOT,
  NAME_MAX,
  PASSWORD_MAX,
  passwordFailure,
  passwordField,
  passwordProblem,
} from "./profile-model";

function FormError({ error, id }: { error: MessageKey | null; id?: string }) {
  const { t } = useI18n();
  return error ? (
    <p id={id} className="form-error" role="alert">
      {t(error)}
    </p>
  ) : null;
}

function NameForm({ user }: { user: MeUser }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [name, setName] = useState(user.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const errorId = useId();
  const saved = user.name ?? "";
  useEffect(() => setName(saved), [saved]);
  const next = name.trim();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !next || next === saved) return;
    setBusy(true);
    setError(null);
    try {
      await getServices().ep.settings.rename(next);
      // Only the name: this answer leaves out most of what /me carries.
      qc.setQueryData<MeUser>(qk.me, (me) => (me ? { ...me, name: next } : me));
      notify(t("profile.name.saved"));
    } catch (err) {
      const unknown = isApiError(err) && err.isOffline;
      setError(unknown ? "profile.unknown" : "profile.name.failed");
      if (unknown) void qc.invalidateQueries({ queryKey: qk.me });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="profile-form card" onSubmit={(e) => void save(e)}>
      <label className="form-field">
        <span className="form-field__label">{t("profile.name.label")}</span>
        <input
          type="text"
          autoComplete="name"
          maxLength={NAME_MAX}
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <FormError error={error} id={errorId} />
      <button
        type="submit"
        className="button button--quiet"
        disabled={busy || !next || next === saved}
      >
        {t(busy ? "profile.saving" : "profile.name.save")}
      </button>
    </form>
  );
}

function PasswordForm({ has, email }: { has: boolean; email: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { passwordChanged } = useSession();
  const hintId = useId();
  const newHintId = useId();
  const errorId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  const field = passwordField(error);
  /** What ties a field to its error; the new password's field also has its rule. */
  const tie = (name: "current" | "next" | "again") => {
    const wrong = field === name;
    const ids = [name === "next" ? newHintId : null, wrong ? errorId : null].filter(Boolean);
    return {
      name,
      "aria-invalid": wrong || undefined,
      "aria-describedby": ids.join(" ") || undefined,
    };
  };
  /** Says it, and goes to the field it is about. */
  const refuse = (why: MessageKey) => {
    setError(why);
    const name = passwordField(why);
    if (name) form.current?.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.focus();
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const problem = passwordProblem({ has, current, next, again });
    if (problem) {
      refuse(problem);
      return;
    }
    setError(null);
    setBusy(true);
    const { settings } = getServices().ep;
    try {
      if (has) {
        await settings.changePassword(current, next);
        // The server already dropped every session: no call would be answered now.
        await forgetPushToken(async () => {}).catch(() => {});
        await passwordChanged();
        return;
      }
      await settings.setPassword(next);
      setNext("");
      setAgain("");
      qc.setQueryData(PASSWORD_KEY, { hasPassword: true });
      notify(t("profile.password.set.done"));
    } catch (err) {
      const failure = passwordFailure(err);
      refuse(failure === "unknown" || failure === "ended" ? "profile.unknown" : failure);
      if (failure === "unknown" || failure === "ended") {
        // If it went through, or the session is over, this read signs the app out.
        void qc.invalidateQueries({ queryKey: qk.me });
        void qc.invalidateQueries({ queryKey: PASSWORD_KEY });
      }
    }
    setBusy(false);
  };

  return (
    <form ref={form} className="profile-form card" onSubmit={(e) => void save(e)}>
      {/* For the password manager: which account the new password belongs to. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <p id={hintId} className="form-field__hint">
        {t(has ? "profile.password.change.hint" : "profile.password.set.hint")}
      </p>
      {has ? (
        <>
          <label className="form-field">
            <span className="form-field__label">{t("profile.password.current")}</span>
            <input
              {...tie("current")}
              type="password"
              autoComplete="current-password"
              maxLength={PASSWORD_MAX}
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
          {field === "current" ? <FormError error={error} id={errorId} /> : null}
        </>
      ) : null}
      <label className="form-field">
        <span className="form-field__label">{t("profile.password.new")}</span>
        <input
          {...tie("next")}
          type="password"
          autoComplete="new-password"
          maxLength={PASSWORD_MAX}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <span id={newHintId} className="form-field__hint">
          {t("register.passwordHint")}
        </span>
      </label>
      {field === "next" ? <FormError error={error} id={errorId} /> : null}
      <label className="form-field">
        <span className="form-field__label">{t("profile.password.again")}</span>
        <input
          {...tie("again")}
          type="password"
          autoComplete="new-password"
          maxLength={PASSWORD_MAX}
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
      </label>
      {field === "again" ? <FormError error={error} id={errorId} /> : null}
      {field ? null : <FormError error={error} />}
      <button
        type="submit"
        className="button button--quiet"
        disabled={busy}
        aria-describedby={hintId}
      >
        {t(
          busy
            ? "profile.saving"
            : has
              ? "profile.password.change.save"
              : "profile.password.set.save",
        )}
      </button>
    </form>
  );
}

const PASSWORD_KEY = ["settings", "has-password"] as const;

function ExportData() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // Signed out, or gone from the page, while the copy was made: no file is written.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const data = await getServices().ep.settings.exportData();
      if (!here.current) return;
      await sharePrivateFile({
        blob: new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
        name: EXPORT_FILE,
        type: "application/json",
        key: EXPORT_SLOT,
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="profile-form card">
      <p className="form-field__hint">{t("profile.export.hint")}</p>
      <FormError error={failed ? "profile.export.failed" : null} />
      <button
        type="button"
        className="button button--quiet"
        disabled={busy}
        onClick={() => void run()}
      >
        {t(busy ? "profile.export.working" : "profile.export.action")}
      </button>
    </div>
  );
}

export function ProfileScreen() {
  const { t } = useI18n();
  const me = useMe();
  const password = useQuery({
    queryKey: PASSWORD_KEY,
    queryFn: ({ signal }) => getServices().ep.settings.hasPassword({ signal }),
    staleTime: 60_000,
  });
  return (
    <div className="settings">
      <SettingsBack to={{ name: "settings" }} label={t("settings.title")} />
      <h1 className="screen-title">{t("profile.title")}</h1>
      {me.data ? <NameForm user={me.data} /> : null}
      {me.data && (password.data || password.isError) ? (
        <section className="set-group" aria-labelledby="profile-password">
          <h2 id="profile-password" className="section-label set-group__title">
            {t("profile.password.title")}
          </h2>
          {password.data ? (
            <PasswordForm has={password.data.hasPassword} email={me.data.email} />
          ) : (
            <ProblemState kind="error" onRetry={() => void password.refetch()} compact />
          )}
        </section>
      ) : null}
      <section className="set-group" aria-labelledby="profile-export">
        <h2 id="profile-export" className="section-label set-group__title">
          {t("profile.export.title")}
        </h2>
        <ExportData />
      </section>
    </div>
  );
}

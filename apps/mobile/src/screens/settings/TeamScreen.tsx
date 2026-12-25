/**
 * Team: share free/busy or not, see everyone, and leave; the owner also invites
 * by email, takes an invite back and removes a member. Seats, billing, limits
 * and a new owner stay on the web. A team never sees a member's mail.
 */
import type { OrgInviteWire, OrgMemberWire } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { useMe } from "../../api/queries";
import { hk, type OrgState, useOrg } from "../../api/queries-hub";
import { getServices } from "../../app/services";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess, hapticWarning } from "../../platform/haptics";
import { useRouter } from "../../router/Router";
import { Sheet } from "../../ui/Sheet";
import { ProblemState, SkeletonRows } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { Switch } from "../../ui/Switch";
import { SettingsBack } from "./parts";
import { looksLikeEmail, teamErrorKey } from "./team-model";

type View = NonNullable<OrgState["view"]>;
type Asking = { kind: "remove"; member: OrgMemberWire } | { kind: "leave" };

const nameOf = (m: OrgMemberWire) => m.name?.trim() || m.email;

/** The user's organization; `pending` until it is known whether there is one. */
export function useTeam() {
  const me = useMe();
  const org = useOrg(me.data?.teams === true);
  return { org, pending: me.isPending || org.viewLoading };
}

export function TeamScreen({ view, org }: { view: View; org: OrgState }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { navigate } = useRouter();
  const shareId = useId();
  const [busy, setBusy] = useState(false);
  const [shareError, setShareError] = useState<MessageKey | null>(null);
  const [open, setOpen] = useState(false);
  /** Kept through the sheet's exit. */
  const [asking, setAsking] = useState<Asking | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const owner = view.me.role === "OWNER";

  /** One write at a time; whatever the answer, the team is read again. */
  const write = async (action: () => Promise<unknown>, fail: (key: MessageKey) => void) => {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      hapticSuccess();
      return true;
    } catch (err) {
      hapticWarning();
      fail(teamErrorKey(err));
      return false;
    } finally {
      await qc.invalidateQueries({ queryKey: hk.orgCurrent });
      setBusy(false);
    }
  };

  const share = (on: boolean) => {
    setShareError(null);
    void write(() => getServices().ep.orgs.shareFreeBusy(on), setShareError);
  };

  const ask = (what: Asking) => {
    setAsking(what);
    setError(null);
    setOpen(true);
  };

  const confirm = async () => {
    if (!asking) return;
    setError(null);
    const { orgs } = getServices().ep;
    if (asking.kind === "remove") {
      if (!(await write(() => orgs.removeMember(asking.member.membershipId), setError))) return;
      notify(t("team.removed", { name: nameOf(asking.member) }));
      setOpen(false);
      return;
    }
    if (!(await write(() => orgs.leave(), setError))) return;
    notify(t("team.left", { team: view.org.name }));
    setOpen(false);
    // The plan can change with the team.
    void qc.invalidateQueries();
    navigate({ name: "settings" }, { replace: true });
  };

  return (
    <div className="settings">
      <SettingsBack to={{ name: "settings" }} label={t("settings.title")} />
      <h1 className="screen-title">{view.org.name}</h1>
      <p className="settings__lede">{t("sidebar.team.privacy")}</p>

      <div className="set-list card">
        <label className="set-row__control set-row__control--toggle" htmlFor={shareId}>
          <span className="set-row__stack">
            <span className="set-row__label">{t("team.share")}</span>
            <span className="set-row__hint">{t("team.share.hint")}</span>
          </span>
          <Switch
            id={shareId}
            checked={view.me.sharesFreeBusy}
            disabled={busy}
            onChange={(on) => share(on)}
          />
        </label>
      </div>
      {shareError ? (
        <p className="blocked__error" role="alert">
          {t(shareError)}
        </p>
      ) : null}

      {owner ? <Invites busy={busy} write={write} /> : null}

      <section className="set-group" aria-labelledby="team-members">
        <h2 id="team-members" className="section-label set-group__title">
          {t("sidebar.team.members")}
          {org.members ? ` · ${org.members.length}` : ""}
        </h2>
        {org.members ? (
          <ul className="set-list card">
            {org.members.map((member) => (
              <li key={member.membershipId} className="set-row">
                <div className="set-row__control">
                  <span className="set-row__stack">
                    <span className="set-row__label blocked__name">
                      {nameOf(member)}
                      {member.isYou ? ` (${t("sidebar.team.you")})` : ""}
                    </span>
                    {member.name?.trim() ? (
                      <span className="set-row__hint blocked__name">{member.email}</span>
                    ) : null}
                    <span className="set-row__hint">
                      {member.role === "OWNER" ? `${t("sidebar.team.owner")} · ` : ""}
                      {t(
                        member.sharesFreeBusy ? "sidebar.team.sharing" : "sidebar.team.notSharing",
                      )}
                    </span>
                  </span>
                  {owner && member.role !== "OWNER" ? (
                    <button
                      type="button"
                      className="blocked__unblock"
                      disabled={busy}
                      aria-label={t("team.remove.aria", { name: nameOf(member) })}
                      onClick={() => ask({ kind: "remove", member })}
                    >
                      {t("team.remove")}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : org.membersFailed ? (
          <ProblemState kind="error" onRetry={org.retryMembers} />
        ) : (
          <SkeletonRows rows={3} label={t("team.loading")} />
        )}
      </section>

      {owner ? (
        <p className="settings__lede">{t("team.web")}</p>
      ) : (
        <button
          type="button"
          className="button button--quiet"
          disabled={busy}
          onClick={() => ask({ kind: "leave" })}
        >
          {t("team.leave")}
        </button>
      )}

      <Sheet
        open={open}
        onClose={() => (busy ? undefined : setOpen(false))}
        title={
          asking?.kind === "remove"
            ? t("team.remove.title", { name: nameOf(asking.member) })
            : t("team.leave.title", { team: view.org.name })
        }
        closeButton
        footer={
          <>
            {error ? (
              <p className="blocked__error" role="alert">
                {t(error)}
              </p>
            ) : null}
            <button
              type="button"
              className="button button--danger"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {t(asking?.kind === "remove" ? "team.remove" : "team.leave")}
            </button>
          </>
        }
      >
        <p className="blocked__desc">
          {t(asking?.kind === "remove" ? "team.remove.body" : "team.leave.body")}
        </p>
      </Sheet>
    </div>
  );
}

/** Owner only: invite by email, and the invites nobody has answered yet. */
function Invites({
  busy,
  write,
}: {
  busy: boolean;
  write: (action: () => Promise<unknown>, fail: (key: MessageKey) => void) => Promise<boolean>;
}) {
  const { t, intlTag } = useI18n();
  const errorId = useId();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const invites = useQuery({
    queryKey: hk.orgInvites,
    queryFn: ({ signal }) => getServices().ep.orgs.invites({ signal }),
    staleTime: 0,
  });
  const date = new Intl.DateTimeFormat(intlTag, { dateStyle: "medium" });

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!looksLikeEmail(address)) return setError("team.error.email");
    setError(null);
    if (!(await write(() => getServices().ep.orgs.invite(address), setError))) return;
    setEmail("");
    notify(t("team.invited", { email: address }));
  };

  const revoke = async (pending: OrgInviteWire) => {
    setError(null);
    if (await write(() => getServices().ep.orgs.revokeInvite(pending.id), setError)) {
      notify(t("team.revoked", { email: pending.email }));
    }
  };

  return (
    <section className="set-group" aria-labelledby="team-invite">
      <h2 id="team-invite" className="section-label set-group__title">
        {t("sidebar.team.invite")}
      </h2>
      <form className="team-invite" onSubmit={(e) => void invite(e)} noValidate>
        <label className="form-field">
          <span className="form-field__label">{t("team.email")}</span>
          <input
            type="email"
            inputMode="email"
            autoCapitalize="none"
            autoComplete="off"
            maxLength={254}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
            aria-invalid={error !== null || undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
        {error ? (
          <p id={errorId} className="blocked__error" role="alert">
            {t(error)}
          </p>
        ) : null}
        <button type="submit" className="button button--primary" disabled={busy || !email.trim()}>
          {t("team.invite")}
        </button>
      </form>
      {invites.data && invites.data.length > 0 ? (
        <>
          <h3 id="team-pending" className="section-label set-group__title team-pending">
            {t("team.pending")}
          </h3>
          <ul className="set-list card" aria-labelledby="team-pending">
            {invites.data.map((pending) => (
              <li key={pending.id} className="set-row">
                <div className="set-row__control">
                  <span className="set-row__stack">
                    <span className="set-row__label blocked__name">{pending.email}</span>
                    <span className="set-row__hint">
                      {t("team.expires", { date: date.format(new Date(pending.expiresAt)) })}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="blocked__unblock"
                    disabled={busy}
                    aria-label={t("team.revoke.aria", { email: pending.email })}
                    onClick={() => void revoke(pending)}
                  >
                    {t("team.revoke")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : invites.isError && !invites.data ? (
        <p className="blocked__error" role="alert">
          {t("team.pending.failed")}{" "}
          <button type="button" className="team-retry" onClick={() => void invites.refetch()}>
            {t("sidebar.retry")}
          </button>
        </p>
      ) : null}
    </section>
  );
}

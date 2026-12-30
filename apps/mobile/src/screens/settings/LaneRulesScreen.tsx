/**
 * Lane rules: mail from one address or one domain always goes to one lane.
 * A rule sorts new mail only; it never touches the mailbox or mail already here.
 */
import type { LiveTier, TierPinWire } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { isApiError } from "../../api/client";
import { useMe } from "../../api/queries";
import { getServices } from "../../app/services";
import { SPAM_BLOCK } from "../../config";
import type { MessageKey } from "../../i18n";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess, hapticWarning } from "../../platform/haptics";
import { useLinkProps } from "../../router/Router";
import { Icon } from "../../ui/Icon";
import { LaneOptions } from "../../ui/LaneOptions";
import { Sheet } from "../../ui/Sheet";
import { EmptyState, ProblemState, SkeletonRows } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { BLOCKS_KEY } from "../mail/block-model";
import { SettingsBack } from "./parts";
import {
  isBlocked,
  parseTarget,
  RULE_VALUE_MAX,
  refusedKey,
  ruleFor,
  ruleUnanswered,
  targetName,
} from "./rules-model";
import { blockedSendersOpen } from "./sections";

const KEY = ["mail", "lane-rules"] as const;

export function LaneRulesScreen() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const me = useMe();
  const formId = useId();
  const [open, setOpen] = useState(false);
  /** The rule being changed; null while adding one. Kept through the sheet's exit. */
  const [editing, setEditing] = useState<TierPinWire | null>(null);
  const [typed, setTyped] = useState("");
  const [lane, setLane] = useState<LiveTier | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const rules = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => getServices().ep.laneRules.list({ signal }),
    staleTime: 0,
  });
  const blocks = useQuery({
    queryKey: BLOCKS_KEY,
    queryFn: ({ signal }) => getServices().ep.senderBlocks.list({ signal }),
    enabled: blockedSendersOpen(SPAM_BLOCK, me.data),
    staleTime: 0,
  });
  const blockedLink = useLinkProps({ name: "settings", section: "blocked-senders" });

  const target = editing ?? parseTarget(typed);
  const existing = !editing && target ? ruleFor(rules.data ?? [], target) : undefined;

  const show = (rule: TierPinWire | null) => {
    setEditing(rule);
    setTyped("");
    setLane(rule?.tier ?? null);
    setError(null);
    setOpen(true);
  };

  const run = async (failed: MessageKey, write: () => Promise<MessageKey | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const refused = await write();
      if (refused) {
        hapticWarning();
        setError(refused);
        return;
      }
      hapticSuccess();
      setOpen(false);
    } catch (err) {
      hapticWarning();
      if (!ruleUnanswered(err)) {
        setError(failed);
        return;
      }
      notify(t("rules.error.unknown"), "info");
      setOpen(false);
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!lane) return;
    if (!target) return setError("rules.error.invalid");
    if (isBlocked(blocks.data ?? [], target)) return setError("rules.error.blocked");
    const { scope, value } = target;
    void run("rules.error.save", async () => {
      const refused = refusedKey(
        await getServices().ep.laneRules.save({ scope, value, tier: lane }),
        target,
      );
      if (!refused) notify(t("rules.saved", { target: targetName(target), lane }));
      return refused;
    });
  };

  const remove = (rule: TierPinWire) =>
    run("rules.error.delete", async () => {
      const { success } = await getServices().ep.laneRules.remove(rule.id);
      notify(success ? t("rules.deleted", { target: targetName(rule) }) : t("rules.error.gone"));
      return null;
    });

  return (
    <div className="settings">
      <SettingsBack to={{ name: "settings" }} label={t("settings.title")} />
      <h1 className="screen-title">{t("rules.title")}</h1>
      <p className="settings__lede">{t("rules.lede")}</p>
      {rules.data ? (
        <>
          {rules.data.length === 0 ? (
            <EmptyState title={t("rules.empty.title")} body={t("rules.empty.body")} />
          ) : (
            <ul className="set-list card" aria-label={t("rules.title")}>
              {rules.data.map((rule) => {
                const blocked = isBlocked(blocks.data ?? [], rule);
                const body = (
                  <>
                    <span className="set-row__stack">
                      <span className="set-row__label blocked__name">{targetName(rule)}</span>
                      {blocked ? <span className="set-row__hint">{t("rules.blocked")}</span> : null}
                    </span>
                    <span className={`rule__lane lane-ink--${rule.tier.toLowerCase()}`}>
                      {rule.tier}
                    </span>
                    <Icon
                      name="chevronRight"
                      size={14}
                      strokeWidth={2.2}
                      className="set-row__chevron"
                    />
                  </>
                );
                return (
                  <li key={rule.id} className="set-row">
                    {blocked ? (
                      <a className="set-row__control" {...blockedLink}>
                        {body}
                      </a>
                    ) : (
                      <button type="button" className="set-row__control" onClick={() => show(rule)}>
                        {body}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <button type="button" className="button button--primary" onClick={() => show(null)}>
            {t("rules.add")}
          </button>
        </>
      ) : rules.isError ? (
        <ProblemState
          kind={isApiError(rules.error) && rules.error.isOffline ? "offline" : "error"}
          onRetry={() => void rules.refetch()}
        />
      ) : (
        <SkeletonRows rows={3} label={t("rules.loading")} />
      )}
      <Sheet
        open={open}
        onClose={() => (busy ? undefined : setOpen(false))}
        title={t(editing ? "rules.edit" : "rules.add")}
        subtitle={editing ? targetName(editing) : undefined}
        closeButton
        initialFocus={() =>
          document.getElementById(editing ? `${formId}-${editing.tier}` : `${formId}-target`)
        }
        footer={
          <>
            {error ? (
              <p id={`${formId}-error`} className="blocked__error" role="alert">
                {t(error)}
              </p>
            ) : null}
            <button
              type="submit"
              form={formId}
              className="sheet-cta"
              disabled={busy || !lane || (editing ? lane === editing.tier : !typed.trim())}
            >
              {t("rules.save")}
            </button>
            {editing ? (
              <button
                type="button"
                className="rule__delete"
                disabled={busy}
                onClick={() => void remove(editing)}
              >
                {t("rules.delete")}
              </button>
            ) : null}
          </>
        }
      >
        <form id={formId} className="rule__form" onSubmit={save} noValidate>
          {editing ? null : (
            <label className="form-field" htmlFor={`${formId}-target`}>
              <span className="form-field__label">{t("rules.field")}</span>
              <input
                id={`${formId}-target`}
                type="text"
                inputMode="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                maxLength={RULE_VALUE_MAX}
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setError(null);
                }}
                aria-invalid={error !== null || undefined}
                aria-describedby={`${formId}-hint${error ? ` ${formId}-error` : ""}`}
              />
              <span id={`${formId}-hint`} className="form-field__hint rule__hint">
                {!target
                  ? t("rules.hint")
                  : existing
                    ? t("rules.replaces", { lane: existing.tier })
                    : t(target.scope === "domain" ? "rules.everyone" : "rules.only", {
                        target: targetName(target),
                      })}
              </span>
            </label>
          )}
          <LaneOptions name={formId} selected={lane} onSelect={setLane} />
        </form>
      </Sheet>
    </div>
  );
}

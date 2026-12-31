"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { byokLocked, isByokEntitlementRefusal, isEntitlementRefusal } from "../lib/entitlement";
import { useT } from "../lib/i18n";
import { modelNoticeKey, planOfModelKey } from "../lib/model-plan";
import { type OwnKeyState, ownKeyView } from "../lib/own-key-state";
import { captureClientError } from "../lib/sentry";
import { serverErrorMessage } from "../lib/server-error";
import { formatBillingDate } from "../lib/subscription";
import { useConfirm } from "./confirm-dialog";
import { ProFeatureNotice } from "./pro-feature-notice";
import Button from "./ui/button";
import ErrorAlert from "./ui/error-alert";
import { Input, Select } from "./ui/input";
import StatusChip from "./ui/status-chip";
import { useWorkModels, WorkModelsForm } from "./work-models-form";

interface CuratedModelOption {
  id: string;
  label: string;
  note: string;
  /** Sonnet/Opus: a non-entitled user talks in Haiku (api llm/model-catalog.ts). Absent on an older API. */
  requiresPro?: boolean;
}

interface ModelStatus {
  activeModel: string;
  hasAnthropicApiKey: boolean;
  hasGeminiApiKey: boolean;
  availableModels: CuratedModelOption[];
  /** Under the new plans: the ids this user may pick. Absent = `requiresPro` decides. */
  allowedModels?: string[];
  selectedModel: string | null;
  /** Whether the stored key works. Null or absent = nothing to say about it. */
  ownKey?: OwnKeyState | null;
}

// Single-key policy (2026-07-16 outage post-mortem): one BYOK slot. Since the
// Claude-only switch (2026-11-01) it is an Anthropic key — every surface Klorn
// pins runs on Claude. A second per-provider slot is exactly how a dead/free
// key ends up silently poisoning the provider chain. The legacy Gemini slot
// renders as remove-only while a stored key remains.
type Provider = "anthropic" | "gemini";

const ANTHROPIC = {
  id: "anthropic" as const,
  labelKey: "byok.anthropicLabel",
  placeholder: "sk-ant-…",
  // Same page the playground links to (app/playground/models.ts KEY_URL).
  helpUrl: "https://platform.claude.com/settings/keys",
  helpLabel: "platform.claude.com/settings/keys",
};

/** Qualifier keys for the curated catalog (packages/api/src/llm/model-catalog.ts). */
const MODEL_NOTE_KEY: Record<string, string> = {
  "claude-haiku-5-5": "byok.modelNote.fastest",
  "claude-sonnet-5": "byok.modelNote.balanced",
  "claude-opus-4-8": "byok.modelNote.mostCapable",
};

/**
 * The server's note is English ("Anthropic — recommended"). The provider half
 * is a name and stays; the qualifier comes from the UI language. An id the web
 * does not know keeps the server note as is.
 */
function modelNote(
  model: { id: string; note: string },
  t: (key: string, vars?: Record<string, string>) => string,
): string {
  const key = MODEL_NOTE_KEY[model.id];
  if (!key) return model.note;
  const provider = model.note.split(" — ")[0] ?? model.note;
  return t(key, { provider });
}

export function ByokKeysSection() {
  const { confirm } = useConfirm();
  const { t, locale } = useT();
  const { user } = useAuth();
  // BYOK is Pro: the server refuses to store a FREE user's key. `refused`
  // covers a stale `entitled` (and an older API that only refuses on save).
  const [refused, setRefused] = useState(false);
  const locked = byokLocked(user) || refused;
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<Provider, string>>({ anthropic: "", gemini: "" });
  // Per-provider busy so saving one key never locks the other's controls.
  const [busy, setBusy] = useState<Record<Provider, boolean>>({
    anthropic: false,
    gemini: false,
  });

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await apiFetch<ModelStatus>("/api/billing/models"));
    } catch (err) {
      captureClientError(err, { scope: "byok.status" });
      setError(t("byok.error.status"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const patchModels = useCallback(
    async (body: Record<string, string | boolean>, p: Provider) => {
      if (busy[p]) return;
      setBusy((s) => ({ ...s, [p]: true }));
      setError(null);
      try {
        await apiFetch("/api/billing/models", { method: "PATCH", body: JSON.stringify(body) });
        setInputs((s) => ({ ...s, [p]: "" }));
        await loadStatus();
      } catch (err) {
        if (isByokEntitlementRefusal(err)) {
          setRefused(true);
          return;
        }
        captureClientError(err, { scope: "byok.save" });
        setError(serverErrorMessage(err, t("byok.error.update")));
      } finally {
        setBusy((s) => ({ ...s, [p]: false }));
      }
    },
    [busy, loadStatus, t],
  );

  // Errors are handled inside patchModels; void the promise so the click
  // handlers stay synchronous (no floating promise).
  const saveKey = () => {
    const key = inputs.anthropic.trim();
    if (!key) return;
    void patchModels({ anthropicApiKey: key }, "anthropic");
  };

  const removeKey = async (p: Provider, label: string) => {
    const ok = await confirm({
      title: t("byok.confirmRemove.title", { provider: label }),
      message: t("byok.confirmRemove.message"),
      confirmLabel: t("byok.confirmRemove.confirm"),
      danger: true,
    });
    if (!ok) return;
    void patchModels(
      p === "anthropic" ? { clearAnthropicApiKey: true } : { clearGeminiApiKey: true },
      p,
    );
  };

  const [savingModel, setSavingModel] = useState(false);
  const saveModel = async (chatModel: string) => {
    if (savingModel) return;
    setSavingModel(true);
    setError(null);
    try {
      await apiFetch("/api/billing/models", {
        method: "PATCH",
        body: JSON.stringify({ chatModel }),
      });
      await loadStatus();
    } catch (err) {
      // Sonnet/Opus on Free: the expected Pro refusal, shown as the upgrade
      // notice under the picker rather than an error.
      if (isEntitlementRefusal(err)) {
        setRefused(true);
        return;
      }
      captureClientError(err, { scope: "byok.model" });
      setError(serverErrorMessage(err, t("byok.error.model")));
    } finally {
      setSavingModel(false);
    }
  };

  const key = ownKeyView(status?.ownKey);
  const workModels = useWorkModels();

  return (
    <section className="panel-elevated rounded-card border border-hairline bg-surface-panel p-5">
      <header className="mb-3">
        <h2 className="text-role-head text-ink">{t("byok.title")}</h2>
        <p className="mt-1 text-role-body text-ink-2">
          {t(locked ? "byok.bodyFree" : "byok.body")}
        </p>
        {!locked && <p className="mt-1 text-role-body text-ink-2">{t("byok.aiOnly")}</p>}
        {status?.activeModel && !workModels.view && (
          <p className="mt-2 text-role-caption text-ink-2">
            {t("byok.activeModel")} <span className="text-ink-2">{status.activeModel}</span>
          </p>
        )}
      </header>

      {loading || workModels.loading ? (
        <div className="text-role-caption text-ink-2">{t("common.loading")}</div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-control border border-hairline bg-surface-app p-3">
            {status?.hasAnthropicApiKey && (
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-role-body font-medium text-ink">{t(ANTHROPIC.labelKey)}</span>
                <StatusChip status={key.status} label={t(key.labelKey)} />
              </div>
            )}
            {/* Before the disabled field, so the reason is read first. */}
            {locked && !status?.hasAnthropicApiKey && (
              <ProFeatureNotice messageKey="proFeature.byok" className="mb-2" />
            )}
            {status?.hasAnthropicApiKey ? (
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-role-mono text-ink-2">{t("byok.stored")}</span>
                <Button
                  variant="danger"
                  className="min-h-11"
                  onClick={() => void removeKey("anthropic", "Anthropic")}
                  disabled={busy.anthropic}
                  loading={busy.anthropic}
                >
                  {t("common.remove")}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <Input
                    id="byok-key-anthropic"
                    label={t(ANTHROPIC.labelKey)}
                    type="password"
                    value={inputs.anthropic}
                    onChange={(e) => setInputs((s) => ({ ...s, anthropic: e.target.value }))}
                    placeholder={ANTHROPIC.placeholder}
                    autoComplete="off"
                    maxLength={512}
                    disabled={locked}
                  />
                </div>
                <Button
                  variant="primary"
                  onClick={saveKey}
                  disabled={locked || busy.anthropic || !inputs.anthropic.trim()}
                  loading={busy.anthropic}
                  className="min-h-11 shrink-0"
                >
                  {t("common.save")}
                </Button>
              </div>
            )}
            {status?.hasAnthropicApiKey && key.trouble && (
              <div className="mt-2 rounded-control border border-state-danger-line bg-state-danger-bg p-3 text-role-body text-ink">
                <p>
                  {t("byok.key.since", {
                    date: formatBillingDate(key.trouble.since, locale) ?? "",
                  })}{" "}
                  {t(key.trouble.reasonKey)}
                </p>
                <p className="mt-1">
                  {t("byok.key.meanwhile")} {t(key.trouble.nextKey)}
                </p>
              </div>
            )}
            <p className="mt-1.5 text-role-caption text-ink-2">
              {t("byok.anthropicHelp")}{" "}
              <a
                href={ANTHROPIC.helpUrl}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-11 w-fit items-center underline hover:text-ink"
              >
                {ANTHROPIC.helpLabel}
              </a>
            </p>
          </div>

          {status?.hasGeminiApiKey && (
            <div className="rounded-control border border-state-warn-line bg-state-warn-bg p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-role-body font-medium text-ink">
                  Google Gemini{" "}
                  <span className="text-role-caption text-state-warn-ink">{t("byok.legacy")}</span>
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-role-caption text-ink-2">{t("byok.geminiRetired")}</span>
                <Button
                  variant="danger"
                  className="min-h-11"
                  onClick={() => void removeKey("gemini", "Google Gemini")}
                  disabled={busy.gemini}
                  loading={busy.gemini}
                >
                  {t("common.remove")}
                </Button>
              </div>
            </div>
          )}
          {workModels.view && (
            <WorkModelsForm view={workModels.view} ownKey={status?.hasAnthropicApiKey === true} />
          )}
          {(() => {
            if (workModels.view) return null;
            const options = status?.availableModels ?? [];
            // Unpicked: show the model the chat surface actually runs
            // (CHAT_MODEL) when it is in the catalog, not merely index 0.
            const effective = options.some((m) => m.id === status?.activeModel)
              ? status?.activeModel
              : options[0]?.id;
            // Free talks in Haiku (LOCKED tiers): a Pro pick stored earlier is
            // ignored by the server, so the picker shows what actually answers.
            const pick = status?.selectedModel ?? effective;
            const allowed = status?.allowedModels;
            const closed = (m: CuratedModelOption) =>
              allowed ? !allowed.includes(m.id) : locked && m.requiresPro === true;
            const pickIsClosed = options.some((m) => m.id === pick && closed(m));
            const shown = pickIsClosed ? options.find((m) => !closed(m))?.id : pick;
            return (
              <div className="rounded-control border border-hairline bg-surface-app p-3">
                <Select
                  id="byok-model"
                  label={t("byok.assistantModel")}
                  disabled={savingModel}
                  value={shown ?? ""}
                  onChange={(e) => void saveModel(e.target.value)}
                >
                  {options.map((m) => (
                    <option key={m.id} value={m.id} disabled={closed(m)}>
                      {m.label} — {modelNote(m, t)}
                      {(allowed ? closed(m) : m.requiresPro === true)
                        ? ` · ${t(planOfModelKey(m.id, user))}`
                        : ""}
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-role-caption text-ink-2">{t("byok.assistantModelHelp")}</p>
                {options.some(closed) && (
                  <ProFeatureNotice messageKey={modelNoticeKey(user)} className="mt-2" />
                )}
              </div>
            );
          })()}
          {error && <ErrorAlert>{error}</ErrorAlert>}
        </div>
      )}
    </section>
  );
}

"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { isEntitlementRefusal } from "../lib/entitlement";
import { useT } from "../lib/i18n";
import { modelNoticeKey, planOfModelKey } from "../lib/model-plan";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import {
  parseWorkModels,
  RECOMMENDED,
  slowerOrFaster,
  sortsInAnother,
  type WorkModelChoice,
  type WorkModels,
} from "../lib/work-models";
import { ProFeatureNotice } from "./pro-feature-notice";
import { useToast } from "./toast";
import { Select } from "./ui/input";

const PATH = "/api/billing/work-models";

/** Null while the choice is not open to the user. */
export function useWorkModels(): { view: WorkModels | null; loading: boolean } {
  const query = useQuery({
    queryKey: queryKeys.billing.workModels(),
    retry: 1,
    queryFn: async () => {
      try {
        return await apiFetch<unknown>(PATH);
      } catch (err) {
        captureClientError(err, { scope: "work-models.read" });
        throw err;
      }
    },
  });
  return { view: parseWorkModels(query.data), loading: query.isPending };
}

/** One model for all AI work and, folded away, one per kind of work. */
export function WorkModelsForm({ view, ownKey }: { view: WorkModels; ownKey: boolean }) {
  const { t } = useT();
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const { choice, models, work } = view;
  const sorting = work.find((w) => w.kind === "sorting") ?? work[0];
  // Said out loud above once it matters; otherwise a quiet line at the picker.
  const sortingNoted = sortsInAnother(view);
  const labelOf = (id: string) => models.find((m) => m.id === id)?.label ?? id;

  const save = async (change: Partial<WorkModelChoice>) => {
    if (saving) return;
    setSaving(true);
    try {
      const answer = await apiFetch<unknown>(PATH, {
        method: "PUT",
        body: JSON.stringify({ ...choice, ...change }),
      });
      queryClient.setQueryData(queryKeys.billing.workModels(), answer);
      toast(t("workModels.saved"), "success");
    } catch (err) {
      if (!isEntitlementRefusal(err)) captureClientError(err, { scope: "work-models.save" });
      toast(t("workModels.error"), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-control border border-line-soft bg-surface-raised/70 p-3">
      <Select
        id="work-model-all"
        className="min-h-11"
        label={t("workModels.all")}
        disabled={saving}
        value={choice.all ?? ""}
        onChange={(e) => void save({ all: e.target.value || null })}
      >
        <option value="">{t("workModels.recommendedAll")}</option>
        <ModelOptions view={view} kind={sorting} ownKey={ownKey} />
      </Select>
      <p className="mt-1.5 text-role-caption text-ink-2">
        {t(ownKey ? "workModels.helpOwnKey" : "workModels.help")}
      </p>
      {sortingNoted && (
        <p className="mt-2 rounded-control border border-state-warn-line bg-state-warn-bg p-3 text-role-body text-ink">
          {t("workModels.sortingTested", { model: sorting.recommended.label })}
        </p>
      )}
      {models.some((m) => !m.allowed) && (
        <ProFeatureNotice messageKey={modelNoticeKey(user)} className="mt-2" />
      )}
      <details className="mt-2">
        <summary className="cursor-pointer py-3 text-role-body font-medium text-ink">
          {t("workModels.perKind")}
        </summary>
        <div className="mt-1 space-y-4">
          {work.map((kind) => (
            <div key={kind.kind}>
              <Select
                id={`work-model-${kind.kind}`}
                className="min-h-11"
                label={t(`workModels.kind.${kind.kind}`)}
                disabled={saving}
                value={choice[kind.kind] ?? ""}
                onChange={(e) => void save({ [kind.kind]: e.target.value || null })}
              >
                <option value="">
                  {t("workModels.sameAsAll", {
                    model: choice.all ? labelOf(choice.all) : kind.recommended.label,
                  })}
                </option>
                <option value={RECOMMENDED}>
                  {t("workModels.recommended", { model: kind.recommended.label })}
                </option>
                <ModelOptions view={view} kind={kind} ownKey={ownKey} />
              </Select>
              {kind.kind === "sorting" && !sortingNoted && (
                <p className="mt-1.5 text-role-caption text-ink-2">
                  {t("workModels.sortingTested", { model: kind.recommended.label })}
                </p>
              )}
            </div>
          ))}
          <p className="text-role-caption text-ink-2">{t("workModels.pictures")}</p>
        </div>
      </details>
    </div>
  );
}

/** The other models, each with how much faster it uses up the limit. */
function ModelOptions({
  view,
  kind,
  ownKey,
}: {
  view: WorkModels;
  kind: WorkModels["work"][number];
  ownKey: boolean;
}) {
  const { t } = useT();
  const { user } = useAuth();
  return view.models.map((model) => {
    const times = kind.times[model.id];
    const pace = slowerOrFaster(times);
    const words =
      pace && t(`workModels.${ownKey ? "cost" : "pace"}.${pace}`, { times: String(times) });
    return (
      <option key={model.id} value={model.id} disabled={!model.allowed}>
        {model.label}
        {words ? ` · ${words}` : ""}
        {model.allowed ? "" : ` · ${t(planOfModelKey(model.id, user))}`}
      </option>
    );
  });
}

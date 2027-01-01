"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import { isEntitlementRefusal } from "../lib/entitlement";
import { useT } from "../lib/i18n";
import { modelNoticeKey } from "../lib/model-plan";
import { openWhenLinked } from "../lib/open-when-linked";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { MODEL_ANCHOR, PLANS_ANCHOR } from "../lib/usage-person";
import {
  type AiModel,
  isEarlier,
  mainPick,
  parseWorkModels,
  pickFor,
  pickOf,
  QUESTION_KINDS,
  RECOMMENDED,
  WORK_KINDS,
  type WorkKind,
  type WorkModelChoice,
  type WorkModels,
} from "../lib/work-models";
import { Icon, Icons } from "./icons";
import { Select } from "./ui/input";

const PATH = "/api/billing/work-models";
/** The chat asks at every opening; a save writes its answer into the cache itself. */
const STALE_MS = 60_000;
const openAtAnchor = openWhenLinked(MODEL_ANCHOR);

/** Null while the choice is not open to the user. */
export function useWorkModels(): { view: WorkModels | null; loading: boolean } {
  const query = useQuery({
    queryKey: queryKeys.billing.workModels(),
    staleTime: STALE_MS,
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

/** `at`: the row the answer is said beside. */
type Save = (at: string, choice: WorkModelChoice) => Promise<void>;
type Said = { at: string; key: string } | null;

export function useSaveWorkModels(): { saving: boolean; said: Said; save: Save } {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const save: Save = async (at, choice) => {
    if (saving) return;
    setSaving(true);
    try {
      const answer = await apiFetch<unknown>(PATH, {
        method: "PUT",
        body: JSON.stringify(choice),
      });
      queryClient.setQueryData(queryKeys.billing.workModels(), answer);
      setSaid({ at, key: "workModels.saved" });
    } catch (err) {
      if (!isEntitlementRefusal(err)) captureClientError(err, { scope: "work-models.save" });
      setSaid({ at, key: "workModels.error" });
    } finally {
      setSaving(false);
    }
  };
  return { saving, said, save };
}

interface PartProps {
  view: WorkModels;
  saving: boolean;
  said: Said;
  save: Save;
}

/**
 * The AI model, for Klorn's AI and an own key alike: one closed row that opens into
 * one pick for questions, drafts and the assistant's work and, below, one per kind
 * of work. No number stands beside a model, only what it is good for. Nothing while
 * the choice is not open. `open`: Pro was just bought, so the choice stands open.
 */
export function AiModelCard({ open = false }: { open?: boolean }) {
  const { view } = useWorkModels();
  return view ? <ModelCard view={view} open={open} /> : null;
}

function ModelCard({ view, open }: { view: WorkModels; open: boolean }) {
  const { t } = useT();
  const { saving, said, save } = useSaveWorkModels();
  const picked = mainPick(view.choice);
  const now =
    picked === null
      ? t("workModels.mixed")
      : (view.models.find((m) => m.id === picked)?.label ?? t("workModels.badge"));
  const parts = { view, saving, said, save };
  return (
    <details
      ref={openAtAnchor}
      open={open || undefined}
      className="group rounded-card border border-hairline bg-surface-panel"
    >
      <summary className="focus-ring flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-card px-5 py-3 [&::-webkit-details-marker]:hidden">
        <span className="text-role-head text-ink">{t("workModels.title")}</span>
        <span className="ml-auto text-role-body text-ink-2">{now}</span>
        <Icon icon={Icons.expand} size={20} className="text-ink-2 group-open:rotate-180" />
      </summary>
      <div className="px-5 pb-2">
        <p className="text-role-body text-ink-2 [word-break:keep-all]">
          {t(view.ownKey ? "workModels.introOwnKey" : "workModels.intro")}
        </p>
        <MainPick {...parts} />
        <p className="border-t border-hairline py-3 text-role-body text-ink-2 [word-break:keep-all]">
          {t("workModels.rest")}
        </p>
        <PerKind {...parts} />
      </div>
    </details>
  );
}

/** Sorting and summaries stay on the recommended model: else every mail that comes in uses up the week. */
function MainPick({ view, saving, said, save }: PartProps) {
  const { t } = useT();
  const { user } = useAuth();
  const name = useId();
  const [asked, setAsked] = useState<string | null>(null);
  const picked = mainPick(view.choice);
  const answer = said?.at === "main" ? t(said.key) : undefined;
  const pick = (id: string) => {
    setAsked(null);
    void save("main", pickFor(view.choice, QUESTION_KINDS, id));
  };
  const row = (model: AiModel) => (
    <Row
      key={model.id}
      name={name}
      title={model.label}
      good={model.good && t(`workModels.good.${model.good}`)}
      locked={model.allowed ? undefined : t("workModels.locked")}
      said={picked === model.id ? answer : undefined}
      checked={picked === model.id}
      disabled={saving}
      onPick={() => (model.allowed ? pick(model.id) : setAsked(model.id))}
    >
      {asked === model.id && (
        <p role="status" className="pb-3 pl-8 text-role-body text-ink [word-break:keep-all]">
          {t(modelNoticeKey(user))}{" "}
          <a
            href={`#${PLANS_ANCHOR}`}
            className="focus-ring inline-flex min-h-11 items-center rounded-control font-medium text-accent-deeper underline underline-offset-4"
          >
            {t("workModels.seePlans")}
          </a>
        </p>
      )}
    </Row>
  );
  const earlier = view.models.filter(isEarlier);
  return (
    <div role="radiogroup" aria-label={t("workModels.title")} className="mt-2">
      <Row
        name={name}
        title={t("workModels.badge")}
        good={t("workModels.badge.each")}
        said={picked === RECOMMENDED ? answer : undefined}
        checked={picked === RECOMMENDED}
        disabled={saving}
        onPick={() => pick(RECOMMENDED)}
      />
      {view.models.filter((m) => !isEarlier(m)).map(row)}
      {earlier.length > 0 && (
        <details
          className="border-t border-hairline"
          open={earlier.some((m) => m.id === picked) || undefined}
        >
          <summary className="focus-ring flex min-h-11 cursor-pointer items-center rounded-control text-role-body text-ink">
            {t("workModels.earlier")}
          </summary>
          {earlier.map(row)}
        </details>
      )}
    </div>
  );
}

interface RowProps {
  name: string;
  title: string;
  good?: string;
  /** "Saved", or that it was not. */
  said?: string;
  /** The plan that opens it, in words. It can still be focused, and pressing it says how. */
  locked?: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
  children?: ReactNode;
}

function Row(row: RowProps) {
  return (
    <div className="border-t border-hairline first:border-t-0">
      <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-control py-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent">
        <input
          type="radio"
          name={row.name}
          className="mt-0.5 size-5 shrink-0 accent-accent-solid"
          checked={row.checked}
          disabled={row.disabled}
          aria-disabled={row.locked !== undefined || undefined}
          onChange={row.onPick}
        />
        <span className="min-w-0 flex-1 text-role-body [word-break:keep-all]">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-semibold text-ink">{row.title}</span>
            {row.locked && (
              <span className="inline-flex items-center gap-1 text-ink-2">
                <Icon icon={Icons.locked} />
                {row.locked}
              </span>
            )}
          </span>
          {row.good && <span className="mt-0.5 block text-ink-2">{row.good}</span>}
          <span role="status" className="block font-medium text-accent-deeper">
            {row.said}
          </span>
        </span>
      </label>
      {row.children}
    </div>
  );
}

const EVERY_MAIL: readonly WorkKind[] = ["sorting", "summaries"];

function PerKind({ view, saving, said, save }: PartProps) {
  const { t } = useT();
  const { choice, models, work } = view;
  const tested = work.find((w) => w.kind === "sorting")?.recommended;
  return (
    <details className="border-t border-hairline">
      <summary className="focus-ring flex min-h-14 cursor-pointer items-center rounded-control text-role-body text-ink">
        {t("workModels.perKind")}
      </summary>
      <div className="space-y-4 pb-3">
        {WORK_KINDS.map((kind) => {
          const picked = pickOf(choice, kind);
          return (
            <div key={kind}>
              <Select
                id={`work-model-${kind}`}
                className="min-h-11"
                label={t(`workModels.kind.${kind}`)}
                disabled={saving}
                value={picked}
                onChange={(e) => void save(kind, pickFor(choice, [kind], e.target.value))}
              >
                <option value={RECOMMENDED}>{t("workModels.badge")}</option>
                {models.map((model) => (
                  <option key={model.id} value={model.id} disabled={!model.allowed}>
                    {model.label}
                    {model.allowed ? "" : ` · ${t("workModels.locked")}`}
                  </option>
                ))}
              </Select>
              <p
                role="status"
                className="text-role-body font-medium text-accent-deeper empty:hidden"
              >
                {said?.at === kind ? t(said.key) : ""}
              </p>
              {EVERY_MAIL.includes(kind) && picked !== RECOMMENDED && picked !== tested?.id && (
                <p className="mt-1 text-role-body text-ink [word-break:keep-all]">
                  {t(view.ownKey ? "workModels.everyMailOwnKey" : "workModels.everyMail")}{" "}
                  {kind === "sorting" &&
                    tested &&
                    t("workModels.sortingTested", { model: tested.label })}
                </p>
              )}
            </div>
          );
        })}
        <p className="text-role-label text-ink-2">{t("workModels.pictures")}</p>
      </div>
    </details>
  );
}

"use client";

import Link from "next/link";
import { useId } from "react";
import { useT } from "../lib/i18n";
import { MODEL_HREF, NEARLY_USED_PERCENT, showsWeek, usedPercent } from "../lib/usage-person";
import { useAiShare } from "../lib/use-ai-share";
import { pickFor, pickOf, quickKinds, RECOMMENDED } from "../lib/work-models";
import { useSaveWorkModels, useWorkModels } from "./ai-model-card";

interface Props {
  kind: "chat" | "drafts";
  className?: string;
}

/**
 * Beside a question or a draft: the model that answers, changed right here, and
 * once most of the week is used, how much. Before that no number is shown, so
 * that nobody is made to count. Nothing while the model choice is not open.
 */
export function AiModelLine({ kind, className = "" }: Props) {
  const { t } = useT();
  const id = useId();
  const { view } = useWorkModels();
  const { saving, said, save } = useSaveWorkModels();
  if (!view) return null;
  const { choice, models } = view;
  return (
    <div className={`flex flex-wrap items-center gap-x-4 text-role-label text-ink-2 ${className}`}>
      <span className="inline-flex min-w-0 items-center gap-1">
        <label htmlFor={id}>{t("workModels.title")}</label>
        <select
          id={id}
          value={pickOf(choice, kind)}
          disabled={saving}
          onChange={(e) =>
            void save(kind, pickFor(choice, quickKinds(choice, kind), e.target.value))
          }
          className="focus-ring min-h-11 min-w-0 field-sizing-content cursor-pointer rounded-control bg-transparent px-1 font-medium text-ink max-rail:text-field"
        >
          <option value={RECOMMENDED}>{t("workModels.badge")}</option>
          {models.map((model) => (
            <option key={model.id} value={model.id} disabled={!model.allowed}>
              {model.allowed ? model.label : `${model.label} · ${t("workModels.locked")}`}
            </option>
          ))}
        </select>
      </span>
      <NearlyUsed />
      <span role="status" className="empty:hidden">
        {said?.key === "workModels.error" ? t(said.key) : ""}
      </span>
    </div>
  );
}

function NearlyUsed() {
  const { t } = useT();
  const { share, person } = useAiShare();
  if (!share || !showsWeek(share, person)) return null;
  const percent = usedPercent(share, person);
  if (percent < NEARLY_USED_PERCENT && share.state === "open") return null;
  return (
    <Link
      href={MODEL_HREF.split("#")[0]}
      className="focus-ring inline-flex min-h-11 items-center rounded-control font-medium text-state-warn-ink underline underline-offset-4"
    >
      {share.state === "open"
        ? t("usagePerson.sign", { percent: String(percent) })
        : t(`usagePerson.limit.${share.state}`)}
    </Link>
  );
}

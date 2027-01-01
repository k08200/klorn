"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import {
  type AiShare,
  type OwnKeyLimit,
  ownKeyLimitFrom,
  shareChoices,
  typedLimit,
} from "../lib/ai-share";
import { apiFetch } from "../lib/api";
import { useT } from "../lib/i18n";
import { openWhenLinked } from "../lib/open-when-linked";
import { money } from "../lib/plans-v2";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { OWN_LIMIT_ANCHOR } from "../lib/usage-person";
import { Icon, Icons } from "./icons";
import { useToast } from "./toast";
import Button from "./ui/button";
import { Input, Select } from "./ui/input";

const openAtAnchor = openWhenLinked(OWN_LIMIT_ANCHOR);

type OwnLimitChange = { sharePercent: number | null } | { ownKey: OwnKeyLimit | null };

/**
 * The weekly limit the user sets for themselves: a share of what they have, or,
 * with their own AI key, dollars or tokens a week on that key.
 */
export function OwnAiLimitForm({ share }: { share: AiShare }) {
  const { t, locale } = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);

  const save = async (change: OwnLimitChange) => {
    if (saving) return;
    setSaving(true);
    try {
      const answer = await apiFetch<{ share?: unknown; person?: unknown }>("/api/usage/limit", {
        method: "PATCH",
        body: JSON.stringify(change),
      });
      queryClient.setQueryData(queryKeys.billing.aiShare(), answer);
      const removed = Object.values(change).every((value) => value === null);
      toast(t(removed ? "ownAiLimit.removed" : "ownAiLimit.saved"), "success");
    } catch (err) {
      captureClientError(err, { scope: "usage.own-limit" });
      toast(t("ownAiLimit.error"), "error");
    } finally {
      setSaving(false);
    }
  };

  // An own key whose use is not measured here cannot be limited.
  if (share.ownKey && !share.ownKeyUse) return null;
  const keyLimit = share.ownKeyUse?.limit;
  const now = keyLimit
    ? keyLimit.unit === "usd"
      ? money(keyLimit.amount, "USD", locale)
      : `${keyLimit.amount.toLocaleString(locale)} ${t("ownAiLimit.unit.tokens")}`
    : share.ownSharePercent && !share.ownKey
      ? `${share.ownSharePercent}%`
      : null;
  return (
    <details
      id={OWN_LIMIT_ANCHOR}
      ref={openAtAnchor}
      className="group scroll-mt-6 border-t border-hairline"
    >
      <summary className="focus-ring flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-control text-role-body text-ink [&::-webkit-details-marker]:hidden">
        {t("ownAiLimit.title")}
        <span className="ml-auto text-ink-2">{now ?? t("ownAiLimit.none")}</span>
        <Icon icon={Icons.expand} size={20} className="text-ink-2 group-open:rotate-180" />
      </summary>
      {share.ownKeyUse ? (
        <OwnKeyFields stored={share.ownKeyUse.limit} saving={saving} onSave={save} />
      ) : (
        <div className="mt-3 max-w-sm">
          <Select
            id="own-ai-limit-share"
            className="min-h-11"
            label={t("ownAiLimit.shareLabel")}
            value={share.ownSharePercent ?? ""}
            disabled={saving}
            onChange={(e) =>
              void save({ sharePercent: e.target.value === "" ? null : Number(e.target.value) })
            }
          >
            <option value="">{t("ownAiLimit.shareNone")}</option>
            {shareChoices(share.ownSharePercent).map((percent) => (
              <option key={percent} value={percent}>
                {t("ownAiLimit.shareOption", { percent: String(percent) })}
              </option>
            ))}
          </Select>
        </div>
      )}
      <p className="mt-2 text-role-caption text-ink-2">
        {t(share.ownKeyUse ? "ownAiLimit.keyHelp" : "ownAiLimit.help")}
      </p>
    </details>
  );
}

function OwnKeyFields({
  stored,
  saving,
  onSave,
}: {
  stored: OwnKeyLimit | null;
  saving: boolean;
  onSave: (change: OwnLimitChange) => Promise<void>;
}) {
  const { t } = useT();
  const storedText = typedLimit(stored);
  const storedUnit = stored?.unit ?? "usd";
  const [unit, setUnit] = useState(storedUnit);
  const [typed, setTyped] = useState(storedText);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    setUnit(storedUnit);
    setTyped(storedText);
  }, [storedUnit, storedText]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const limit = ownKeyLimitFrom(unit, typed);
    setRefused(!limit);
    if (limit) void onSave({ ownKey: limit });
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start"
    >
      <Select
        id="own-ai-limit-unit"
        className="min-h-11"
        label={t("ownAiLimit.unit")}
        value={unit}
        disabled={saving}
        onChange={(e) => {
          setUnit(e.target.value === "tokens" ? "tokens" : "usd");
          setTyped("");
          setRefused(false);
        }}
      >
        <option value="usd">{t("ownAiLimit.unit.usd")}</option>
        <option value="tokens">{t("ownAiLimit.unit.tokens")}</option>
      </Select>
      <Input
        id="own-ai-limit-amount"
        className="min-h-11"
        label={t("ownAiLimit.amount")}
        inputMode={unit === "usd" ? "decimal" : "numeric"}
        value={typed}
        disabled={saving}
        maxLength={16}
        error={refused ? t(`ownAiLimit.badAmount.${unit}`) : undefined}
        onChange={(e) => setTyped(e.target.value)}
      />
      <div className="flex gap-2 sm:pt-6">
        <Button type="submit" variant="primary" size="lg" disabled={saving || typed.trim() === ""}>
          {t("common.save")}
        </Button>
        {stored && (
          <Button
            type="button"
            variant="secondary"
            size="lg"
            disabled={saving}
            onClick={() => void onSave({ ownKey: null })}
          >
            {t("ownAiLimit.remove")}
          </Button>
        )}
      </div>
    </form>
  );
}

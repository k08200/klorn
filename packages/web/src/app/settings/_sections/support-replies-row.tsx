"use client";

import { useEffect, useState } from "react";
import { useToast } from "../../../components/toast";
import Switch from "../../../components/ui/switch";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import type { AutomationConfig } from "./use-automation-config";

const DESC_ID = "support-replies-desc";

/**
 * This account's own switch for replies to support desks. The server sends the field only while
 * SUPPORT_REPLY is open to the user; without it there is no row.
 */
export function SupportRepliesRow({ config }: { config: AutomationConfig | null }) {
  const { t } = useT();
  const { toast } = useToast();
  const [on, setOn] = useState(true);
  const [saving, setSaving] = useState(false);
  const stored = config?.supportReplies;
  useEffect(() => {
    if (stored !== undefined) setOn(stored);
  }, [stored]);
  if (stored === undefined) return null;

  const change = async (next: boolean) => {
    setOn(next);
    setSaving(true);
    try {
      await apiFetch("/api/automations", {
        method: "PATCH",
        body: JSON.stringify({ supportReplies: next }),
      });
    } catch {
      setOn(!next);
      toast(t("supportReply.setting.failed"), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-start justify-between gap-4 p-5">
      <div className="min-w-0">
        <p className="font-medium">{t("supportReply.setting.title")}</p>
        <p id={DESC_ID} className="text-role-body text-ink-mid [word-break:keep-all]">
          {t("supportReply.setting.desc")}
        </p>
      </div>
      <Switch
        hideLabel
        label={t("supportReply.setting.title")}
        describedBy={DESC_ID}
        checked={on}
        disabled={saving}
        onChange={(next) => void change(next)}
      />
    </div>
  );
}

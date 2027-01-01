"use client";

import type { ChecklistItemResponse } from "@klorn/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { writeFailure } from "../../lib/write-failure";
import { useToast } from "../toast";

/** "Add to checklist" on a mail; null while the checklist is not open to the user. */
export function useAddMailToChecklist() {
  const { user } = useAuth();
  const { t } = useT();
  const { toast } = useToast();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (user?.checklist !== true) return null;
  const add = async (emailId: string) => {
    setBusy(true);
    try {
      const { created } = await apiFetch<ChecklistItemResponse>("/api/checklist/from-mail", {
        method: "POST",
        body: JSON.stringify({ emailId }),
      });
      toast(t(created ? "checklist.mail.added" : "checklist.mail.there"), "success");
      void client.invalidateQueries({ queryKey: queryKeys.checklist.all });
    } catch (err) {
      captureClientError(err, { scope: "checklist.fromMail" });
      toast(writeFailure(err, t("checklist.failed")), "error");
    } finally {
      setBusy(false);
    }
  };
  return { add, busy };
}

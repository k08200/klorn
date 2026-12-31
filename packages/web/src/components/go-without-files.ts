"use client";

import { useCallback } from "react";
import { useT } from "../lib/i18n";
import { useConfirm } from "./confirm-dialog";

/** Asks before a mail leaves without the files it once had (lib/unsent-mail.ts). */
export function useGoWithout(): (lost: readonly string[] | undefined) => Promise<boolean> {
  const { t } = useT();
  const { confirm } = useConfirm();
  return useCallback(
    async (lost) => {
      if (!lost?.length) return true;
      return confirm({
        title: t("unsent.without.title"),
        message: t("unsent.files", { names: lost.join(", ") }),
        confirmLabel: t("unsent.without.confirm"),
        dismissLabel: t("unsent.without.back"),
      });
    },
    [t, confirm],
  );
}

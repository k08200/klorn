"use client";

import { useToast } from "../components/toast";
import { useT } from "./i18n";

/** Copy a coupon's code and say how it went. */
export function useCopyCode() {
  const { t } = useT();
  const { toast } = useToast();
  return async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast(t("peopleHome.coupons.copied"), "success");
    } catch {
      toast(t("peopleHome.coupons.copyFailed"), "error");
    }
  };
}

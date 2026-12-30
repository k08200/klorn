"use client";

import type { LiveTier } from "@klorn/contract";
import type { ListView } from "../../app/email/_v2/model";
import { useT } from "../../lib/i18n";
import { useLaneName } from "../ui/lane-chip";
import { searchScope } from "./search-model";

/**
 * The name of a Mail view, over the list and in the reader's way back: its
 * lane, or what the search covers. With MAIL_V3 (`operators`) a search looks
 * through every lane, so the lane that was open before it says nothing true
 * about the results.
 */
export function useViewName(): (view: ListView, operators: boolean) => string {
  const { t } = useT();
  const laneName = useLaneName();
  return (view, operators) => {
    const scope = operators ? searchScope(view) : null;
    if (scope === "all") return t("mailV3.search.heading.all");
    if (scope) {
      return t("mailV3.search.heading.lane", { lane: laneName(scope.toUpperCase() as LiveTier) });
    }
    return view.lane === "ALL" ? t("mailV2.lane.all") : laneName(view.lane);
  };
}

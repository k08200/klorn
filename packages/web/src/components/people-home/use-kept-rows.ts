"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { useToast } from "../toast";

const STALE_MS = 5 * 60_000;
/** Rows before "N more": this is the sheet's quiet end, not a list to work through. */
const SHOWN = 2;

/** What Klorn kept from mail for Home (`GET <path>` answers `{ [name]: rows }`), and Done. */
export function useKeptRows<Row extends { id: string }>(
  name: "coupons" | "bills",
  enabled: boolean,
) {
  const { t } = useT();
  const { toast } = useToast();
  const client = useQueryClient();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  const lostFocus = useRef(false);
  const path = `/api/${name}`;
  // Under the mail's own key: deleting a mail or a new one asks for these again.
  const queryKey = [...queryKeys.email.all, "people-home", name];
  const { data } = useQuery({
    queryKey,
    queryFn: async () => (await apiFetch<Record<string, Row[]>>(path))[name] ?? [],
    enabled,
    staleTime: STALE_MS,
    retry: false,
  });
  const rows = (enabled && data) || [];
  // The button that had focus is gone with its row, or with "N more". With the last row
  // the heading is gone too: then the other list's, or the open mail's.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the rows changed.
  useEffect(() => {
    if (!lostFocus.current) return;
    lostFocus.current = false;
    const next =
      headingRef.current ??
      document.querySelector<HTMLElement>(".ph-kept h2") ??
      document.getElementById("people-question");
    next?.focus({ preventScroll: next.id === "people-question" });
  }, [all, rows.length]);
  const shown = all ? rows : rows.slice(0, SHOWN);

  const done = async (id: string) => {
    lostFocus.current = true;
    client.setQueryData<Row[]>(
      queryKey,
      rows.filter((row) => row.id !== id),
    );
    try {
      await apiFetch(`${path}/${encodeURIComponent(id)}/close`, { method: "POST" });
    } catch (err) {
      captureClientError(err, { scope: `peopleHome.${name}` });
      client.setQueryData(queryKey, rows);
      toast(t("peopleHome.kept.failed"), "error");
    }
  };
  return {
    shown,
    hidden: rows.length - shown.length,
    showAll: () => {
      lostFocus.current = true;
      setAll(true);
    },
    done,
    headingRef,
  };
}

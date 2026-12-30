"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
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
  const [removed, setRemoved] = useState(0);
  const path = `/api/${name}`;
  const queryKey = ["people-home", name];
  const { data } = useQuery({
    queryKey,
    queryFn: async () => (await apiFetch<Record<string, Row[]>>(path))[name] ?? [],
    enabled,
    staleTime: STALE_MS,
    retry: false,
  });
  // The button that had focus is gone with its row, or with "N more".
  useEffect(() => {
    if (all || removed > 0) headingRef.current?.focus();
  }, [all, removed]);
  const rows = (enabled && data) || [];
  const shown = all ? rows : rows.slice(0, SHOWN);

  const done = async (id: string) => {
    client.setQueryData<Row[]>(
      queryKey,
      rows.filter((row) => row.id !== id),
    );
    setRemoved((count) => count + 1);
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
    showAll: () => setAll(true),
    done,
    headingRef,
  };
}

"use client";

// Settings → Rules: what Klorn learned from the user's own moves (FOUR_STATES_ENABLED), one
// line for each sender and kind of mail, with the reason in words. Forgetting takes effect
// at once and can be taken back in place; what was forgotten never starts by itself again.

import type { LearnedThing, LearnedThingsResponse } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StateGlyph } from "../../../components/mail-state/state-glyph";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import { apiFetch } from "../../../lib/api";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import { fourStatesOn, STATE_NAME_KEY } from "../../../lib/mail-state";
import { queryKeys } from "../../../lib/query-keys";
import { captureClientError } from "../../../lib/sentry";
import { writeFailure } from "../../../lib/write-failure";
import { PANEL } from "./shared";

const keyOf = ({ address, kind }: LearnedThing) => `${address} ${kind}`;

export function LearnedPanel() {
  const { user } = useAuth();
  const { t, locale } = useT();
  const { toast } = useToast();
  const client = useQueryClient();
  const open = fourStatesOn(user);
  const key = [...queryKeys.email.all, "states", "learned", locale];
  const { data, isError, refetch } = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<LearnedThingsResponse>(`/api/email/states/learned?lang=${locale}`),
    enabled: open,
    // A line forgotten here stays, with its undo, until the page is left.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const [forgotten, setForgotten] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  if (!open) return null;

  const change = async (thing: LearnedThing, forget: boolean) => {
    setBusy(keyOf(thing));
    try {
      await apiFetch(`/api/email/states/learned/${forget ? "forget" : "restore"}`, {
        method: "POST",
        body: JSON.stringify({ address: thing.address, kind: thing.kind }),
      });
      const next = new Set(forgotten);
      if (forget) next.add(keyOf(thing));
      else next.delete(keyOf(thing));
      setForgotten(next);
    } catch (err) {
      captureClientError(err, { scope: "settings.learned", forget });
      toast(writeFailure(err, t("state.learned.failed")), "error");
    } finally {
      setBusy(null);
    }
    void client.invalidateQueries({ queryKey: key, refetchType: "none" });
  };

  return (
    <div className={`${PANEL} mt-4 p-5`} data-testid="learned-panel">
      <h3 className="font-medium">{t("state.learned.title")}</h3>
      <p className="mt-1 text-role-body text-ink-mid [word-break:keep-all]">
        {t("state.learned.body")}
      </p>
      {isError ? (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-role-body text-state-danger-ink">{t("state.learned.loadFailed")}</p>
          <Button variant="secondary" onClick={() => void refetch()}>
            {t("common.tryAgain")}
          </Button>
        </div>
      ) : !data ? (
        <p className="mt-3 text-role-body text-ink-mid">{t("common.loading")}</p>
      ) : data.things.length === 0 ? (
        <p className="mt-3 text-role-body text-ink-mid">{t("state.learned.empty")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70">
          {data.things.map((thing) => {
            const gone = forgotten.has(keyOf(thing));
            const about =
              thing.kind === "unsure" || !thing.about ? t("state.learned.unsure") : thing.about;
            return (
              <li
                key={keyOf(thing)}
                data-testid="learned-thing"
                className="flex items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <p className="text-role-body font-medium text-ink">{thing.address}</p>
                  {gone ? (
                    <p role="status" className="text-role-caption text-ink-mid">
                      {t("state.learned.forgotten")}
                    </p>
                  ) : (
                    <>
                      <p className="text-role-caption text-ink-mid">
                        {t("state.learned.about", { about })}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-role-caption text-ink">
                        <StateGlyph state={thing.state} size={16} />
                        {t(STATE_NAME_KEY[thing.state])}
                      </p>
                    </>
                  )}
                </div>
                <Button
                  variant="secondary"
                  loading={busy === keyOf(thing)}
                  onClick={() => void change(thing, !gone)}
                  aria-label={`${thing.address}, ${about}: ${t(gone ? "state.undo" : "state.learned.forget")}`}
                  className="min-h-11 shrink-0"
                >
                  {t(gone ? "state.undo" : "state.learned.forget")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

"use client";

/**
 * First run, the four states (FOUR_STATES_ENABLED): a few of the user's own mails with the
 * state each is in and why, and one tap to put it right. A move is kept and learned from
 * (POST /api/email/:id/state) and can be taken back; nothing is sent, archived or deleted.
 */

import type { EmailListItem, EmailListResponse, MailState } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { StateName } from "../../../components/mail-state/state-meanings";
import Button from "../../../components/ui/button";
import { Skeleton, SkeletonGroup } from "../../../components/ui/skeleton";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { isMailState, MAIL_STATES, STATE_MOVED_KEY, STATE_NAME_KEY } from "../../../lib/mail-state";
import { useStateMove } from "../../email/_v2/use-state-move";

const ROWS = 5;
/** More than are shown, so that mails still being read can be passed over. */
const LOOK_AT = 40;
/** Mail is still being read while this page is open. */
const AGAIN_MS = 5_000;

export function StatesReviewStep({ onContinue }: { onContinue: () => void }) {
  const { t, locale } = useT();
  const [moved, setMoved] = useState<ReadonlyMap<string, MailState>>(new Map());
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const apply = useCallback((ids: ReadonlySet<string>, state: MailState) => {
    const change = (to: MailState | null) =>
      setMoved((prev) => {
        const next = new Map(prev);
        for (const id of ids) {
          if (to) next.set(id, to);
          else next.delete(id);
        }
        return next;
      });
    change(state);
    return () => change(null);
  }, []);
  const settled = useCallback(() => undefined, []);
  const mover = useStateMove({ apply, onError: setError, onSettled: settled });

  const { data, isLoading, isError } = useQuery({
    queryKey: ["onboarding", "states", locale],
    queryFn: () =>
      apiFetch<EmailListResponse>(`/api/email?state=all&limit=${LOOK_AT}&lang=${locale}`),
    // Rows that are on screen stay: only an unfilled list asks again.
    refetchInterval: (query) => (sorted(query.state.data).length < ROWS ? AGAIN_MS : false),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const rows = sorted(data).slice(0, ROWS);
  // The one still shown in the notice can be taken back.
  const [last, setLast] = useState<string | null>(null);

  return (
    <section aria-labelledby="onboarding-review-title">
      <h1
        id="onboarding-review-title"
        tabIndex={-1}
        className="text-role-page text-ink outline-none"
      >
        {t("onboardingV2.review.title")}
      </h1>
      <p className="mt-2 max-w-xl text-role-body text-ink-2">{t("onboardingV2.review.body")}</p>
      {error && (
        <p
          role="alert"
          className="mt-4 rounded-control border border-state-danger-line bg-state-danger-bg px-4 py-3 text-role-body text-state-danger-ink"
        >
          {error}
        </p>
      )}
      {isLoading ? (
        <SkeletonGroup
          label={t("onboardingV2.review.loading")}
          className="mt-6 flex flex-col gap-3"
        >
          <Skeleton variant="block" height="h-28" />
          <Skeleton variant="block" height="h-28" />
        </SkeletonGroup>
      ) : rows.length === 0 ? (
        <p className="mt-6 rounded-control border border-line bg-surface-panel px-4 py-3 text-role-body text-ink-2">
          {t(isError ? "onboardingV2.review.loadError" : "onboardingV2.review.empty")}
        </p>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {rows.map((email) => {
            const to = moved.get(email.id);
            return (
              <Row
                key={email.id}
                email={email}
                moved={to}
                kept={kept.has(email.id)}
                onKeep={() => setKept((prev) => new Set(prev).add(email.id))}
                onMove={(state) => {
                  setError(null);
                  setLast(email.id);
                  mover.move([email], state);
                }}
                onUndo={
                  to && mover.notice && last === email.id
                    ? () =>
                        void mover
                          .undo()
                          .then(() =>
                            setMoved(
                              (prev) => new Map([...prev].filter(([id]) => id !== email.id)),
                            ),
                          )
                    : undefined
                }
                busy={mover.busy}
              />
            );
          })}
        </ul>
      )}
      <p className="mt-4 text-role-caption text-ink-3">{t("onboardingV2.review.note")}</p>
      <div className="mt-8 flex justify-end">
        <Button size="lg" className="max-sm:w-full" onClick={onContinue}>
          {t("onboardingV2.continue")}
        </Button>
      </div>
    </section>
  );
}

const sorted = (data: EmailListResponse | undefined): EmailListItem[] =>
  (data?.emails ?? []).filter((email) => isMailState(email.mailState?.state));

interface RowProps {
  email: EmailListItem;
  moved: MailState | undefined;
  kept: boolean;
  onKeep: () => void;
  onMove: (state: MailState) => void;
  onUndo: (() => void) | undefined;
  busy: boolean;
}

function Row({ email, moved, kept, onKeep, onMove, onUndo, busy }: RowProps) {
  const { t } = useT();
  const read = email.mailState?.state;
  const shown = moved ?? (isMailState(read) ? read : "mine");
  return (
    <li className="rounded-card border border-line bg-surface-panel p-4">
      <StateName state={shown} />
      <p className="mt-2 truncate text-role-caption text-ink-3">{email.from}</p>
      <p className="truncate text-role-head text-ink">
        {email.subject || t("onboardingV2.review.noSubject")}
      </p>
      {!moved && email.mailState?.why && (
        <p className="mt-1 text-role-body text-ink-2">{email.mailState.why}</p>
      )}
      {moved || kept ? (
        <div className="mt-2 flex min-h-11 flex-wrap items-center gap-x-3">
          <p role="status" className="text-role-meta text-ink-2">
            {t(moved ? STATE_MOVED_KEY[moved] : "state.review.kept")}
          </p>
          {onUndo && (
            <Button variant="ghost" size="lg" loading={busy} onClick={onUndo}>
              {t("onboardingV2.review.undo")}
            </Button>
          )}
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <Button variant="secondary" size="lg" onClick={onKeep}>
            {t("onboardingV2.review.looksRight")}
          </Button>
          <span className="px-2 text-role-caption text-ink-3">
            {t("onboardingV2.review.moveTo")}
          </span>
          {MAIL_STATES.filter((state) => state !== shown).map((state) => (
            <Button
              key={state}
              variant="ghost"
              size="lg"
              className="px-2"
              aria-label={t(`keys.state.${state}`)}
              onClick={() => onMove(state)}
            >
              {t(STATE_NAME_KEY[state])}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

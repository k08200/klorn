"use client";

/**
 * "Clear all advertising": one button in Mail, and on Home from five advertising
 * mails on. Its sheet shows who the mail is from, lets single senders be taken out,
 * offers to unsubscribe from them too, and asks once. The mail is archived, never
 * deleted, and can be brought back (docs/design/pricing-tiers.md).
 */

import type { AdsFound, AdsPlan, ClearAdsResult } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type ActionResult,
  errorCodeOf,
  errorKey,
  planCancelPath,
} from "../app/email/_v2/mail-cleanup-model";
import { UndoBar } from "../app/email/_v2/undo-bar";
import { undoBatches } from "../app/email/_v2/use-mail-cleanup";
import { UNDO_NOTICE_SECONDS } from "../app/email/use-lane-move";
import { apiFetch } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  ADS_ON_HOME,
  ADS_SENDERS_SHOWN,
  chosenAds,
  clearAds,
  findAds,
  planAds,
} from "../lib/clear-ads";
import { useT } from "../lib/i18n";
import { queryKeys } from "../lib/query-keys";
import { captureClientError } from "../lib/sentry";
import { isTasteUsed } from "../lib/taste-notice";
import { useToast } from "./toast";
import Button from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Sheet } from "./ui/sheet";
import Switch from "./ui/switch";

const STALE_MS = 5 * 60_000;
// Under the mail's own key: new, moved or restored mail asks again.
const adsKey = (account: string) => [...queryKeys.email.all, "ads", account];

function useNumber() {
  const { locale } = useT();
  const format = new Intl.NumberFormat(locale);
  return (value: number) => format.format(value);
}

function AdSenders({
  plan,
  leftOut,
  onToggle,
}: {
  plan: AdsPlan;
  leftOut: ReadonlySet<string>;
  onToggle: (address: string, on: boolean) => void;
}) {
  const { t } = useT();
  const number = useNumber();
  const [all, setAll] = useState(false);
  const shown = all ? plan.senders : plan.senders.slice(0, ADS_SENDERS_SHOWN);
  const hidden = plan.senders.length - shown.length;
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-role-caption text-ink-muted">{t("clearAds.senders")}</legend>
      <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
        {shown.map((sender) => (
          <li key={sender.address} className="flex min-w-0 items-center gap-2 px-3">
            <Checkbox
              checked={!leftOut.has(sender.address)}
              onCheckedChange={(on) => onToggle(sender.address, on)}
              label={sender.name ?? sender.address}
              description={sender.name ? sender.address : undefined}
              className="min-w-0 flex-1 py-3 [overflow-wrap:anywhere]"
            />
            <span className="shrink-0 text-role-body tabular-nums text-ink-muted">
              {number(sender.count)}
            </span>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Button variant="ghost" onClick={() => setAll(true)} className="min-h-11 self-start">
          {t("clearAds.allSenders", { count: number(plan.senders.length) })}
        </Button>
      )}
    </fieldset>
  );
}

function ClearAdsSheet({
  open,
  account,
  onClose,
  onDone,
}: {
  open: boolean;
  account: string;
  onClose: () => void;
  onDone: (result: ClearAdsResult) => void;
}) {
  const { t } = useT();
  const number = useNumber();
  const [plan, setPlan] = useState<AdsPlan | null>(null);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [unsubscribe, setUnsubscribe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  // Each opening (and each "try again") makes a plan: what is shown is what goes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again; t only words an error.
  useEffect(() => {
    if (!open) return;
    let current = true;
    setPlan(null);
    setLeftOut(new Set());
    setUnsubscribe(false);
    setError(null);
    planAds(account)
      .then((made) => current && setPlan(made))
      .catch((err) => {
        captureClientError(err, { scope: "clearAds.plan" });
        if (current) setError(t(errorKey(errorCodeOf(err))));
      });
    return () => {
      current = false;
    };
  }, [open, account, round]);

  const close = () => {
    if (busy) return;
    if (plan) {
      // Not worth a message: an unused plan expires on its own.
      void apiFetch(planCancelPath(plan.planId), { method: "POST" }).catch((err) =>
        captureClientError(err, { scope: "clearAds.cancel" }),
      );
    }
    onClose();
  };

  const toggle = (address: string, on: boolean) =>
    setLeftOut((before) => {
      const next = new Set(before);
      if (on) next.delete(address);
      else next.add(address);
      return next;
    });

  const chosen = plan ? chosenAds(plan, leftOut) : { mails: 0, unsubscribable: 0 };
  const run = async () => {
    if (!plan || busy || chosen.mails === 0) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await clearAds(plan, leftOut, unsubscribe && chosen.unsubscribable > 0));
      onClose();
    } catch (err) {
      const code = errorCodeOf(err);
      captureClientError(err, { scope: "clearAds.run", code });
      // The card over the page says a used-up week, with its day and its button.
      if (!isTasteUsed(err)) setError(t(errorKey(code)));
      if (code?.startsWith("PLAN_")) setPlan(null);
    } finally {
      setBusy(false);
    }
  };

  const footer = (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" disabled={busy} onClick={close} className="min-h-11">
        {t("common.cancel")}
      </Button>
      {!plan && error ? (
        <Button variant="primary" onClick={() => setRound(round + 1)} className="min-h-11">
          {t("common.tryAgain")}
        </Button>
      ) : (
        <Button
          variant="primary"
          loading={busy}
          disabled={chosen.mails === 0}
          onClick={() => void run()}
          className="min-h-11"
        >
          {t(chosen.mails === 1 ? "clearAds.confirm.one" : "clearAds.confirm.many", {
            count: number(chosen.mails),
          })}
        </Button>
      )}
    </div>
  );

  return (
    <Sheet
      open={open}
      onClose={close}
      title={t("clearAds.action")}
      description={t("clearAds.body")}
      closeLabel={t("mailV2.dismiss")}
      closeUnavailable={busy}
      handle
      footer={footer}
    >
      <div className="flex flex-col gap-4">
        {error && (
          <p
            role="alert"
            className="rounded-control border border-state-danger-line bg-state-danger-bg px-3 py-2 text-role-body text-state-danger-ink"
          >
            {error}
          </p>
        )}
        {!plan && !error && (
          <p role="status" className="text-role-body text-ink-muted">
            {t("common.loading")}
          </p>
        )}
        {plan?.count === 0 && <p className="text-role-body text-ink">{t("clearAds.none")}</p>}
        {plan && plan.count > 0 && (
          <>
            <AdSenders plan={plan} leftOut={leftOut} onToggle={toggle} />
            {plan.more && <p className="text-role-caption text-ink-muted">{t("clearAds.more")}</p>}
            {chosen.unsubscribable > 0 && (
              <div className="flex flex-col gap-1 border-t border-line pt-3">
                <Switch
                  checked={unsubscribe}
                  onChange={setUnsubscribe}
                  label={t("clearAds.unsubscribe")}
                  describedBy="clear-ads-unsubscribe"
                  disabled={busy}
                  className="min-h-11 w-full justify-between"
                />
                <p id="clear-ads-unsubscribe" className="text-role-caption text-ink-muted">
                  {t(
                    chosen.unsubscribable === 1
                      ? "clearAds.unsubscribe.one"
                      : "clearAds.unsubscribe.many",
                    { count: number(chosen.unsubscribable) },
                  )}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

/** The count, the sheet, and what is said about the unsubscribes. */
function useClearAds(account: string, blocked: boolean) {
  const { t } = useT();
  const number = useNumber();
  const { toast } = useToast();
  const { user } = useAuth();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const enabled = user?.clearAds === true && !blocked;
  const { data } = useQuery({
    queryKey: adsKey(account),
    queryFn: () => findAds(account),
    enabled,
    staleTime: STALE_MS,
    retry: false,
  });
  const cleared = (result: ClearAdsResult) => {
    client.setQueryData<AdsFound>(adsKey(account), { count: 0, senders: 0, more: false });
    void client.invalidateQueries({ queryKey: queryKeys.email.all });
    const { unsubscribed, unsubscribeFailed } = result;
    if (unsubscribed > 0) {
      toast(
        t(unsubscribed === 1 ? "clearAds.unsubscribed.one" : "clearAds.unsubscribed.many", {
          count: number(unsubscribed),
        }),
        "success",
      );
    }
    if (unsubscribeFailed > 0) {
      toast(
        t(
          unsubscribeFailed === 1
            ? "clearAds.notUnsubscribed.one"
            : "clearAds.notUnsubscribed.many",
          {
            count: number(unsubscribeFailed),
          },
        ),
        "error",
      );
    }
  };
  return { found: enabled ? data : undefined, open, setOpen, cleared };
}

function useFoundText() {
  const { t } = useT();
  const number = useNumber();
  return ({ count, senders, more }: AdsFound) =>
    t(
      count === 1
        ? "clearAds.found.one"
        : senders === 1
          ? "clearAds.found.oneSender"
          : "clearAds.found.many",
      { count: `${number(count)}${more ? "+" : ""}`, senders: number(senders) },
    );
}

/** In Mail, above the list; its undo is the list's own notice. */
export function ClearAdsInMail({
  account,
  blocked = false,
  onDone,
  className = "",
}: {
  account: string;
  /** Example mail, or nothing connected. */
  blocked?: boolean;
  onDone: (result: ActionResult) => void;
  className?: string;
}) {
  const { t } = useT();
  const foundText = useFoundText();
  const { found, open, setOpen, cleared } = useClearAds(account, blocked);
  const shown = found && found.count > 0 ? found : null;
  if (!shown && !open) return null;
  return (
    <>
      {shown && (
        <section
          aria-label={t("clearAds.title")}
          className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-card border border-hairline bg-surface-panel py-1 pl-4 pr-1 ${className}`}
        >
          <p className="min-w-0 flex-1 basis-48 py-1 text-role-body text-ink">{foundText(shown)}</p>
          <Button variant="secondary" onClick={() => setOpen(true)} className="min-h-11">
            {t("clearAds.action")}
          </Button>
        </section>
      )}
      <ClearAdsSheet
        open={open}
        account={account}
        onClose={() => setOpen(false)}
        onDone={(result) => {
          cleared(result);
          onDone(result);
        }}
      />
    </>
  );
}

/** On Home, with an undo of its own. `kept` is the look of the people Home's quiet end. */
export function ClearAdsOnHome({ kept = false }: { kept?: boolean }) {
  const { t } = useT();
  const number = useNumber();
  const { toast } = useToast();
  const foundText = useFoundText();
  const client = useQueryClient();
  const { found, open, setOpen, cleared } = useClearAds("all", false);
  const [done, setDone] = useState<{ batchId: string; count: number } | null>(null);
  const [undoing, setUndoing] = useState(false);
  const undoingRef = useRef(false);
  const shown = found && found.count >= ADS_ON_HOME ? found : null;

  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => {
      if (!undoingRef.current) setDone(null);
    }, UNDO_NOTICE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [done]);

  const finished = (result: ClearAdsResult) => {
    cleared(result);
    if (result.status === "RUNNING") toast(t("clearAds.running"), "success");
    else if (result.batchId && result.succeeded > 0) {
      setDone({ batchId: result.batchId, count: result.succeeded });
    }
    if (result.failed.length > 0) {
      toast(t("mailClean.failed.countNeutral", { count: number(result.failed.length) }), "error");
    }
  };

  const undo = async () => {
    if (!done || undoingRef.current) return;
    undoingRef.current = true;
    setUndoing(true);
    const outcome = await undoBatches([done.batchId]);
    if (outcome.error) captureClientError(outcome.error, { scope: "clearAds.undo" });
    if (outcome.error || outcome.failed > 0) toast(t("mailClean.undo.partial"), "error");
    else toast(t(outcome.late > 0 ? "mailClean.undo.late" : "mailV2.undo.restored"), "success");
    undoingRef.current = false;
    setUndoing(false);
    setDone(null);
    void client.invalidateQueries({ queryKey: queryKeys.email.all });
  };

  return (
    <>
      {shown &&
        (kept ? (
          <section aria-labelledby="people-ads" className="ph-kept" data-testid="people-ads">
            <h2 id="people-ads">{t("clearAds.title")}</h2>
            <div className="ph-kept-row">
              <p className="ph-kept-what">{foundText(shown)}</p>
              <div className="ph-kept-do">
                <button type="button" onClick={() => setOpen(true)} className="ph-pill focus-ring">
                  {t("clearAds.action")}
                </button>
              </div>
            </div>
          </section>
        ) : (
          <section
            aria-label={t("clearAds.title")}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-card border border-hairline bg-surface-panel py-1 pl-4 pr-1"
          >
            <p className="min-w-0 flex-1 basis-48 py-1 text-role-body text-ink">
              {foundText(shown)}
            </p>
            <Button variant="secondary" onClick={() => setOpen(true)} className="min-h-11">
              {t("clearAds.action")}
            </Button>
          </section>
        ))}
      {done && (
        <UndoBar
          title={t(done.count === 1 ? "mailV2.archive.done" : "mailV2.archive.doneMany", {
            count: number(done.count),
          })}
          undoLabel={t("mailV2.undo")}
          busy={undoing}
          onUndo={() => void undo()}
          onDismiss={() => setDone(null)}
        />
      )}
      <ClearAdsSheet open={open} account="all" onClose={() => setOpen(false)} onDone={finished} />
    </>
  );
}

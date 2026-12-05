"use client";

/**
 * Subscriptions multi-select (docs/design/mail-cleanup-actions.md, PR5, decision
 * 11): up to 20 one-click senders per confirmation. The bar sits above the tab
 * bar; its confirmation lists every sender with "can't be undone", and "also
 * archive existing mail" is on by default (decision 5). A mailto sender is never
 * in a bulk selection: it is confirmed on its own (its recipient and account
 * shown), from its row.
 */

import type { BulkUnsubscribeResult, EmailSubscriptionWire } from "@klorn/contract";
import { useState } from "react";
import Button from "../../../components/ui/button";
import { Sheet } from "../../../components/ui/sheet";
import Switch from "../../../components/ui/switch";
import { useT } from "../../../lib/i18n";
import {
  bulkUnsubscribeSenders,
  MAX_BULK_SENDERS,
  senderUnsubscribeErrorKey,
} from "../../../lib/sender-unsubscribe";
import { captureClientError } from "../../../lib/sentry";

interface BulkUnsubscribeBarProps {
  selected: EmailSubscriptionWire[];
  nameOf: (row: EmailSubscriptionWire) => string;
  accountOf: (row: EmailSubscriptionWire) => string;
  onClear: () => void;
  onDone: (result: BulkUnsubscribeResult) => void;
}

export function BulkUnsubscribeBar({
  selected,
  nameOf,
  accountOf,
  onClear,
  onDone,
}: BulkUnsubscribeBarProps) {
  const { t } = useT();
  const [confirming, setConfirming] = useState(false);
  const [alsoArchive, setAlsoArchive] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (selected.length === 0) return null;

  const run = async () => {
    if (running) return;
    setRunning(true);
    setError(null);
    try {
      const result = await bulkUnsubscribeSenders(
        selected.map((row) => ({
          sender: row.sender,
          linkedInboxAccountId: row.linkedInboxAccountId,
        })),
        alsoArchive,
      );
      setConfirming(false);
      onDone(result);
    } catch (err) {
      captureClientError(err, { scope: "email.subscriptions.bulk" });
      setError(t(senderUnsubscribeErrorKey(err)));
    } finally {
      setRunning(false);
    }
  };

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a toolbar groups actions; <menu>/<fieldset> are not that */}
      <div
        role="toolbar"
        aria-label={t("mailSubscriptions.bulk.label")}
        className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 mx-auto flex w-full max-w-4xl flex-wrap items-center gap-2 border-t border-line bg-surface-panel/95 px-4 py-2 shadow-menu backdrop-blur-xl md:bottom-4 md:rounded-card md:border"
      >
        <p className="min-w-0 flex-1 text-role-label text-ink tabular-nums">
          {t("mailSubscriptions.bulk.selected", {
            count: String(selected.length),
            max: String(MAX_BULK_SENDERS),
          })}
        </p>
        <Button variant="ghost" size="sm" onClick={onClear} className="max-rail:min-h-11">
          {t("mailSubscriptions.bulk.clear")}
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            // Each confirmation starts fresh: no error or choice left from the last one.
            setError(null);
            setAlsoArchive(true);
            setConfirming(true);
          }}
          className="max-rail:min-h-11"
        >
          {t("mailSubscriptions.bulk.unsubscribe", { count: String(selected.length) })}
        </Button>
      </div>
      <Sheet
        open={confirming}
        onClose={running ? () => undefined : () => setConfirming(false)}
        closeUnavailable={running}
        title={t("mailSubscriptions.bulk.confirmTitle", { count: String(selected.length) })}
        closeLabel={t("keys.sheet.close")}
        handle
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={running}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" onClick={() => void run()} loading={running}>
              {t(
                alsoArchive
                  ? "mailSubscriptions.bulk.confirmArchive"
                  : "mailSubscriptions.bulk.confirm",
              )}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="text-role-body text-ink [word-break:keep-all]">
            {t("mailSubscriptions.bulk.explain")}
          </p>
          <ul className="flex flex-col divide-y divide-line rounded-card border border-line">
            {selected.map((row) => (
              <li key={`${row.linkedInboxAccountId ?? "primary"}:${row.sender}`} className="p-3">
                <p className="truncate text-role-label text-ink">{nameOf(row)}</p>
                <p className="truncate text-role-caption text-ink-muted">
                  {row.sender} · {accountOf(row)}
                </p>
                <p className="text-role-caption font-semibold text-state-danger-ink">
                  {t("senderUnsubscribe.cannotUndo")}
                </p>
              </li>
            ))}
          </ul>
          <Switch
            checked={alsoArchive}
            onChange={setAlsoArchive}
            disabled={running}
            label={t("mailSubscriptions.bulk.alsoArchive")}
          />
          <p className="text-role-caption text-ink-muted">{t("mailSubscriptions.bulk.capsNote")}</p>
          {error && (
            <p className="text-role-body text-state-danger-ink" role="alert">
              {error}
            </p>
          )}
        </div>
      </Sheet>
    </>
  );
}

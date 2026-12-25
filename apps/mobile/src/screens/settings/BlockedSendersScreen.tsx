/**
 * Blocked senders: the user's blocks and Unblock, which can also bring back the
 * mail the block moved (the server undoes its own batches, last 30 days).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { isApiError } from "../../api/client";
import type { SenderBlockWire } from "../../api/wire";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess, hapticWarning } from "../../platform/haptics";
import { Sheet } from "../../ui/Sheet";
import { EmptyState, ProblemState, SkeletonRows } from "../../ui/StateView";
import { notify } from "../../ui/StatusNote";
import { Switch } from "../../ui/Switch";
import { BLOCK_MODE_LABEL, blockErrorKey, blockName, blockUnanswered } from "../mail/block-model";
import { SettingsBack } from "./parts";

const KEY = ["mail", "sender-blocks"] as const;

export function BlockedSendersScreen() {
  const { t, tn } = useI18n();
  const qc = useQueryClient();
  const restoreId = useId();
  const [asking, setAsking] = useState<SenderBlockWire | null>(null);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocks = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => getServices().ep.senderBlocks.list({ signal }),
    staleTime: 0,
  });

  const ask = (block: SenderBlockWire) => {
    setRestore(false);
    setError(null);
    setAsking(block);
  };

  const unblock = async () => {
    if (!asking || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { restoring } = await getServices().ep.senderBlocks.remove(asking.id, restore);
      hapticSuccess();
      notify(
        t(restoring > 0 ? "blocks.unblocked.restoring" : "blocks.unblocked", {
          target: blockName(asking),
        }),
      );
      setAsking(null);
      void qc.invalidateQueries({ queryKey: ["mail"] });
    } catch (err) {
      hapticWarning();
      if (blockUnanswered(err)) {
        // It may have gone through: say so, and read the blocks and the mail again.
        notify(t("blocks.error.unblockUnknown", { target: blockName(asking) }));
        setAsking(null);
        void qc.invalidateQueries({ queryKey: ["mail"] });
        return;
      }
      setError(t(blockErrorKey(err)));
      if (isApiError(err) && err.status === 404) void blocks.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings">
      <SettingsBack to={{ name: "settings" }} label={t("settings.title")} />
      <h1 className="screen-title">{t("blocks.title")}</h1>
      <p className="settings__lede">{t("blocks.lede")}</p>
      {blocks.data ? (
        blocks.data.length === 0 ? (
          <EmptyState title={t("blocks.empty.title")} body={t("blocks.empty.body")} />
        ) : (
          <ul className="set-list card" aria-label={t("blocks.title")}>
            {blocks.data.map((block) => (
              <li key={block.id} className="set-row">
                <div className="set-row__control">
                  <span className="set-row__stack">
                    <span className="set-row__label blocked__name">{blockName(block)}</span>
                    <span className="set-row__hint">
                      {t(BLOCK_MODE_LABEL[block.mode])} ·{" "}
                      {tn("blocks.movedCount", block.appliedCount)}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="blocked__unblock"
                    aria-label={t("blocks.unblock.aria", { target: blockName(block) })}
                    onClick={() => ask(block)}
                  >
                    {t("blocks.unblock")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )
      ) : blocks.isError ? (
        <ProblemState
          kind={isApiError(blocks.error) && blocks.error.isOffline ? "offline" : "error"}
          onRetry={() => void blocks.refetch()}
        />
      ) : (
        <SkeletonRows rows={3} label={t("blocks.loading")} />
      )}
      <Sheet
        open={asking !== null}
        onClose={() => (busy ? undefined : setAsking(null))}
        title={t("blocks.unblock.title")}
        subtitle={asking ? blockName(asking) : undefined}
        footer={
          <>
            {error ? (
              <p className="blocked__error" role="alert">
                {error}
              </p>
            ) : null}
            <button
              type="button"
              className="sheet-cta"
              disabled={busy}
              onClick={() => void unblock()}
            >
              {t("blocks.unblock")}
            </button>
          </>
        }
      >
        <p className="blocked__desc">{t("blocks.unblock.desc")}</p>
        {asking && asking.appliedCount > 0 ? (
          <label className="set-row__control set-row__control--toggle" htmlFor={restoreId}>
            <span className="set-row__stack">
              <span className="set-row__label">{t("blocks.unblock.restore")}</span>
              <span className="set-row__hint">{t("blocks.unblock.restoreHint")}</span>
            </span>
            <Switch id={restoreId} checked={restore} onChange={setRestore} />
          </label>
        ) : null}
      </Sheet>
    </div>
  );
}

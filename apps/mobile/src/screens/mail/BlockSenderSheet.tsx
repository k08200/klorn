/**
 * Block sender: who (this address, or its whole domain when the server allows
 * it), where their mail goes, and whether the mail already here goes too.
 * Nothing is written before the Block button.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { isApiError } from "../../api/client";
import type { BlockPreviewSide, SenderBlockMode, SenderBlockScope } from "../../api/wire";
import { getServices } from "../../app/services";
import { useI18n } from "../../i18n/I18nProvider";
import { hapticSuccess, hapticWarning } from "../../platform/haptics";
import { Sheet } from "../../ui/Sheet";
import "../../ui/lane-options.css";
import { ProblemState, SkeletonRows } from "../../ui/StateView";
import { Switch } from "../../ui/Switch";
import {
  BLOCK_MODE_LABEL,
  BLOCK_MODES,
  blockErrorKey,
  blockedNotice,
  blockName,
  blockUnanswered,
} from "./block-model";
import type { MailTarget } from "./controller";
import { senderLabel } from "./model";

export function BlockSenderSheet({
  target,
  onClose,
  onBlocked,
}: {
  target: MailTarget | null;
  onClose: () => void;
  onBlocked: (message: string, moved: boolean) => void;
}) {
  const { t, tn } = useI18n();
  const id = useId();
  const emailId = target?.id;
  const [scope, setScope] = useState<SenderBlockScope>("SENDER");
  const [mode, setMode] = useState<SenderBlockMode>("SPAM");
  const [existing, setExisting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useQuery({
    queryKey: ["mail", "block-preview", emailId],
    queryFn: ({ signal }) => getServices().ep.senderBlocks.preview(emailId ?? "", { signal }),
    enabled: emailId !== undefined,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    meta: { persist: false },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: another mail starts fresh.
  useEffect(() => {
    setScope("SENDER");
    setMode("SPAM");
    setExisting(true);
    setError(null);
  }, [emailId]);

  const sides: Array<[SenderBlockScope, BlockPreviewSide]> = preview.data
    ? [
        ["SENDER", preview.data.sender],
        ...(preview.data.domain
          ? ([["DOMAIN", preview.data.domain]] as Array<[SenderBlockScope, BlockPreviewSide]>)
          : []),
      ]
    : [];
  const chosen = sides.find(([s]) => s === scope)?.[1];

  const block = async () => {
    if (!emailId || !chosen || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await getServices().ep.senderBlocks.create({
        emailId,
        scope,
        mode,
        applyToExisting: existing && chosen.count > 0,
      });
      const told = blockedNotice(created);
      const who = blockName(created.block);
      hapticSuccess();
      onBlocked(
        told.count === undefined
          ? t(told.key, { target: who })
          : tn("blocks.done.moved", told.count, { target: who }),
        told.moved,
      );
      onClose();
    } catch (err) {
      hapticWarning();
      if (blockUnanswered(err)) {
        // It may have gone through: say so, and let the lists be read again.
        onBlocked(
          t("blocks.error.blockUnknown", { target: blockName({ scope, value: chosen.value }) }),
          false,
        );
        onClose();
        return;
      }
      setError(t(blockErrorKey(err)));
    } finally {
      setBusy(false);
    }
  };

  const refused = isApiError(preview.error) && !preview.error.isOffline && preview.error.serverCode;
  return (
    <Sheet
      open={target !== null}
      onClose={() => (busy ? undefined : onClose())}
      title={t("blocks.sheet.title")}
      subtitle={target ? senderLabel(target.from) : undefined}
      footer={
        <>
          {error ? (
            <p className="block-sheet__error" role="alert">
              {error}
            </p>
          ) : null}
          <button
            type="button"
            className="sheet-cta"
            disabled={busy || !chosen}
            onClick={() => void block()}
          >
            {t("blocks.sheet.go")}
          </button>
          <p className="lane-sheet__learn">{t("blocks.sheet.note")}</p>
        </>
      }
    >
      {preview.isError ? (
        refused ? (
          <p className="block-sheet__error" role="alert">
            {t(blockErrorKey(preview.error))}
          </p>
        ) : (
          <ProblemState
            compact
            kind={isApiError(preview.error) && preview.error.isOffline ? "offline" : "error"}
            onRetry={() => void preview.refetch()}
          />
        )
      ) : !preview.data ? (
        <SkeletonRows rows={2} label={t("blocks.sheet.loading")} />
      ) : (
        <div className="block-sheet">
          <fieldset className="lane-options">
            <legend className="sr-only">{t("blocks.sheet.who")}</legend>
            {sides.map(([value, side]) => (
              <label
                key={value}
                className="lane-option"
                data-on={scope === value || undefined}
                htmlFor={`${id}-${value}`}
              >
                <span className="lane-option__text">
                  <span className="block-sheet__who">
                    {t(value === "SENDER" ? "blocks.sheet.sender" : "blocks.sheet.domain", {
                      target: blockName({ scope: value, value: side.value }),
                    })}
                  </span>
                  <span className="lane-option__desc">
                    {side.truncated
                      ? tn("blocks.sheet.countNewest", side.count)
                      : tn("blocks.sheet.count", side.count)}
                  </span>
                </span>
                <input
                  id={`${id}-${value}`}
                  type="radio"
                  name={id}
                  className="lane-option__radio"
                  checked={scope === value}
                  onChange={() => setScope(value)}
                />
              </label>
            ))}
          </fieldset>
          <div className="block-sheet__where">
            <span id={`${id}-where`} className="section-label">
              {t("blocks.sheet.where")}
            </span>
            <div className="segmented" role="radiogroup" aria-labelledby={`${id}-where`}>
              {BLOCK_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  // biome-ignore lint/a11y/useSemanticElements: the app's segmented control.
                  role="radio"
                  aria-checked={mode === m}
                  className="segmented__item"
                  onClick={() => setMode(m)}
                >
                  {t(BLOCK_MODE_LABEL[m])}
                </button>
              ))}
            </div>
          </div>
          {chosen && chosen.count > 0 ? (
            <label className="pin-toggle" htmlFor={`${id}-existing`}>
              <span className="pin-toggle__text">
                <span className="pin-toggle__title">{t("blocks.sheet.existing")}</span>
              </span>
              <Switch id={`${id}-existing`} checked={existing} onChange={setExisting} />
            </label>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}

"use client";

/**
 * "Block sender…" confirm sheet (docs/design/mail-cleanup-actions.md, PR4).
 * Standalone: a mail's row sheet, row menu or reader More menu opens it with the
 * mail's id once the mail-actions web PR wires those entries. Shown only while
 * /me opens the feature (user.senderBlock).
 *
 * The user picks the sender (the default, decision 3) or the whole domain (not
 * offered for a public mailbox domain or their own), where the mail goes (Spam
 * by default, decision 1), and whether the mail already here moves too (on by
 * default, decision 4) with its count. The copy says Klorn moves blocked mail
 * after it syncs, so a phone mail app may notify first. The sheet is the
 * confirmation: nothing is written before Block is pressed.
 */

import { useEffect, useId, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import {
  type BlockCreated,
  type BlockPreview,
  blockedToast,
  blockedToastTone,
  blockSender,
  blockWarningKeys,
  MODE_LABEL_KEYS,
  NEW_MAIL_KEYS,
  previewSenderBlock,
  SENDER_BLOCK_MODES,
  type SenderBlockMode,
  type SenderBlockScope,
  senderBlockFailureKey,
  senderBlockVisible,
} from "../lib/sender-blocks";
import { useToast } from "./toast";
import Button from "./ui/button";
import SegmentedControl from "./ui/segmented-control";
import { Sheet } from "./ui/sheet";

const CHOICE =
  "flex min-h-11 items-start gap-3 cursor-pointer rounded-control px-2 py-2 hover:bg-surface-hover transition aria-disabled:cursor-not-allowed aria-disabled:opacity-60";
const INPUT =
  "mt-0.5 w-4 h-4 border-line-strong bg-surface-raised text-accent-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 focus-visible:ring-offset-1 focus-visible:ring-offset-white";

export interface BlockSenderSheetProps {
  /** The mail whose sender is blocked; null keeps the sheet closed. */
  emailId: string | null;
  onClose: () => void;
  /** After a block was written (the list may drop the mail it moved). */
  onBlocked?: (created: BlockCreated) => void;
}

function countLabel(
  t: (key: string, vars?: Record<string, string>) => string,
  side: { count: number; truncated: boolean },
) {
  return side.truncated
    ? t("senderBlock.sheet.existing.newest", { count: String(side.count) })
    : t("senderBlock.sheet.existing", { count: String(side.count) });
}

export function BlockSenderSheet({ emailId, onClose, onBlocked }: BlockSenderSheetProps) {
  const { user } = useAuth();
  const { t } = useT();
  const { toast } = useToast();
  const name = useId();
  const applyId = useId();
  const [preview, setPreview] = useState<BlockPreview | null>(null);
  const [loadFailed, setLoadFailed] = useState<string | null>(null);
  const [scope, setScope] = useState<SenderBlockScope>("SENDER");
  const [mode, setMode] = useState<SenderBlockMode>("SPAM");
  const [applyToExisting, setApplyToExisting] = useState(true);
  const [busy, setBusy] = useState(false);
  const open = emailId !== null && senderBlockVisible(user);

  useEffect(() => {
    if (!open || !emailId) return;
    let live = true;
    setPreview(null);
    setLoadFailed(null);
    setScope("SENDER");
    setMode("SPAM");
    setApplyToExisting(true);
    previewSenderBlock(emailId)
      .then((reply) => {
        if (!live) return;
        if (reply.ok) setPreview(reply.data);
        else setLoadFailed(senderBlockFailureKey(reply));
      })
      .catch(() => live && setLoadFailed("senderBlock.error.failed"));
    return () => {
      live = false;
    };
  }, [open, emailId]);

  const side = preview
    ? scope === "DOMAIN" && preview.domain
      ? preview.domain
      : preview.sender
    : null;

  const warnings = blockWarningKeys(preview, side);

  const run = async () => {
    if (!emailId || !preview) return;
    setBusy(true);
    try {
      const reply = await blockSender({ scope, emailId, mode, applyToExisting });
      if (!reply.ok) {
        toast(t(senderBlockFailureKey(reply)), "error");
        return;
      }
      const done = blockedToast(reply.data);
      toast(t(done.key, done.vars), blockedToastTone(reply.data));
      onBlocked?.(reply.data);
      onClose();
    } catch {
      toast(t("senderBlock.error.failed"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={busy ? () => {} : onClose}
      closeUnavailable={busy}
      title={t("senderBlock.sheet.title")}
      description={t("senderBlock.latency")}
      handle
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={run} loading={busy} disabled={!preview}>
            {t("senderBlock.sheet.block")}
          </Button>
        </div>
      }
    >
      {loadFailed ? (
        <p role="alert" className="text-role-body text-state-danger-ink">
          {t(loadFailed)}
        </p>
      ) : !preview ? (
        <p className="text-role-body text-ink-mid">{t("common.loading")}</p>
      ) : (
        <div className="space-y-4">
          <fieldset className="space-y-1">
            <legend className="text-role-label text-ink-mid">{t("senderBlock.sheet.who")}</legend>
            <label className={CHOICE}>
              <input
                type="radio"
                name={name}
                checked={scope === "SENDER"}
                onChange={() => setScope("SENDER")}
                disabled={busy}
                className={`${INPUT} rounded-full`}
              />
              <span className="min-w-0">
                <span className="block truncate text-role-body font-medium text-ink">
                  {t("senderBlock.sheet.sender", { target: preview.sender.value })}
                </span>
                <span className="block text-role-caption text-ink-mid">
                  {countLabel(t, preview.sender)}
                </span>
              </span>
            </label>
            <label className={CHOICE} aria-disabled={preview.domain === null}>
              <input
                type="radio"
                name={name}
                checked={scope === "DOMAIN"}
                onChange={() => setScope("DOMAIN")}
                disabled={busy || preview.domain === null}
                className={`${INPUT} rounded-full`}
              />
              <span className="min-w-0">
                <span className="block truncate text-role-body font-medium text-ink">
                  {preview.domain
                    ? t("senderBlock.sheet.domain", { target: preview.domain.value })
                    : t("senderBlock.sheet.domain.unavailable")}
                </span>
                <span className="block text-role-caption text-ink-mid">
                  {preview.domain
                    ? countLabel(t, preview.domain)
                    : t("senderBlock.error.publicDomain")}
                </span>
              </span>
            </label>
            <p className="px-2 text-role-caption text-ink-mid">
              {t("senderBlock.sheet.replacesPin")}
            </p>
          </fieldset>
          {warnings.length > 0 && (
            <ul className="space-y-1 rounded-control border border-state-warn-line bg-state-warn-bg px-3 py-2 text-role-caption text-state-warn-ink">
              {warnings.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ul>
          )}
          <div className="space-y-1">
            <p className="text-role-label text-ink-mid">{t("senderBlock.sheet.where")}</p>
            <SegmentedControl
              ariaLabel={t("senderBlock.sheet.where")}
              segments={SENDER_BLOCK_MODES.map((id) => ({ id, label: t(MODE_LABEL_KEYS[id]) }))}
              value={mode}
              onChange={setMode}
              disabled={busy}
              tall
            />
            <p className="px-2 text-role-caption text-ink-2">{t(NEW_MAIL_KEYS[mode])}</p>
          </div>
          <label htmlFor={applyId} className={CHOICE}>
            <input
              id={applyId}
              type="checkbox"
              checked={applyToExisting}
              onChange={(e) => setApplyToExisting(e.target.checked)}
              disabled={busy || !side || side.count === 0}
              className={`${INPUT} rounded`}
            />
            <span>
              <span className="block text-role-body font-medium text-ink">
                {t("senderBlock.sheet.apply")}
              </span>
              <span className="block text-role-caption text-ink-mid">
                {side ? countLabel(t, side) : ""}
              </span>
            </span>
          </label>
        </div>
      )}
    </Sheet>
  );
}

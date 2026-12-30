"use client";

// Settings → Lanes & rules: "Blocked senders" (docs/design/mail-cleanup-actions.md,
// PR4). Shown only while the API's SENDER_BLOCK_ENABLED opens it to this user
// (/me user.senderBlock). Lists each block with where its mail goes and how many
// arriving mails it moved; unblocking asks first and can also bring that mail
// back. Klorn moves blocked mail after it syncs, so the copy says a phone mail
// app may notify first.

import { useCallback, useEffect, useId, useState } from "react";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import { Sheet } from "../../../components/ui/sheet";
import { useAuth } from "../../../lib/auth";
import { useT } from "../../../lib/i18n";
import {
  blockTarget,
  listSenderBlocks,
  MODE_LABEL_KEYS,
  offersRestore,
  type SenderBlock,
  senderBlockFailureKey,
  senderBlockVisible,
  unblockSender,
} from "../../../lib/sender-blocks";
import { PANEL } from "./shared";

const CHECKBOX =
  "mt-0.5 w-4 h-4 rounded border-line-strong bg-surface-raised text-accent-deep focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 focus-visible:ring-offset-1 focus-visible:ring-offset-white";

function UnblockSheet({
  block,
  onClose,
  onDone,
}: {
  block: SenderBlock | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useT();
  const { toast } = useToast();
  const restoreId = useId();
  const [restore, setRestore] = useState(true);
  const [busy, setBusy] = useState(false);
  // The last block shown, so the title stays while the sheet animates closed.
  const [shown, setShown] = useState<SenderBlock | null>(block);

  useEffect(() => {
    if (!block) return;
    setShown(block);
    setRestore(true);
  }, [block]);

  const run = async () => {
    if (!block) return;
    setBusy(true);
    try {
      const reply = await unblockSender(block.id, restore && offersRestore(block));
      if (!reply.ok) {
        toast(t(senderBlockFailureKey(reply)), "error");
        return;
      }
      const key =
        reply.data.restoring > 0 ? "senderBlock.unblocked.restoring" : "senderBlock.unblocked";
      toast(t(key, { target: blockTarget(block) }), "success");
      await onDone();
      onClose();
    } catch {
      toast(t("senderBlock.error.failed"), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={block !== null}
      onClose={busy ? () => {} : onClose}
      closeUnavailable={busy}
      title={t("senderBlock.unblock.title", { target: shown ? blockTarget(shown) : "" })}
      description={t("senderBlock.unblock.desc")}
      handle
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={run} loading={busy}>
            {t("senderBlock.unblock")}
          </Button>
        </div>
      }
    >
      {offersRestore(shown) && (
        <label
          htmlFor={restoreId}
          className="flex min-h-11 items-start gap-3 cursor-pointer rounded-control px-2 py-2 hover:bg-surface-hover transition"
        >
          <input
            id={restoreId}
            type="checkbox"
            checked={restore}
            disabled={busy}
            onChange={(e) => setRestore(e.target.checked)}
            className={CHECKBOX}
          />
          <span>
            <span className="block text-role-body font-medium text-ink">
              {shown?.restorable === undefined
                ? t("senderBlock.unblock.restore")
                : t("senderBlock.unblock.restoreCount", { count: String(shown.restorable) })}
            </span>
            <span className="block text-role-caption text-ink-mid">
              {t("senderBlock.unblock.restore.desc")}
            </span>
          </span>
        </label>
      )}
    </Sheet>
  );
}

function BlockRow({ block, onUnblock }: { block: SenderBlock; onUnblock: () => void }) {
  const { t } = useT();
  const target = blockTarget(block);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="truncate text-role-body font-medium text-ink">{target}</p>
        <p className="text-role-caption text-ink-mid">
          {t(MODE_LABEL_KEYS[block.mode])} ·{" "}
          {t("senderBlock.movedCount", { count: String(block.appliedCount) })}
        </p>
      </div>
      <Button
        variant="secondary"
        onClick={onUnblock}
        aria-label={t("senderBlock.unblock.aria", { target })}
      >
        {t("senderBlock.unblock")}
      </Button>
    </li>
  );
}

export function BlockedSendersPanel({ onUnblocked }: { onUnblocked?: () => void }) {
  const { user } = useAuth();
  const { t } = useT();
  const visible = senderBlockVisible(user);
  const [blocks, setBlocks] = useState<SenderBlock[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [unblocking, setUnblocking] = useState<SenderBlock | null>(null);

  const load = useCallback(async () => {
    try {
      const reply = await listSenderBlocks();
      setFailed(!reply.ok);
      // A failed refresh keeps the list it had; the alert says it may be stale.
      if (reply.ok) setBlocks(reply.data.blocks);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (visible) void load();
  }, [visible, load]);

  // The block's own pin went with it.
  const unblocked = async () => {
    onUnblocked?.();
    await load();
  };

  if (!visible) return null;

  return (
    <div className={`${PANEL} mt-4 p-5 space-y-2`}>
      <h3 className="font-medium">{t("senderBlock.settings.title")}</h3>
      <p className="text-role-body text-ink-mid">{t("senderBlock.settings.desc")}</p>
      {failed && (
        <p role="alert" className="text-role-body text-state-danger-ink">
          {t("senderBlock.error.loadFailed")}
        </p>
      )}
      {blocks === null ? (
        failed ? null : (
          <p className="text-role-body text-ink-mid">{t("common.loading")}</p>
        )
      ) : blocks.length === 0 ? (
        <p className="text-role-body text-ink-mid">{t("senderBlock.settings.empty")}</p>
      ) : (
        <ul className="divide-y divide-line/70">
          {blocks.map((block) => (
            <BlockRow key={block.id} block={block} onUnblock={() => setUnblocking(block)} />
          ))}
        </ul>
      )}
      <UnblockSheet block={unblocking} onClose={() => setUnblocking(null)} onDone={unblocked} />
    </div>
  );
}

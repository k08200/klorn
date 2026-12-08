"use client";

/**
 * The one confirmation of an unsubscribe (docs/design/mail-cleanup-actions.md,
 * PR5, decision 5): what will happen, before anything does. It names the method;
 * for a mailto (also when it is a one-click's fallback) the recipient and the
 * account it is sent from, and that a send receipt is kept; that it cannot be
 * undone; and "also archive existing mail from this sender", on by default. A
 * list page handed back opens in the system browser (openExternal: a plain
 * window.open is a silent no-op in the desktop and mobile shells).
 *
 * Shown only when the server opened the combined action to this user
 * (`user.unsubscribeActions`); otherwise the callers keep the plain unsubscribe.
 *
 * With `user.senderBlock` as well, "Also block this sender" (off by default:
 * decision 5 offers the block separately) blocks the sender for the mail that
 * arrives from now on; the mail already here stays the archive's choice above.
 */

import type { SenderUnsubscribePreview, SenderUnsubscribeResult } from "@klorn/contract";
import { useEffect, useId, useState } from "react";
import { useAuth } from "../lib/auth";
import { useT } from "../lib/i18n";
import { openExternal } from "../lib/native/shell";
import {
  alsoBlockOffered,
  previewSenderUnsubscribe,
  type SenderRef,
  senderUnsubscribeErrorKey,
  unsubscribeSender,
} from "../lib/sender-unsubscribe";
import { captureClientError } from "../lib/sentry";
import Button from "./ui/button";
import { Sheet } from "./ui/sheet";
import Switch from "./ui/switch";

interface UnsubscribeSheetProps {
  /** The mail or sender to unsubscribe from; null while closed. */
  target: SenderRef | null;
  onClose: () => void;
  /** After it ran (the link, if any, already opened). */
  onDone: (result: SenderUnsubscribeResult) => void;
}

type Load =
  | { kind: "loading" }
  | { kind: "ready"; preview: SenderUnsubscribePreview }
  | { kind: "error"; key: string };

/** Only a plain web page is ever opened. */
const isWebUrl = (url: string) => /^https?:\/\//i.test(url);

function MethodLines({ preview }: { preview: SenderUnsubscribePreview }) {
  const { t } = useT();
  const account = preview.accountLabel ?? t("senderUnsubscribe.account.primary");
  const recipient = preview.mailtoRecipient;
  const lines: string[] = [];
  if (preview.method === "one-click") {
    lines.push(t("senderUnsubscribe.method.oneClick"));
    if (recipient) lines.push(t("senderUnsubscribe.method.mailtoFallback", { account, recipient }));
  } else if (preview.method === "mailto" && recipient) {
    lines.push(t("senderUnsubscribe.method.mailto", { account, recipient }));
  } else {
    lines.push(
      t("senderUnsubscribe.method.link", {
        host: preview.linkHost ?? t("senderUnsubscribe.method.linkUnknownHost"),
      }),
    );
  }
  return (
    <div className="flex flex-col gap-2 text-role-body text-ink [word-break:keep-all]">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {recipient && preview.method !== "link" && (
        <p className="text-role-caption text-ink-muted">{t("senderUnsubscribe.receiptNote")}</p>
      )}
      {preview.method !== "link" && (
        <p className="text-role-label font-semibold text-state-danger-ink">
          {t("senderUnsubscribe.cannotUndo")}
        </p>
      )}
    </div>
  );
}

export function UnsubscribeSheet({ target, onClose, onDone }: UnsubscribeSheetProps) {
  const { t } = useT();
  const { user } = useAuth();
  const blockNoteId = useId();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [alsoArchive, setAlsoArchive] = useState(true);
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const open = target !== null;
  const targetKey = target ? JSON.stringify(target) : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the target's identity is the trigger
  useEffect(() => {
    if (!target) return;
    let live = true;
    setLoad({ kind: "loading" });
    setAlsoArchive(true);
    setAlsoBlock(false);
    setRunError(null);
    previewSenderUnsubscribe(target)
      .then((preview) => live && setLoad({ kind: "ready", preview }))
      .catch((err) => {
        captureClientError(err, { scope: "email.unsubscribe.preview" });
        if (live) setLoad({ kind: "error", key: senderUnsubscribeErrorKey(err) });
      });
    return () => {
      live = false;
    };
  }, [targetKey]);

  const preview = load.kind === "ready" ? load.preview : null;
  const name = preview ? (preview.displayName ?? preview.sender ?? "") : "";
  const canArchive = preview !== null && preview.archivable > 0 && !preview.archiveTooMany;
  const archiving = canArchive && alsoArchive;
  // Both flags, and a sender address to block.
  const blockOffered = alsoBlockOffered(user) && preview?.sender != null;
  const blocking = blockOffered && alsoBlock;

  const confirm = async () => {
    if (!target || !preview || running) return;
    setRunning(true);
    setRunError(null);
    try {
      const result = await unsubscribeSender(
        { emailId: preview.emailId },
        archiving,
        preview.mailtoRecipient,
        blocking,
      );
      if (!result.unsubscribe.done && isWebUrl(result.unsubscribe.url)) {
        await openExternal(result.unsubscribe.url);
      }
      onDone(result);
    } catch (err) {
      captureClientError(err, { scope: "email.unsubscribe.run" });
      setRunError(t(senderUnsubscribeErrorKey(err)));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={running ? () => undefined : onClose}
      closeUnavailable={running}
      title={
        name ? t("senderUnsubscribe.title", { sender: name }) : t("senderUnsubscribe.titleBare")
      }
      closeLabel={t("keys.sheet.close")}
      handle
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            onClick={() => void confirm()}
            disabled={!preview}
            loading={running}
          >
            {t(archiving ? "senderUnsubscribe.confirmArchive" : "senderUnsubscribe.confirm")}
          </Button>
        </>
      }
    >
      {load.kind === "loading" && (
        <p className="text-role-body text-ink-muted" role="status">
          {t("senderUnsubscribe.loading")}
        </p>
      )}
      {load.kind === "error" && (
        <p className="text-role-body text-state-danger-ink" role="alert">
          {t(load.key)}
        </p>
      )}
      {preview && (
        <div className="flex flex-col gap-4">
          {preview.sender && (
            <p className="truncate text-role-caption text-ink-muted">
              {preview.sender}
              {" · "}
              {preview.accountLabel ?? t("senderUnsubscribe.account.primary")}
            </p>
          )}
          <MethodLines preview={preview} />
          <div className="flex flex-col gap-1">
            <Switch
              checked={archiving}
              onChange={setAlsoArchive}
              disabled={!canArchive || running}
              label={t("senderUnsubscribe.alsoArchive", { count: String(preview.archivable) })}
            />
            {preview.archiveTooMany && (
              <p className="text-role-caption text-ink-muted">
                {t("senderUnsubscribe.archiveTooMany")}
              </p>
            )}
            {canArchive && (
              <p className="text-role-caption text-ink-muted">
                {t("senderUnsubscribe.archiveUndoNote")}
              </p>
            )}
          </div>
          {blockOffered && (
            <div className="flex flex-col gap-1">
              <Switch
                checked={blocking}
                onChange={setAlsoBlock}
                disabled={running}
                label={t("senderUnsubscribe.alsoBlock")}
                describedBy={blockNoteId}
              />
              <p id={blockNoteId} className="text-role-caption text-ink-muted">
                {t("senderUnsubscribe.alsoBlockNote")}
              </p>
            </div>
          )}
          {runError && (
            <p className="text-role-body text-state-danger-ink" role="alert">
              {runError}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}

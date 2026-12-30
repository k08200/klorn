"use client";

/**
 * A picture from a mail, on screen (ATTACHMENT_VIEW_ENABLED: the server marks
 * the attachments with `canView`). Its own chunk, loaded when one is opened.
 *
 * The bytes come from GET …/attachments/:id/view, which serves only checked
 * PNG, JPEG, GIF or WebP, and they are drawn in an <img>, where nothing inside a
 * file can run. One picture is loaded at a time; closing or moving on stops the
 * load and gives the memory back. Download stays beside it for every file.
 */

import { useEffect, useRef, useState } from "react";
import Button from "../../../components/ui/button";
import { Dialog } from "../../../components/ui/dialog";
import { API_BASE, authHeaders } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import type { EmailAttachment } from "./types";
import { type ViewFailure, viewFailureKey, viewFailureOf } from "./view-failure";

type Picture =
  | { state: "loading" }
  | { state: "shown"; url: string }
  | { state: "failed"; why: ViewFailure };

export function AttachmentViewer({
  emailId,
  pictures,
  startId,
  onDownload,
  onClose,
}: {
  emailId: string;
  /** The mail's attachments that can be shown, in the order of the list. */
  pictures: readonly EmailAttachment[];
  startId: string;
  onDownload: (attachment: EmailAttachment) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [currentId, setCurrentId] = useState(startId);
  const [attempt, setAttempt] = useState(0);
  const [actualSize, setActualSize] = useState(false);
  const areaRef = useRef<HTMLElement>(null);
  const index = Math.max(
    0,
    pictures.findIndex(({ id }) => id === currentId),
  );
  const current = pictures[index];
  const [picture, setPicture] = usePicture(emailId, current.id, attempt);

  const move = (step: number) => {
    const next = pictures[index + step];
    if (!next) return;
    setActualSize(false);
    setCurrentId(next.id);
    // The button may be disabled now; keep the keyboard in the dialog.
    areaRef.current?.focus();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={current.filename}
      size="lg"
      initialFocusRef={areaRef}
      footer={
        <>
          {pictures.length > 1 && (
            <div className="mr-auto flex items-center gap-2">
              <Button variant="ghost" onClick={() => move(-1)} disabled={index === 0}>
                {t("emailDetail.attachment.view.previous")}
              </Button>
              <span className="text-role-caption text-ink-2 tabular-nums">
                {t("emailDetail.attachment.view.position", {
                  index: String(index + 1),
                  total: String(pictures.length),
                })}
              </span>
              <Button
                variant="ghost"
                onClick={() => move(1)}
                disabled={index === pictures.length - 1}
              >
                {t("emailDetail.attachment.view.next")}
              </Button>
            </div>
          )}
          {picture.state === "shown" && (
            <Button
              variant="ghost"
              aria-pressed={actualSize}
              onClick={() => setActualSize((on) => !on)}
            >
              {t("emailDetail.attachment.view.actualSize")}
            </Button>
          )}
          <Button variant="secondary" onClick={() => onDownload(current)}>
            {t("emailDetail.attachment.view.download")}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <section
        ref={areaRef}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area must be reachable by keyboard (WCAG 2.1.1).
        tabIndex={0}
        aria-label={t("emailDetail.attachment.view.area")}
        aria-busy={picture.state === "loading"}
        onKeyDown={(event) => {
          // At actual size the arrows scroll the picture.
          if (actualSize || event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "ArrowLeft") move(-1);
          if (event.key === "ArrowRight") move(1);
        }}
        className={`focus-ring grid h-[calc(100dvh-16rem)] min-h-40 overflow-auto rounded-control bg-surface-shell ${
          actualSize
            ? ""
            : // One bounded row and column, so that the picture's 100% is the area's.
              `place-items-center ${picture.state === "shown" ? "grid-cols-1 grid-rows-1" : ""}`
        }`}
      >
        {picture.state === "loading" && (
          <p role="status" className="text-role-body text-ink-2">
            {t("emailDetail.attachment.view.loading")}
          </p>
        )}
        {picture.state === "failed" && (
          <div role="alert" className="flex max-w-sm flex-col items-center gap-3 p-4 text-center">
            <p className="text-role-body text-ink">{t(viewFailureKey(picture.why))}</p>
            {picture.why !== "tooLarge" && picture.why !== "notViewable" && (
              <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
                {t("emailDetail.attachment.view.retry")}
              </Button>
            )}
          </div>
        )}
        {picture.state === "shown" && (
          // biome-ignore lint/performance/noImgElement: a blob: URL of the user's own mail; next/image cannot optimise it.
          <img
            src={picture.url}
            alt={current.filename}
            onError={() => setPicture({ state: "failed", why: "notViewable" })}
            className={actualSize ? "max-w-none" : "max-h-full max-w-full object-contain"}
          />
        )}
      </section>
    </Dialog>
  );
}

/** Load one picture; the one before is stopped and its memory given back. */
function usePicture(emailId: string, attachmentId: string, attempt: number) {
  const [picture, setPicture] = useState<Picture>({ state: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the Try again button.
  useEffect(() => {
    const stop = new AbortController();
    let url: string | null = null;
    setPicture({ state: "loading" });
    (async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/email/${emailId}/attachments/${attachmentId}/view`,
          { headers: authHeaders(), signal: stop.signal },
        );
        if (!res.ok) {
          if (!stop.signal.aborted) setPicture({ state: "failed", why: viewFailureOf(res.status) });
          return;
        }
        const blob = await res.blob();
        if (stop.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPicture({ state: "shown", url });
      } catch (err) {
        if (stop.signal.aborted) return;
        captureClientError(err, { scope: "email.attachment.view", attachmentId });
        setPicture({ state: "failed", why: "failed" });
      }
    })();
    return () => {
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [emailId, attachmentId, attempt]);
  return [picture, setPicture] as const;
}

export default AttachmentViewer;

"use client";

/**
 * The reader's clean-up handed to the list (MAIL_CLEANUP, PR3): with the flag
 * on, the reader's Done / Delete / Report spam run on the action service and
 * land here with the batch in the URL (mail-cleanup-model.ts
 * `writeBatchHandoff`). The list offers its undo like the legacy archive /
 * delete hand-off, and it leaves on its own the same way. With the flag off the
 * parameters are never read.
 */

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "../../../components/toast";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { UNDO_NOTICE_SECONDS } from "../use-lane-move";
import { DONE_KEYS, errorCodeOf, errorKey, readBatchHandoff } from "./mail-cleanup-model";
import type { ReaderNotice } from "./mail-notices";
import { undoBatches } from "./use-mail-cleanup";

interface ReaderBatchOptions {
  enabled: boolean;
  setError: (message: string | null) => void;
  refresh: () => void;
}

export function useReaderBatch({ enabled, setError, refresh }: ReaderBatchOptions) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useT();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  // Set before the first await: a double tap never sends two undos.
  const inFlight = useRef(false);
  const handoff = useMemo(
    () => (enabled ? readBatchHandoff(searchParams) : null),
    [enabled, searchParams],
  );

  useEffect(() => {
    if (!handoff) return;
    const timer = setTimeout(() => router.replace("/email"), UNDO_NOTICE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [handoff, router]);

  const undo = async () => {
    if (!handoff || busy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const outcome = await undoBatches([handoff.batchId]);
      if (outcome.error || outcome.failed > 0) {
        if (outcome.error) captureClientError(outcome.error, { scope: "email.v2.readerBatchUndo" });
        setError(
          outcome.error ? t(errorKey(errorCodeOf(outcome.error))) : t("mailClean.undo.partial"),
        );
        router.replace("/email");
        return;
      }
      if (outcome.running) {
        toast(t("mailClean.restoring"), "info");
        router.replace("/email");
        return;
      }
      toast(t(outcome.late > 0 ? "mailClean.undo.late" : "mailV2.undo.restored"), "success");
      // A Gmail / Outlook mail comes back under its old id; an IMAP one later, under a new one.
      router.replace(
        outcome.late > 0 || outcome.restored === 0
          ? "/email"
          : `/email/${encodeURIComponent(handoff.emailId)}?markRead=false`,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      refresh();
    }
  };

  const notice: ReaderNotice | null = handoff && {
    action: handoff.action === "archive" ? "archive" : "delete",
    title: t(DONE_KEYS[handoff.action].one),
    subject: handoff.subject,
    busy,
    onUndo: () => void undo(),
    onDismiss: () => router.replace("/email"),
  };

  return { active: handoff !== null, busy, notice, undo };
}

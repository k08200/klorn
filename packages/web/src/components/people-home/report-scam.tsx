"use client";

import { useEffect, useState } from "react";
import {
  cleanupFlags,
  errorCodeOf,
  errorKey,
  failureKey,
} from "../../app/email/_v2/mail-cleanup-model";
import { UndoBar } from "../../app/email/_v2/undo-bar";
import { undoBatches } from "../../app/email/_v2/use-mail-cleanup";
import { ReaderActionRefused, runReaderMailAction } from "../../app/email/[id]/_v2/reader-cleanup";
import { useInvalidateNeedsYou } from "../../app/today/use-needs-you";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { captureClientError } from "../../lib/sentry";
import { useToast } from "../toast";
import type { PeopleState } from "./people-context";

/** The mail stays in "Recently cleaned" of Mail after the notice is gone. */
const NOTICE_MS = 12_000;

interface Reported {
  emailId: string;
  personKey: string;
  subject: string;
  batchId: string;
}

/**
 * "Report as scam" on a mail with a warning: Mail's own Report spam, and the
 * person leaves the strip. The undo stands on Home, since their sheet is gone.
 * `report` is null where the spam action is off for the user.
 */
export function useReportScam(people: PeopleState | null) {
  const { t } = useT();
  const { user } = useAuth();
  const { toast } = useToast();
  const refresh = useInvalidateNeedsYou();
  const [reported, setReported] = useState<Reported | null>(null);
  const [busy, setBusy] = useState(false);
  const flags = cleanupFlags(user);

  useEffect(() => {
    if (!reported) return;
    const timer = window.setTimeout(() => setReported(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [reported]);

  const report = async (mail: Omit<Reported, "batchId">) => {
    if (busy) return;
    setBusy(true);
    try {
      const { batchId } = await runReaderMailAction(flags, "spam", mail.emailId);
      people?.markAnswered(mail.emailId, mail.personKey);
      if (batchId) setReported({ ...mail, batchId });
      void refresh();
    } catch (err) {
      captureClientError(err, { scope: "peopleHome.reportScam" });
      const why =
        err instanceof ReaderActionRefused ? failureKey(err.failures) : errorKey(errorCodeOf(err));
      const said = [t("mailClean.failed.none"), t(why)].join(" ");
      toast(said, "error");
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!reported || busy) return;
    setBusy(true);
    const outcome = await undoBatches([reported.batchId]);
    setBusy(false);
    setReported(null);
    if (outcome.error || outcome.failed > 0) {
      if (outcome.error) captureClientError(outcome.error, { scope: "peopleHome.reportScam.undo" });
      toast(
        t(outcome.error ? errorKey(errorCodeOf(outcome.error)) : "mailClean.undo.partial"),
        "error",
      );
      return;
    }
    // An IMAP mail comes back with the next sync, under a new id.
    if (outcome.late === 0) people?.restoreAnswered(reported.emailId, reported.personKey);
    toast(t(outcome.late > 0 ? "mailClean.undo.late" : "mailV2.undo.restored"), "success");
    void refresh();
  };

  return {
    report: flags.spam ? report : null,
    busy,
    notice: reported && (
      <UndoBar
        title={t("peopleHome.scam.done")}
        detail={reported.subject}
        undoLabel={t("mailV2.undo")}
        busy={busy}
        onUndo={() => void undo()}
        onDismiss={() => setReported(null)}
      />
    ),
  };
}

export type ReportScam = ReturnType<typeof useReportScam>;

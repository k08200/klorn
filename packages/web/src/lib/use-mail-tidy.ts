"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useToast } from "../components/toast";
import { useAuth } from "./auth";
import { useT } from "./i18n";
import {
  chooseTidySender,
  loadTidy,
  MAIL_TIDY_KEY,
  mailTidyVisible,
  type SenderChoice,
  senderLabel,
  type TidySender,
} from "./mail-tidy";
import { captureClientError } from "./sentry";

/** The auto-delete overview, shared by every place that shows it, and its actions. */
export function useMailTidy() {
  const { user } = useAuth();
  const { t } = useT();
  const { toast } = useToast();
  const client = useQueryClient();
  const visible = mailTidyVisible(user);
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: MAIL_TIDY_KEY, queryFn: loadTidy, enabled: visible });

  /** Run one change, say how it went, and read the overview again. */
  const run = useCallback(
    async <T>(work: () => Promise<T>, said: ((result: T) => string) | null) => {
      setBusy(true);
      try {
        const result = await work();
        if (said) toast(said(result), "success");
      } catch (err) {
        captureClientError(err, { scope: "mail-tidy" });
        toast(t("mailTidy.error"), "error");
      } finally {
        await client.invalidateQueries({ queryKey: MAIL_TIDY_KEY });
        setBusy(false);
      }
    },
    [client, t, toast],
  );

  const choose = (sender: TidySender, choice: SenderChoice) =>
    run(
      () => chooseTidySender(sender.id, choice),
      () =>
        t(choice === "DELETE" ? "mailTidy.chosen.delete" : "mailTidy.chosen.keep", {
          sender: senderLabel(sender),
        }),
    );

  return {
    visible,
    data: visible ? query.data : undefined,
    failed: query.isError,
    busy,
    run,
    choose,
  };
}

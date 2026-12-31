"use client";

import { useState } from "react";
import { useAuth } from "./auth";
import { useT } from "./i18n";
import { isSendLimit, maySendOwnMail, ownSendRefusal, type SendRefusal } from "./own-send";
import { useDisplayTimeZone } from "./use-time-zone";

/** For every place where a mail is written: may it be sent, and what a full day says. */
export function useOwnSend(): {
  allowed: boolean;
  refusalText: (refusal: SendRefusal | null) => string | null;
  /** The heading over `error` when it is the limit just said; else the box has its own. */
  headingFor: (error: string) => string | undefined;
} {
  const { user } = useAuth();
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const [limitSaid, setLimitSaid] = useState<string | null>(null);
  return {
    allowed: maySendOwnMail(user),
    refusalText: (refusal) => {
      const text = ownSendRefusal(refusal, locale, timeZone);
      if (isSendLimit(refusal)) setLimitSaid(text);
      return text;
    },
    headingFor: (error) => (error === limitSaid ? t("ownSend.limitTitle") : undefined),
  };
}

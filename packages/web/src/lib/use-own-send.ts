"use client";

import { useAuth } from "./auth";
import { useT } from "./i18n";
import { maySendOwnMail, ownSendRefusal, type SendRefusal } from "./own-send";
import { useDisplayTimeZone } from "./use-time-zone";

/** For every place where a mail is written: may it be sent, and what a full day says. */
export function useOwnSend(): {
  allowed: boolean;
  refusalText: (refusal: SendRefusal | null) => string | null;
} {
  const { user } = useAuth();
  const { locale } = useT();
  const timeZone = useDisplayTimeZone();
  return {
    allowed: maySendOwnMail(user),
    refusalText: (refusal) => ownSendRefusal(refusal, locale, timeZone),
  };
}

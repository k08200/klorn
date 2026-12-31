"use client";

/**
 * The line at a Send button whose request has no answer yet. While the API
 * restarts, the browser's own question before a write waits at the front server
 * and the page hears nothing for up to four minutes. The page cannot tell that
 * from a slow connection, nor whether the mail is on its way: it only says that
 * it waits. The request runs on, and its answer decides.
 */

import { useT } from "../../lib/i18n";
import { useSlow } from "../../lib/use-slow";

export const SEND_SLOW_MS = 5_000;

export function SendWaiting({ sending, className = "" }: { sending: boolean; className?: string }) {
  const { t } = useT();
  const slow = useSlow(sending, SEND_SLOW_MS);
  return (
    // Always there, so that a screen reader hears the words arrive; empty, it takes no room.
    <div
      role="status"
      className={`text-role-body text-ink-2 [word-break:keep-all] empty:absolute empty:w-0 empty:p-0 ${className}`}
    >
      {slow && t("write.waiting")}
    </div>
  );
}

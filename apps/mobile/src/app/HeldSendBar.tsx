/**
 * The mails the server is holding, once their confirm sheet is closed: how long
 * until each leaves, Undo until then, and what became of it (screens/mail/held-send.ts).
 */
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/I18nProvider";
import { onForegroundChange } from "../platform/app-lock";
import { useRouter } from "../router/Router";
import type { OutgoingMail } from "../screens/mail/compose";
import {
  type HeldMail,
  type HeldOwner,
  heldSends,
  useUnwatchedHeldSends,
} from "../screens/mail/held-send";
import { Snackbar } from "../ui/Snackbar";
import { notify } from "../ui/StatusNote";
import { useSecondsLeft } from "../ui/useSecondsLeft";
import { returnedMail } from "./requests";

export function HeldSendBar() {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const held = useUnwatchedHeldSends();
  const reopen = (mail: OutgoingMail, owner?: HeldOwner) => {
    if (owner?.reopen?.(mail)) return;
    returnedMail.request(mail);
    navigate({ name: "mail" });
  };
  useEffect(() =>
    heldSends.onEnd((mail, end, owner) => {
      if (end.kind === "sent") notify(t("reader.receipt.title"));
      if (end.kind === "cancelled") {
        notify(t("reader.held.cancelled"), "info");
        reopen(mail, owner);
      }
    }),
  );
  useEffect(() => onForegroundChange((active) => active && heldSends.wake()), []);
  // One line at a time: the newest that can still be taken back, else the newest.
  const shown = [...held].reverse().find((h) => h.phase === "held") ?? held[held.length - 1];
  return shown ? (
    <Line
      key={shown.id}
      held={shown}
      onOpen={() => reopen(shown.mail, heldSends.dismiss(shown.id))}
    />
  ) : null;
}

function Line({ held, onOpen }: { held: HeldMail; onOpen: () => void }) {
  const { t } = useI18n();
  const seconds = useSecondsLeft(held.phase === "held" ? held.until : null);
  const ended = held.phase === "failed" || held.phase === "unknown";
  const message =
    held.phase === "failed"
      ? t("reader.held.failed", { subject: held.mail.subject })
      : held.phase === "unknown"
        ? t("reader.send.unknown")
        : held.problem
          ? t(held.problem === "tooLate" ? "reader.held.tooLate" : "reader.held.cancelFailed")
          : held.cancelling
            ? t("reader.held.cancelling")
            : held.phase === "held"
              ? t("reader.held.countdown", { count: seconds })
              : t("reader.confirm.sending");
  const action =
    held.phase === "failed"
      ? { label: t("reader.held.open"), run: onOpen }
      : held.phase === "held" && !held.cancelling
        ? { label: t("reader.held.undo"), run: () => void heldSends.cancel(held.id) }
        : null;
  return createPortal(
    <Snackbar
      fixed
      raised
      message={message}
      spoken={
        held.phase === "held" && !held.problem && !held.cancelling
          ? t("reader.held.spoken")
          : undefined
      }
      tone={ended || held.problem ? "error" : "neutral"}
      icon="info"
      actionLabel={action?.label}
      onAction={action?.run}
      onClose={ended ? () => heldSends.dismiss(held.id) : undefined}
    />,
    document.body,
  );
}

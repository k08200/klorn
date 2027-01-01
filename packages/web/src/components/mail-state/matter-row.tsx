"use client";

import type { EmailListItem, MailState, SentMatter } from "@klorn/contract";
import Link from "next/link";
import type { ReactNode } from "react";
import { senderName } from "../../app/email/_v2/model";
import { useT } from "../../lib/i18n";
import {
  cameWords,
  dueWords,
  faceColour,
  lateWords,
  STATE_NAME_KEY,
  type Words,
} from "../../lib/mail-state";
import { type Clock, mailbox, recipients } from "../../lib/people-home";
import { faceLetters } from "../../lib/person-mail";
import { Icon, Icons } from "../icons";
import { Menu } from "../ui/menu";
import { useStateItems } from "./matter-actions";
import { StateFace } from "./state-face";
import { StateGlyph } from "./state-glyph";

/** Joins what is there; an empty part takes its dot with it. */
function Parts({ parts }: { parts: { id: string; node: ReactNode }[] }) {
  return parts.map(({ id, node }, index) => (
    <span key={id}>
      {index > 0 && " · "}
      {node}
    </span>
  ));
}

/** The state's sign, then by when, then why; nothing at all when nothing is known. */
export function StateLine({
  email,
  clock,
  named = false,
}: {
  email: Pick<EmailListItem, "mailState">;
  clock: Clock;
  /** Says the state's word too: where the list holds all of them. */
  named?: boolean;
}) {
  const { t, locale } = useT();
  const info = email.mailState;
  if (!info || info.state === "unsorted") return null;
  const say = (words: Words) => t(words.key, words.vars);
  const late = info.state === "mine" ? lateWords(info, clock) : null;
  const due = info.state === "mine" && !late ? dueWords(info, locale, clock) : null;
  const parts = [
    ...(named ? [{ id: "name", node: t(STATE_NAME_KEY[info.state]) }] : []),
    ...(info.missed ? [{ id: "missed", node: t("state.missed") }] : []),
    ...(late ? [{ id: "late", node: <b className="ms-late">{say(late)}</b> }] : []),
    ...(due ? [{ id: "due", node: say(due) }] : []),
    ...(info.why ? [{ id: "why", node: info.why }] : []),
  ];
  if (parts.length === 0) return null;
  return (
    <span className="ms-row-why" data-testid="matter-why">
      <StateGlyph state={info.state} />
      <span className="sr-only">{!named && `${t(STATE_NAME_KEY[info.state])}: `}</span>
      <span className="ms-row-why-text">
        <Parts parts={parts} />
      </span>
    </span>
  );
}

/**
 * One matter: who, how many mails, when; what it is about; where it stands and why. The
 * controls lie beside the link, never inside it.
 */
export function MatterRow({
  email,
  clock,
  href,
  selected = false,
  named = false,
  pick,
  actions,
}: {
  email: EmailListItem;
  clock: Clock;
  href: string;
  selected?: boolean;
  named?: boolean;
  /** The box over the face that picks the row. */
  pick?: ReactNode;
  actions?: ReactNode;
}) {
  const { t, locale } = useT();
  const name = senderName(email.from);
  const mails = email.mailState?.mails ?? email.threadCount ?? 1;
  return (
    <div className="ms-row" data-testid="matter-row" data-selected={selected || undefined}>
      <Link
        href={href}
        aria-current={selected ? "true" : undefined}
        className="ms-row-link focus-ring"
      >
        <StateFace name={name} emailId={email.id} />
        <span className="ms-row-text">
          <span className="ms-row-top">
            <b>{name}</b>
            {mails > 1 && <small>{t("state.row.mails", { count: String(mails) })}</small>}
            <time dateTime={email.date}>{cameWords(email.date, locale, clock)}</time>
          </span>
          {!email.isRead && <span className="sr-only">{t("mailRow.unread")}</span>}
          <span className="ms-row-subject" data-unread={!email.isRead || undefined}>
            {email.subject || t("mailV2.noSubject")}
          </span>
          <StateLine email={email} clock={clock} named={named} />
        </span>
      </Link>
      {pick}
      {actions && <div className="ms-row-actions">{actions}</div>}
    </div>
  );
}

/** A mail the user wrote first and nobody has answered; it opens with "ask again" ready. */
export function SentRow({
  mail,
  clock,
  onMove,
}: {
  mail: SentMatter;
  clock: Clock;
  onMove: (state: MailState) => void;
}) {
  const { t, locale } = useT();
  const stateItems = useStateItems();
  const { name } = mailbox(recipients(mail.to)[0] ?? mail.to);
  const { state } = mail.mailState;
  const row = (
    <>
      <span aria-hidden="true" className="ms-face" style={{ background: faceColour(name) }}>
        {faceLetters(name, true)}
      </span>
      <span className="ms-row-text">
        <span className="ms-row-top">
          <b>{name}</b>
          <time dateTime={mail.sentAt}>{cameWords(mail.sentAt, locale, clock)}</time>
        </span>
        <span className="ms-row-subject">{mail.subject || t("mailV2.noSubject")}</span>
        <StateLine email={mail} clock={clock} />
      </span>
    </>
  );
  return (
    <div className="ms-row ms-row-sent" data-testid="sent-row">
      {state === "mine" || state === "waiting" ? (
        <Link
          href={`/today?waiting=${encodeURIComponent(mail.gmailId)}`}
          className="ms-row-link focus-ring"
        >
          {row}
        </Link>
      ) : (
        <div className="ms-row-link">{row}</div>
      )}
      <Menu
        label={`${mail.subject || t("mailV2.noSubject")}: ${t("state.move")}`}
        variant="icon"
        align="end"
        sections={[stateItems(state, onMove)]}
      >
        <Icon icon={Icons.more} size={20} />
      </Menu>
    </div>
  );
}

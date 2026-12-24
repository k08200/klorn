"use client";

import { useState } from "react";
import { useT } from "../../lib/i18n";
import { type PersonAwaited, replySubject } from "../../lib/people-home";
import { AskBar } from "./ask-bar";
import { LetterBody, LetterHead, LetterRows } from "./letter";
import { usePeopleHome } from "./people-context";
import { SendCard } from "./send-card";
import { useSentMail, useThread } from "./use-mail";

/** Someone who has not answered: what the user sent, and a gentle second mail. */
export function WaitingSheet({ person }: { person: PersonAwaited }) {
  const { t, locale } = useT();
  const people = usePeopleHome();
  const [openId, setOpenId] = useState<string | null>(null);
  const sent = person.sent.find((item) => item.gmailId === openId) ?? person.sent[0];
  const original = useSentMail(sent.gmailId, sent.inbox);
  // Their last mail in the thread, when there is one: the reminder then joins it.
  const thread = useThread(sent.threadId);
  const last = thread.data?.at(-1);
  const timeZone = people?.clock.timeZone;
  const day = (value: string) => {
    const at = new Date(value);
    return Number.isNaN(at.getTime())
      ? ""
      : new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone }).format(at);
  };
  const others = person.sent.filter((item) => item.gmailId !== sent.gmailId);

  return (
    <div className="ph-two">
      <article aria-label={t("peopleHome.sentTo", { name: person.name })} className="ph-letter">
        <LetterHead
          name={person.name}
          note={t("peopleHome.sentTo", { name: person.address })}
          time={day(sent.sentAt)}
        />
        <h2 className="ph-letter-subject">{sent.subject}</h2>
        {original.isLoading && (
          <div role="status" className="ph-wait ph-wait-text">
            <span className="sr-only">{t("peopleHome.letter.loading")}</span>
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </div>
        )}
        {original.isError && <p className="ph-why">{t("peopleHome.letter.failed")}</p>}
        {original.data && <LetterBody body={original.data.body ?? original.data.snippet ?? ""} />}
        <LetterRows
          title={t("peopleHome.waiting.others")}
          rows={others.map((item) => ({
            key: item.gmailId,
            who: day(item.sentAt),
            text: item.subject,
            time: t("peopleHome.when.waitingDays", { days: String(item.daysWaiting) }),
            onOpen: () => setOpenId(item.gmailId),
          }))}
        />
      </article>
      <section aria-labelledby="people-question" className="ph-answer">
        <div className="ph-answer-main">
          <h1 id="people-question" className="ph-question">
            {t("peopleHome.waiting.title")}
          </h1>
          <p className="ph-why">
            {t("peopleHome.waiting.body", {
              date: day(sent.sentAt),
              days: String(sent.daysWaiting),
            })}
          </p>
          {people?.answered.has(sent.gmailId) ? (
            <p role="status" className="ph-hint">
              {t("peopleHome.waiting.sent")}
            </p>
          ) : (
            !thread.isLoading && (
              <SendCard
                key={sent.gmailId}
                mail={{
                  to: person.address,
                  toName: person.name,
                  subject: replySubject(sent.subject),
                  accountId: sent.inbox === "primary" ? null : sent.inbox,
                  ...(last ? { inReplyToEmailId: last.id } : {}),
                }}
                text={
                  people?.drafts.get(sent.gmailId) ??
                  t("peopleHome.waiting.draft", { subject: sent.subject })
                }
                onDraft={(text) => people?.drafts.set(sent.gmailId, text)}
                sendLabel={t("peopleHome.sendMail")}
                onSent={() => people?.markReminded(sent.gmailId)}
                onRestored={() => people?.restoreAnswered(sent.gmailId, person.key)}
              />
            )
          )}
        </div>
        <AskBar
          label={t("peopleHome.ask.waiting")}
          chips={[t("peopleHome.ask.waitingHistory", { name: person.name })]}
        />
      </section>
    </div>
  );
}

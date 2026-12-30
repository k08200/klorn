"use client";

import { useEffect, useRef, useState } from "react";
import { postSentReminderAt } from "../../app/email/_v2/post-reminder";
import { weekEndReminder } from "../../app/email/_v2/reminders";
import { translateIn, useT } from "../../lib/i18n";
import { mailLanguage, type PersonAwaited, recipients, replySubject } from "../../lib/people-home";
import { captureClientError } from "../../lib/sentry";
import { writeFailure } from "../../lib/write-failure";
import { useToast } from "../toast";
import { AskSide } from "./ask-side";
import { LetterBody, LetterHead, LetterRows } from "./letter";
import { useOpenedFocus, usePeopleHome } from "./people-context";
import { SendCard } from "./send-card";
import { useSentMail } from "./use-mail";

/** Someone who has not answered: what the user sent, and a gentle second mail. */
export function WaitingSheet({ person }: { person: PersonAwaited }) {
  const { t, locale } = useT();
  const people = usePeopleHome();
  const { toast } = useToast();
  const [reminding, setReminding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const sent = person.sent.find((item) => item.gmailId === openId) ?? person.sent[0];
  const original = useSentMail(sent.gmailId, sent.inbox);
  const hold = people?.hold;
  useEffect(() => () => hold?.(null), [hold]);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useOpenedFocus(headingRef);
  const to = recipients(sent.to).length;
  // The reminder is in the language of the mail it follows.
  const language = mailLanguage(
    `${sent.subject}\n${original.data?.body ?? original.data?.snippet ?? ""}`,
  );
  const timeZone = people?.clock.timeZone;
  const day = (value: string) => {
    const at = new Date(value);
    return Number.isNaN(at.getTime())
      ? ""
      : new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone }).format(at);
  };
  // As beside an answer about a received mail (mail-sheet.tsx); the person stays here.
  const weekEnd = weekEndReminder(people?.clock.now ?? new Date());
  const weekEndDay = new Intl.DateTimeFormat(locale, { weekday: "long" }).format(weekEnd);
  const remind = async () => {
    setReminding(true);
    try {
      await postSentReminderAt(sent.gmailId, weekEnd);
      toast(t("peopleHome.later.done", { when: weekEndDay }), "success");
    } catch (err) {
      captureClientError(err, { scope: "peopleHome.later.sent" });
      toast(writeFailure(err, t("peopleHome.later.failed")), "error");
    } finally {
      setReminding(false);
    }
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
        <AskSide
          key={sent.gmailId}
          context={{ kind: "thread", threadId: sent.threadId, label: sent.subject }}
          openMail={{ kind: "sent", inbox: sent.inbox }}
          onAsking={(asking) => {
            // A reminder being written keeps its own hold.
            if (asking) hold?.({ person, id: sent.gmailId });
            else if (!people?.drafts.has(sent.gmailId)) hold?.(null);
          }}
          after={
            sent.canRemind && {
              label: t("peopleHome.ask.remind", { day: weekEndDay }),
              busy: reminding,
              onClick: () => void remind(),
            }
          }
          label={t("peopleHome.ask.waiting")}
          chips={[t("peopleHome.ask.waitingHistory", { name: person.name })]}
        >
          <h1 id="people-question" ref={headingRef} tabIndex={-1} className="ph-question">
            {t("peopleHome.waiting.title")}
          </h1>
          <p className="ph-why">
            {t("peopleHome.waiting.body", {
              date: day(sent.sentAt),
              days: String(sent.daysWaiting),
            })}
          </p>
          {to > 1 && (
            <p className="ph-hint">
              {t("peopleHome.waiting.group", { count: String(to), name: person.name })}
            </p>
          )}
          {people?.hidden.has(sent.gmailId) ? (
            <p role="status" className="ph-hint">
              {t("peopleHome.waiting.sent")}
            </p>
          ) : (
            !original.isLoading && (
              <SendCard
                key={sent.gmailId}
                sendId={sent.gmailId}
                mail={{
                  to: person.address,
                  toName: person.name,
                  subject: replySubject(sent.subject),
                  accountId: sent.inbox === "primary" ? null : sent.inbox,
                  followUpGmailId: sent.gmailId,
                }}
                text={
                  people?.drafts.get(sent.gmailId) ??
                  translateIn(language, "peopleHome.waiting.draft", { subject: sent.subject })
                }
                onDraft={(text) => {
                  people?.drafts.set(sent.gmailId, text);
                  people?.hold({ person, id: sent.gmailId });
                }}
                sendLabel={t("peopleHome.sendMail")}
                onSent={() => people?.markReminded(sent.gmailId)}
                onGone={(text) => {
                  if (people?.drafts.get(sent.gmailId) === text) people.drafts.delete(sent.gmailId);
                }}
                onRestored={() => people?.restoreAnswered(sent.gmailId, person.key)}
              />
            )
          )}
        </AskSide>
      </section>
    </div>
  );
}

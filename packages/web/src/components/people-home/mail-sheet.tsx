"use client";

import type { ChangedClause, MailCaution } from "@klorn/contract";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { postReminderAt } from "../../app/email/_v2/post-reminder";
import {
  REMINDER_KEYS,
  REMINDER_LABEL_KEYS,
  type ReminderKey,
  reminderDate,
  weekEndReminder,
} from "../../app/email/_v2/reminders";
import type { EmailAttachment, EmailDetail } from "../../app/email/[id]/types";
import { useInvalidateNeedsYou } from "../../app/today/use-needs-you";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { downloadAttachmentFile } from "../../lib/download-attachment";
import { isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { fourStatesOn } from "../../lib/mail-state";
import {
  changeStep,
  clauseLead,
  fileKind,
  filePreview,
  mailbox,
  nextWaiting,
  type PersonWaiting,
  replySubject,
  type WaitingMail,
  type Writing,
  whenWords,
  writingKey,
} from "../../lib/people-home";
import { captureClientError } from "../../lib/sentry";
import { writeFailure } from "../../lib/write-failure";
import { useAddMailToChecklist } from "../checklist/use-add-mail";
import { Icon, Icons } from "../icons";
import { AddressChoice } from "../mail/address-choice";
import { MailNotes } from "../mail-notes";
import { ProFeatureNotice } from "../pro-feature-notice";
import { holdsAnswers, SecondLook, SecondLookPointer } from "../second-look";
import { useRightPanel } from "../shell-v3/right-panel";
import { draftTomorrowKey } from "../smart-actions/draft-failure";
import { SmartEventCard } from "../smart-actions/smart-event-card";
import { useCalendarOffered } from "../smart-actions/use-calendar-offered";
import { useToast } from "../toast";
import { LaneChip } from "../ui/lane-chip";
import { AskSide } from "./ask-side";
import { Face } from "./face";
import { LetterBody, LetterHead, LetterRows } from "./letter";
import { type PeopleState, useOpenedFocus, usePeopleHome } from "./people-context";
import type { ReportScam } from "./report-scam";
import { SendCard } from "./send-card";
import { answersFailureKey, useAnswerChoices, useCaution, useMail, useThread } from "./use-mail";

// Its own chunk, as in the reader: nobody loads it who opens no file.
const AttachmentViewer = dynamic(() => import("../../app/email/[id]/attachment-viewer"), {
  ssr: false,
});

const HISTORY_MAX = 3;
const readerHref = (id: string) => `/email/${encodeURIComponent(id)}?markRead=false&queue=all`;

function sizeOf(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)}MB`
    : `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

/** A mail's files. `plain` (a suspicious mail): their names only, read in Mail. */
function Attachments({
  attachments,
  emailId,
  change,
  clause,
  plain,
}: {
  attachments: readonly EmailAttachment[];
  emailId: string;
  change: { to: string } | null;
  /** The change's own line, when the server found it in one of the files. */
  clause: ChangedClause | null;
  plain: boolean;
}) {
  const { t } = useT();
  const { toast } = useToast();
  const [viewing, setViewing] = useState<string | null>(null);
  if (attachments.length === 0) return null;
  const download = async (file: EmailAttachment) => {
    try {
      await downloadAttachmentFile(emailId, file);
    } catch (err) {
      captureClientError(err, { scope: "peopleHome.attachment.download", attachmentId: file.id });
      toast(t("emailDetail.attachment.error.download"), "error");
    }
  };
  return (
    <>
      <ul className="ph-files">
        {attachments.map((file) => {
          const changed = !plain && clause?.attachmentId === file.id ? clause : null;
          const said = plain || changed ? null : filePreview(file.textPreview, change);
          const size = sizeOf(file.size);
          const row = (
            <>
              <span aria-hidden="true" className="ph-file-art">
                <Icon icon={Icons.attach} size={20} />
              </span>
              <span className="min-w-0 flex-1">
                <b className="block truncate">{file.filename}</b>
                <span className="ph-file-size">
                  {[fileKind(file.filename, file.mimeType), size].filter(Boolean).join(", ")}
                </span>
              </span>
              <span className="ph-file-open">{t("peopleHome.open")}</span>
            </>
          );
          return (
            <li key={file.id}>
              {changed && (
                <div className="ph-file-said" data-testid="people-file-changed">
                  {changed.heading && <span className="ph-file-size">{changed.heading}</span>}
                  <p>
                    {clauseLead(changed.before)}
                    {changed.from && (
                      <>
                        <s>{changed.from}</s>{" "}
                      </>
                    )}
                    <b>{changed.to}</b>
                    {changed.after}
                  </p>
                </div>
              )}
              {said && (
                <div className="ph-file-said" data-testid="people-file-said">
                  {said.heading && <span className="ph-file-size">{said.heading}</span>}
                  <p>
                    {said.runs.map((run) =>
                      run.marked ? <b key={run.at}>{run.text}</b> : run.text,
                    )}
                  </p>
                </div>
              )}
              {file.canView && !plain ? (
                <button
                  type="button"
                  onClick={() => setViewing(file.id)}
                  className="ph-file focus-ring"
                >
                  {row}
                </button>
              ) : (
                <Link href={readerHref(emailId)} className="ph-file focus-ring">
                  {row}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
      {viewing !== null && (
        <AttachmentViewer
          emailId={emailId}
          pictures={attachments.filter((file) => file.canView)}
          startId={viewing}
          onDownload={(file) => void download(file)}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}

/** "Remind me later": the times Mail offers, and the mail leaves the strip. */
function LaterChoices({ onPick, busy }: { onPick: (key: ReminderKey) => void; busy: boolean }) {
  const { t } = useT();
  return (
    <fieldset className="ph-later" disabled={busy}>
      <legend className="sr-only">{t("peopleHome.later")}</legend>
      {REMINDER_KEYS.map((key) => (
        <button key={key} type="button" onClick={() => onPick(key)} className="ph-pill focus-ring">
          {t(REMINDER_LABEL_KEYS[key])}
        </button>
      ))}
    </fieldset>
  );
}

function CautionNote({ caution }: { caution: MailCaution }) {
  const { t } = useT();
  return (
    <div className="ph-caution" data-testid="people-caution">
      <b>{t("peopleHome.caution.title")}</b>
      <ul>
        {caution.reasons.map((reason) => (
          <li key={reason.kind}>
            {t(
              `peopleHome.caution.${reason.kind}`,
              reason.kind === "lookalikeDomain" ? { domain: reason.knownDomain } : undefined,
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Change({ change }: { change: { label: string; from: string; to: string } }) {
  const { t } = useT();
  const step = changeStep(change.from, change.to);
  return (
    <p className="ph-change">
      <span className="ph-change-label">{change.label}</span>
      <s>{change.from}</s>
      <Icon icon={Icons.forwardNav} size={20} />
      <b>{change.to}</b>
      {step && (
        <span className="ph-change-step">
          {t(step.more ? "peopleHome.change.more" : "peopleHome.change.less", { by: step.by })}
        </span>
      )}
    </p>
  );
}

/** The right side: what the mail asks, the answers, then the reply that goes out. */
function AnswerSide({
  person,
  mail,
  detail,
  people,
  scam,
}: {
  scam: ReportScam;
  person: PersonWaiting;
  mail: WaitingMail;
  detail: EmailDetail;
  people: PeopleState;
}) {
  const { t, locale } = useT();
  const { toast } = useToast();
  const { user } = useAuth();
  const refresh = useInvalidateNeedsYou();
  const caution = useCaution(mail.emailId);
  // A system's notice has nobody to answer; a doubtful stranger is checked first.
  const held = mail.notice === true || holdsAnswers(detail.secondLook);
  const answers = useAnswerChoices(mail.emailId, people.wantsAnswers, held);
  // Unsent words from an earlier visit open where they were left.
  /** The address picked for a reply that has several. */
  const [picked, setPicked] = useState<{ emailId: string; address: string } | null>(null);
  const [writing, setWriting] = useState<Writing | null>(
    () => people.openDrafts.get(mail.emailId) ?? null,
  );
  const [fromList, setFromList] = useState(false);
  const sending = people.sending.has(mail.emailId);
  const [trusted, setTrusted] = useState(false);
  const [askLater, setAskLater] = useState(false);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useOpenedFocus(headingRef);

  // While an answer is open its mail stays open, whatever arrives.
  const { hold } = people;
  const [asking, setAsking] = useState(false);
  const isWriting = writing !== null || asking;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the person as they were when writing began
  useEffect(() => {
    if (!isWriting) return;
    hold({ person, id: mail.emailId });
    return () => hold(null);
  }, [isWriting, hold, mail.emailId]);

  const warning = trusted ? null : (caution.data?.caution ?? null);
  const choices = warning || held ? [] : (answers.data?.choices ?? []);
  const change = warning ? null : (answers.data?.change ?? null);
  const failure = answersFailureKey(answers.error);
  const needsPlan = isEntitlementRefusal(answers.error);
  const canDraft = !warning && !held;
  const calendar = useCalendarOffered(mail.emailId) && !warning;
  const following = nextWaiting(people.waiting, person.key);
  const checklist = useAddMailToChecklist();

  const remind = async (at: Date, when: string) => {
    setBusy(true);
    try {
      await postReminderAt(mail.emailId, at);
      toast(t("peopleHome.later.done", { when }), "success");
      people.markAnswered(mail.emailId, person.key, at);
      void refresh();
    } catch (err) {
      captureClientError(err, { scope: "peopleHome.later" });
      toast(writeFailure(err, t("peopleHome.later.failed")), "error");
      setBusy(false);
    }
  };

  const weekEnd = weekEndReminder(people.clock.now);
  // A QUEUE mail is on Home only for the user's own matter, which they may have
  // settled by phone or on the sender's site: Done takes it off, the mail stays.
  const settle = async () => {
    setBusy(true);
    try {
      await apiFetch(`/api/inbox/firewall/email/${encodeURIComponent(mail.emailId)}/dismiss`, {
        method: "POST",
      });
      toast(t("peopleHome.done.said"), "success");
      people.markAnswered(mail.emailId, person.key);
      void refresh();
    } catch (err) {
      captureClientError(err, { scope: "peopleHome.done" });
      toast(writeFailure(err, t("peopleHome.done.failed")), "error");
      setBusy(false);
    }
  };

  // The day the browser's own clock gives: the reminder is set by it too.
  const weekEndDay = new Intl.DateTimeFormat(locale, { weekday: "long" }).format(weekEnd);

  // A reply deadline's own reason is written by the server in English only.
  const when = mail.kind === "replyDeadline" ? whenWords(mail, locale, people.clock) : null;
  const due =
    mail.kind === "replyDeadline" ? t(when?.key ?? "peopleHome.when.noDeadline", when?.vars) : null;
  // With the states the reason comes in the user's language and stands beside the day.
  const states = fourStatesOn(user);
  const reason = states ? [due, mail.why].filter(Boolean).join(" · ") : (due ?? mail.why);
  const note = warning ? t("peopleHome.caution.body") : reason;

  const question = warning
    ? warning.knownContact
      ? t("peopleHome.caution.ask", {
          name: warning.knownContact.name ?? warning.knownContact.address,
        })
      : t("peopleHome.caution.check")
    : (answers.data?.question ?? mail.title);

  const contact = writing?.kind === "verify" ? warning?.knownContact : null;
  const form = detail.websiteForm;
  const formTo = form?.replyTo ?? (picked?.emailId === mail.emailId ? picked.address : null);
  const outgoing = contact
    ? {
        to: contact.address,
        toName: contact.name ?? contact.address,
        subject: t("peopleHome.caution.subject"),
        accountId: detail.linkedInboxAccountId ?? null,
      }
    : {
        to: form ? (formTo ?? "") : (answers.data?.to ?? detail.senderEmail ?? person.address),
        // Typed by a stranger: the whole address, not a name.
        toName: form
          ? (formTo ?? t(form.choices ? "peopleHome.form.choose" : "peopleHome.form.noAddress"))
          : person.name,
        wholeAddress: form !== undefined,
        subject: answers.data?.subject ?? replySubject(detail.subject),
        accountId: detail.linkedInboxAccountId ?? null,
        inReplyToEmailId: detail.id,
      };
  const openKey = writing ? writingKey(writing) : null;
  const slot = `${mail.emailId}:${openKey}`;
  const saved = people.drafts.get(slot);
  const keepDraft = (text: string) => {
    people.drafts.set(slot, text);
    if (writing && text.trim()) people.openDrafts.set(mail.emailId, writing);
    else people.openDrafts.delete(mail.emailId);
  };
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  /** No AI left for a draft: writing it oneself takes the main button's place. */
  const [draftsUsedUp, setDraftsUsedUp] = useState(false);
  const [event, setEvent] = useState({ open: false, opened: false });
  /** Klorn's draft opens in the card to read, change and send; one already there is kept. */
  const draftReply = async () => {
    const own: Writing = { kind: "draft" };
    const place = `${mail.emailId}:${writingKey(own)}`;
    setDraftError(null);
    setDraftsUsedUp(false);
    if (!people.drafts.get(place)?.trim()) {
      setDrafting(true);
      try {
        const { body } = await apiFetch<{ body: string }>(
          `/api/email/${encodeURIComponent(mail.emailId)}/reply-draft`,
          { method: "POST", body: "{}" },
        );
        people.drafts.set(place, body);
      } catch (err) {
        const tomorrow = draftTomorrowKey(err);
        setDraftsUsedUp(tomorrow !== null);
        if (!tomorrow && !isEntitlementRefusal(err)) {
          captureClientError(err, { scope: "peopleHome.draft" });
        }
        setDraftError(
          t(
            tomorrow ??
              (isEntitlementRefusal(err)
                ? "proOffer.replyDrafts"
                : "smartActions.reply.draftError"),
          ),
        );
        return;
      } finally {
        setDrafting(false);
      }
    }
    setFromList(true);
    setWriting(own);
  };
  const back = () => {
    people.openDrafts.delete(mail.emailId);
    setWriting(null);
    headingRef.current?.focus();
  };
  const doneButton = (look: "ph-primary" | "ph-ghost") => (
    <button
      type="button"
      disabled={busy}
      onClick={() => void settle()}
      className={`${look} focus-ring`}
    >
      {t(states ? "state.name.done" : "peopleHome.done")}
    </button>
  );
  const nextButton = following && (
    <button
      type="button"
      onClick={() => people.select(following.key, { focus: true })}
      className="ph-next focus-ring"
      aria-label={t("peopleHome.next.label", { name: following.name })}
    >
      <span>{t("peopleHome.next")}</span>
      <Face name={following.name} size="sm" emailId={following.mails[0]?.emailId} />
      <b className="truncate">{following.name}</b>
    </button>
  );

  return (
    <section aria-labelledby="people-question" className="ph-answer">
      <AskSide
        context={{ kind: "email", emailId: mail.emailId, label: mail.title }}
        openMail={{ kind: "mail", inbox: detail.linkedInboxAccountId ?? "primary" }}
        onAsking={setAsking}
        after={{
          label: t("peopleHome.ask.remind", { day: weekEndDay }),
          busy,
          onClick: () => void remind(weekEnd, weekEndDay),
        }}
        label={t("peopleHome.ask.mail")}
        chips={
          warning
            ? [t("peopleHome.ask.why")]
            : [t("peopleHome.ask.summary"), t("peopleHome.ask.history")]
        }
      >
        {warning && <CautionNote caution={warning} />}
        <h1 id="people-question" ref={headingRef} tabIndex={-1} className="ph-question">
          {question}
        </h1>
        {change ? <Change change={change} /> : <p className="ph-why">{note}</p>}
        {mail.quoteOwed && !warning && <p className="ph-why">{t("peopleHome.quoteOwed")}</p>}

        <SecondLookPointer notes={detail.secondLook} />

        {writing === null && !caution.isLoading && choices.length > 0 && (
          <>
            <p className="ph-hint">{t("peopleHome.choices.hint")}</p>
            <ul className="ph-choices">
              {choices.map((choice) => (
                <li key={choice.label}>
                  <button
                    type="button"
                    onClick={() => {
                      setFromList(true);
                      setWriting({ kind: "choice", choice });
                    }}
                    className="ph-choice focus-ring"
                  >
                    <span className="min-w-0 flex-1">
                      <b>{choice.label}</b>
                      <span className="ph-choice-text">{choice.reply}</span>
                    </span>
                    <Icon icon={Icons.disclosure} size={20} />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {writing === null && !warning && (answers.isFetching || caution.isLoading) && (
          <div role="status" className="ph-wait">
            <span className="sr-only">{t("peopleHome.choices.loading")}</span>
            <span aria-hidden="true" />
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </div>
        )}

        {writing !== null && (
          <>
            {choices.length > 0 && (
              <fieldset className="ph-pills" disabled={sending}>
                <legend className="sr-only">{t("peopleHome.choices")}</legend>
                {choices.map((choice) => {
                  const on = openKey === writingKey({ kind: "choice", choice });
                  return (
                    <button
                      key={choice.label}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        setFromList(false);
                        setWriting({ kind: "choice", choice });
                      }}
                      className="ph-pill focus-ring"
                    >
                      {on && <Icon icon={Icons.check} size={16} />}
                      {choice.label}
                    </button>
                  );
                })}
              </fieldset>
            )}
            {form?.choices && !contact && (
              <AddressChoice
                choices={form.choices}
                value={formTo ?? ""}
                onPick={(address) => setPicked({ emailId: mail.emailId, address })}
                disabled={sending}
              />
            )}
            <SendCard
              key={openKey}
              sendId={mail.emailId}
              mail={outgoing}
              text={saved ?? (writing.kind === "choice" ? writing.choice.reply : "")}
              onDraft={keepDraft}
              editing={
                writing.kind !== "choice" || (saved !== undefined && saved !== writing.choice.reply)
              }
              focusOnOpen={fromList}
              sendLabel={t(contact ? "peopleHome.sendMail" : "peopleHome.sendReply")}
              onSent={(leavesInMs) => {
                if (contact) {
                  back();
                  return;
                }
                people.markSent(mail.emailId, person.key, leavesInMs);
              }}
              onGone={(text) => {
                if (!contact) people.dropSentWords(mail.emailId, text);
                else if (people.drafts.get(slot) === text) people.drafts.delete(slot);
              }}
              onRestored={() => people.restoreAnswered(mail.emailId, person.key)}
            >
              <button
                type="button"
                onClick={back}
                disabled={sending}
                className="ph-ghost focus-ring"
              >
                {t("peopleHome.back")}
              </button>
              {nextButton}
            </SendCard>
          </>
        )}

        {writing === null && caution.isError && (
          <div role="alert" className="ph-failed">
            <p>{t("peopleHome.caution.failed")}</p>
            <button
              type="button"
              onClick={() => void caution.refetch()}
              className="ph-pill focus-ring"
            >
              {t("today.retry")}
            </button>
          </div>
        )}
        {writing === null && !warning && !answers.isFetching && failure && (
          <div role="alert" className="ph-failed">
            <p>{t(failure)}</p>
            <button
              type="button"
              onClick={() => void answers.refetch()}
              className="ph-pill focus-ring"
            >
              {t("today.retry")}
            </button>
          </div>
        )}
        {writing === null && !warning && !answers.isFetching && needsPlan && <ProFeatureNotice />}
        {/* Above the buttons: below them a phone's bottom bar hides it. */}
        {writing === null && draftError && (
          <p role="alert" className="ph-send-error">
            {draftError}
          </p>
        )}
        {/* Nothing to answer with until the sender has been checked. */}
        {writing === null && !caution.isLoading && (
          <div className="ph-actions ph-actions-quiet">
            {canDraft && (
              <button
                type="button"
                onClick={() => void draftReply()}
                disabled={drafting}
                aria-busy={drafting}
                className={`${choices.length > 0 || answers.isFetching || draftsUsedUp ? "ph-ghost" : "ph-primary"} focus-ring`}
              >
                {t(drafting ? "smartActions.reply.drafting" : "smartActions.draftReply")}
              </button>
            )}
            {calendar && (
              <button
                type="button"
                aria-expanded={event.open}
                onClick={() => setEvent(({ open }) => ({ open: !open, opened: true }))}
                className="ph-second focus-ring"
              >
                {t("smartActions.addToCalendar")}
              </button>
            )}
            {mail.notice && !warning && doneButton("ph-primary")}
            {warning?.knownContact && (
              <button
                type="button"
                onClick={() => setWriting({ kind: "verify" })}
                className="ph-primary focus-ring"
              >
                {t("peopleHome.caution.write", {
                  name: warning.knownContact.name ?? warning.knownContact.address,
                })}
              </button>
            )}
            {warning && scam.report && (
              <button
                type="button"
                disabled={scam.busy}
                onClick={() =>
                  void scam.report?.({
                    emailId: mail.emailId,
                    personKey: person.key,
                    subject: mail.title,
                  })
                }
                className="ph-ghost focus-ring"
              >
                {t("peopleHome.scam")}
              </button>
            )}
            {warning ? (
              <button
                type="button"
                onClick={() => setTrusted(true)}
                className="ph-ghost focus-ring"
              >
                {t("peopleHome.caution.trust")}
              </button>
            ) : (
              !mail.notice && (
                <button
                  type="button"
                  onClick={() => setWriting({ kind: "own" })}
                  className={`${canDraft && !draftsUsedUp ? "ph-ghost" : "ph-primary"} focus-ring`}
                >
                  {t("peopleHome.writeOwn")}
                </button>
              )
            )}
            <button
              type="button"
              aria-expanded={askLater}
              onClick={() => setAskLater((open) => !open)}
              className="ph-ghost focus-ring"
            >
              {t("peopleHome.later")}
            </button>
            {checklist && !warning && (
              <button
                type="button"
                disabled={checklist.busy}
                onClick={() => void checklist.add(mail.emailId)}
                className="ph-ghost focus-ring"
              >
                {t("checklist.mail.add")}
              </button>
            )}
            {(states || mail.kind === "queueMail") &&
              !mail.notice &&
              !warning &&
              doneButton("ph-ghost")}
            {nextButton}
          </div>
        )}
        {event.opened && calendar && (
          <div hidden={!event.open || writing !== null}>
            <SmartEventCard emailId={mail.emailId} />
          </div>
        )}
        {writing === null && askLater && (
          <LaterChoices
            onPick={(key) =>
              void remind(reminderDate(key, new Date()), t(REMINDER_LABEL_KEYS[key]))
            }
            busy={busy}
          />
        )}
      </AskSide>
    </section>
  );
}

/** One person who waits: their mail on the left, the answer on the right. */
export function MailSheet({ person, scam }: { person: PersonWaiting; scam: ReportScam }) {
  const { user } = useAuth();
  const { t, locale } = useT();
  const people = usePeopleHome();
  const panel = useRightPanel();
  const setContext = panel?.setContext;
  const mail = person.mails.find((m) => m.emailId === people?.openId) ?? person.mails[0];
  const query = useMail(mail.emailId);
  const detail = query.data;
  const thread = useThread(detail?.threadId);
  // The same cache entry the right side fills: only a mail without a caution is marked.
  const held = mail.notice === true || !detail || holdsAnswers(detail.secondLook);
  const answers = useAnswerChoices(mail.emailId, people?.wantsAnswers === true, held);
  // Until the sender has been checked, a file is its name only.
  const caution = useCaution(mail.emailId);
  const checked = caution.data !== undefined && caution.data.caution === null;

  useEffect(() => {
    if (!setContext) return;
    setContext({ kind: "email", emailId: mail.emailId, label: mail.title });
    return () => setContext(null);
  }, [setContext, mail.emailId, mail.title]);

  if (!people) return null;
  const { clock } = people;
  const words = (value: string) => {
    const when = whenWords({ dueAt: null, overdue: false, receivedAt: value }, locale, clock);
    return when ? t(when.key, when.vars) : "";
  };
  const others = person.mails.filter((m) => m.emailId !== mail.emailId);
  const earlier = (thread.data ?? [])
    .filter((message) => message.id !== mail.emailId)
    .slice(-HISTORY_MAX)
    .reverse();

  return (
    <div className="ph-two">
      <article aria-label={t("peopleHome.letter", { name: person.name })} className="ph-letter">
        <LetterHead
          name={person.name}
          emailId={mail.emailId}
          note={detail?.senderEmail ?? person.address}
          time={detail ? words(detail.date) : null}
          tag={!fourStatesOn(user) && mail.tier && <LaneChip tier={mail.tier} />}
        />
        <h2 className="ph-letter-subject">{mail.title}</h2>
        {query.isLoading && (
          <div role="status" className="ph-wait ph-wait-text">
            <span className="sr-only">{t("peopleHome.letter.loading")}</span>
            <span aria-hidden="true" />
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </div>
        )}
        {query.isError && !detail && (
          <div role="alert" className="ph-failed">
            <p>{t("peopleHome.letter.failed")}</p>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="ph-pill focus-ring"
            >
              {t("today.retry")}
            </button>
          </div>
        )}
        {detail && (
          <>
            <div className="mb-4 empty:hidden">
              <MailNotes emailId={mail.emailId} />
            </div>
            {detail.secondLook && (
              <div className="mb-4">
                <SecondLook
                  notes={detail.secondLook}
                  timeZone={clock.timeZone}
                  text={detail.body ?? detail.subject}
                />
              </div>
            )}
            <LetterBody
              body={detail.body ?? detail.snippet ?? ""}
              highlights={answers.data?.highlights}
              readHref={readerHref(mail.emailId)}
            />
            <Attachments
              attachments={detail.attachments ?? []}
              emailId={mail.emailId}
              change={answers.data?.change ?? null}
              clause={answers.data?.clause ?? null}
              plain={!checked}
            />
          </>
        )}
        <LetterRows
          title={t("peopleHome.letter.others", { name: person.name })}
          rows={others.map((other) => ({
            key: other.emailId,
            who: t(`peopleHome.kind.${other.kind}`),
            text: other.title,
            time: other.receivedAt ? words(other.receivedAt) : "",
            onOpen: () => people.openMail(person.key, other.emailId),
          }))}
        />
        <LetterRows
          title={t("peopleHome.letter.thread")}
          rows={earlier.map((message) => ({
            key: message.id,
            who: mailbox(message.from).name,
            text: message.snippet || message.subject,
            time: words(message.date),
            href: readerHref(message.id),
          }))}
        />
      </article>
      {detail ? (
        <AnswerSide
          key={mail.emailId}
          person={person}
          mail={mail}
          detail={detail}
          people={people}
          scam={scam}
        />
      ) : (
        <section aria-hidden="true" className="ph-answer" />
      )}
    </div>
  );
}

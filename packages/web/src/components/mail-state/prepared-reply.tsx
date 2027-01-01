"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { isEntitlementRefusal } from "../../lib/entitlement";
import { useT } from "../../lib/i18n";
import { filledReply, hasOpenField, replyParts } from "../../lib/open-fields";
import { answersFailureKey, useAnswerChoices } from "../people-home/use-mail";
import { ProFeatureNotice } from "../pro-feature-notice";
import Button from "../ui/button";
import { Skeleton, SkeletonGroup } from "../ui/skeleton";

/**
 * The reply Klorn has ready for a matter that is the owner's. It decides nothing: what only
 * they know is an open field. Nothing is sent from here; it goes into the reply box, where
 * the whole mail is read once more before Send.
 */
export function PreparedReply({
  emailId,
  onUse,
}: {
  emailId: string;
  onUse: (text: string) => void;
}) {
  const { t } = useT();
  const [asked, setAsked] = useState(false);
  const [picked, setPicked] = useState(0);
  const [values, setValues] = useState<string[]>([]);
  const [missing, setMissing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const answers = useAnswerChoices(emailId, asked);
  const choices = answers.data?.choices ?? [];
  const choice = choices[picked] ?? choices[0];
  const failure = answersFailureKey(answers.error);

  const pick = (index: number) => {
    setPicked(index);
    setValues([]);
    setMissing(false);
  };
  const review = () => {
    const text = filledReply(choice.reply, values);
    if (!hasOpenField(text)) return onUse(text);
    setMissing(true);
    const empty = [...(box.current?.querySelectorAll("input") ?? [])].find(
      (el) => !el.value.trim(),
    );
    empty?.focus();
  };

  /** Something only the owner can say is still empty. */
  const open = choice !== undefined && hasOpenField(filledReply(choice.reply, values));

  let body: ReactNode;
  if (choice) {
    body = (
      <>
        {choices.length > 1 && (
          <fieldset className="ms-answers">
            <legend className="sr-only">{t("state.reply.choose")}</legend>
            {choices.map((entry, index) => (
              <button
                key={entry.label}
                type="button"
                aria-pressed={entry === choice}
                onClick={() => pick(index)}
                className="focus-ring"
              >
                {entry.label}
              </button>
            ))}
          </fieldset>
        )}
        <div ref={box} className="ms-reply-text">
          {replyParts(choice.reply).map((part) =>
            part.kind === "text" ? (
              <span key={`text-${part.text}`}>{part.text}</span>
            ) : (
              <input
                key={`${choice.label}-${part.index}`}
                type="text"
                size={8}
                maxLength={80}
                autoComplete="off"
                aria-label={part.name || t("state.reply.field")}
                aria-invalid={missing && !values[part.index]?.trim() ? true : undefined}
                aria-describedby={`${id}-missing`}
                value={values[part.index] ?? ""}
                onChange={(event) => {
                  const next = [...values];
                  next[part.index] = event.target.value;
                  setValues(next);
                }}
              />
            ),
          )}
        </div>
        {open && (
          <p
            id={`${id}-missing`}
            role={missing ? "alert" : undefined}
            className={missing ? "ms-reply-missing" : "ms-reply-hint"}
          >
            {t("state.reply.missing")}
          </p>
        )}
        <div className="ms-reply-actions">
          <Button
            variant="primary"
            size="lg"
            // Not `disabled`: it can still be reached, and then leads to the empty field.
            aria-disabled={open || undefined}
            aria-describedby={open ? `${id}-missing` : undefined}
            onClick={review}
          >
            {t("state.reply.review")}
          </Button>
          <Button
            variant="ghost"
            size="lg"
            onClick={() => onUse(filledReply(choice.reply, values))}
          >
            {t("state.reply.edit")}
          </Button>
        </div>
      </>
    );
  } else if (answers.isFetching) {
    body = (
      <SkeletonGroup label={t("state.reply.loading")} className="flex flex-col gap-2">
        <Skeleton width="w-4/5" />
        <Skeleton width="w-3/5" />
      </SkeletonGroup>
    );
  } else if (answers.error) {
    body = isEntitlementRefusal(answers.error) ? (
      <ProFeatureNotice />
    ) : (
      <p role="status" className="ms-reply-missing">
        {failure && t(failure)}{" "}
        <button type="button" onClick={() => void answers.refetch()} className="focus-ring">
          {t("mailV2.retry")}
        </button>
      </p>
    );
  } else if (answers.wanted) {
    // Read, and there is nothing to answer.
    return null;
  } else {
    return (
      <div>
        <Button variant="secondary" size="lg" onClick={() => setAsked(true)}>
          {t("state.reply.ask")}
        </Button>
      </div>
    );
  }
  return (
    <section aria-labelledby={`${id}-title`} className="ms-reply" data-testid="prepared-reply">
      <h2 id={`${id}-title`}>{t("state.reply.title")}</h2>
      {body}
    </section>
  );
}

"use client";

import { useId } from "react";
import Button from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import type { SenderAnswer } from "./facts-result";

/**
 * One question under a result that depends on the sender. The answer stays on
 * this page: it swaps the result the server already sent.
 */
export function SenderQuestion({
  address,
  answer,
  onAnswer,
}: {
  address: string;
  answer: SenderAnswer;
  onAnswer: (answer: SenderAnswer) => void;
}) {
  const { t } = useT();
  const questionId = useId();
  const helpId = useId();
  return (
    <div className="flex flex-col gap-3 rounded-card border border-hairline-control px-4 py-3.5">
      {/* Always mounted: a status that arrives already filled may not be read out. */}
      <p role="status" className={answer ? "break-words text-role-body text-ink" : "sr-only"}>
        {answer && t(`playground.sender.after.${answer}`, { address })}
      </p>
      {answer === null ? (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot sit in this flex column
        <div
          role="group"
          aria-labelledby={questionId}
          aria-describedby={helpId}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-1">
            <p id={questionId} className="break-words text-role-body font-semibold text-ink">
              {t("playground.sender.question", { address })}
            </p>
            <p id={helpId} className="text-role-caption text-ink-3">
              {t("playground.sender.help")}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => onAnswer("yes")}>
              {t("playground.sender.yes")}
            </Button>
            <Button variant="secondary" onClick={() => onAnswer("unsure")}>
              {t("playground.sender.unsure")}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="link" className="-ml-1 self-start" onClick={() => onAnswer(null)}>
          {t("playground.sender.change")}
        </Button>
      )}
    </div>
  );
}

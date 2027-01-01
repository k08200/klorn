"use client";

/**
 * ApprovalCard (productization plan P7) — one proposed action, the same card
 * at every width. It answers, top to bottom: what Klorn wants to do (the
 * action's name), to what and to whom, why, and exactly what will go out. The
 * draft is on the card, not behind a click, because approving a send sends it.
 */

import { useId, useState } from "react";
import Button from "../../../components/ui/button";
import { useT } from "../../../lib/i18n";
import { formatRelativeIntl } from "../../../lib/text";
import type { ApprovalFact, ApprovalModel } from "./model";
import { SupportReplyEditor, SupportReplyNote } from "./support-reply";
import "./action-bar.css";

/** A draft longer than this is clamped until the reader opens it. */
const CLAMP_CHARS = 320;
const CLAMP_LINES = 6;

export function isLongPreview(preview: string | null): boolean {
  if (!preview) return false;
  return preview.length > CLAMP_CHARS || preview.split("\n").length > CLAMP_LINES;
}

interface ApprovalCardProps {
  model: ApprovalModel;
  /** Picked with j / k; approve and reject keys act on this card. */
  selected: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  /** This card's approval is on its way to the server. */
  approving: boolean;
  /** Another card is being approved; one action runs at a time. */
  disabled: boolean;
  onApprove: () => void;
  onReject: () => void;
  /** Save an edited support reply; false when it was not saved. Absent: no Edit here. */
  onSaveEdit?: (patch: { subject?: string; body?: string }) => Promise<boolean>;
  timeZone: string;
}

export function approvalDomId(id: string): string {
  return `approval-${id}`;
}

export function ApprovalCard(props: ApprovalCardProps) {
  const { model, selected, expanded, onToggleExpanded, approving, disabled, onSaveEdit } = props;
  const { t, locale } = useT();
  const headingId = useId();
  const previewId = useId();
  const action = t(model.titleKey);
  const title = model.undo ? t("assistantHub.approvals.undoOf", { action }) : action;
  const { support } = model;
  // Its points to look at are the same sentence, said louder.
  const why = support ? (support.points.length > 0 ? null : support.notice) : model.why;
  // Of a mail: to whom, then about what.
  const facts: ApprovalFact[] =
    model.sendsMail && model.subject
      ? [...model.facts, { labelKey: "chat.action.send.subject", text: model.subject }]
      : model.facts;
  // What the owner is asked to look at stands above a text they see whole.
  const long = !support && isLongPreview(model.preview);
  const [editing, setEditing] = useState(false);
  const editButtonId = useId();
  const closeEditor = () => {
    setEditing(false);
    // The editor held the focus and is gone: back to the button that opened it.
    requestAnimationFrame(() => document.getElementById(editButtonId)?.focus());
  };

  return (
    <article
      id={approvalDomId(model.id)}
      tabIndex={-1}
      aria-labelledby={headingId}
      data-selected={selected || undefined}
      className={`rounded-card border bg-surface-panel p-4 outline-none transition-colors duration-120 ease-fluid md:p-5 ${
        selected ? "border-accent-solid ring-1 ring-accent-solid" : "border-line"
      }`}
    >
      <div className="flex items-baseline gap-3">
        <h3 id={headingId} className="min-w-0 flex-1 text-role-head text-ink [word-break:keep-all]">
          {title}
        </h3>
        <time
          dateTime={model.createdAt}
          className="shrink-0 text-role-caption tabular-nums text-ink-muted"
        >
          {formatRelativeIntl(model.createdAt, locale, t("assistantHub.justNow"))}
        </time>
      </div>

      {model.subject && !model.sendsMail && (
        <p className="mt-2 break-words text-role-body font-medium text-ink-strong">
          {model.subject}
        </p>
      )}
      {facts.length > 0 && (
        <dl className={`${model.sendsMail ? "mt-2" : "mt-1"} flex flex-col gap-0.5`}>
          {facts.map((fact) => (
            <Fact key={fact.labelKey ?? fact.label} fact={fact} timeZone={props.timeZone} />
          ))}
        </dl>
      )}

      {why && !model.sendsMail && (
        <p className="mt-3 text-role-body text-ink-soft [word-break:keep-all]">
          <span className="text-ink-muted">{t("assistantHub.approvals.why")} </span>
          {why}
        </p>
      )}

      {support && <SupportReplyNote support={support} />}

      {support && editing && onSaveEdit && (
        <SupportReplyEditor support={support} onSave={onSaveEdit} onClose={closeEditor} />
      )}

      {model.preview && !editing && (
        <div
          className={
            model.sendsMail
              ? "mt-4"
              : "mt-3 rounded-control border border-line-soft bg-surface-raised px-3 py-2"
          }
        >
          {/* A mail's text stands plain on the paper; its name is for who cannot see that. */}
          <p
            className={model.sendsMail ? "sr-only" : "text-role-caption font-medium text-ink-muted"}
          >
            {t(
              model.sendsMail
                ? "assistantHub.approvals.preview.mail"
                : "assistantHub.approvals.preview.other",
            )}
          </p>
          <p
            id={previewId}
            className={`whitespace-pre-wrap break-words text-ink ${
              model.sendsMail ? "text-[15px]/6" : "mt-1 text-role-body"
            } ${long && !expanded ? "line-clamp-6" : ""}`}
          >
            {model.preview}
          </p>
          {long && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              aria-controls={previewId}
              onClick={onToggleExpanded}
              className="-ml-3"
            >
              {t(expanded ? "assistantHub.approvals.showLess" : "assistantHub.approvals.showAll")}
            </Button>
          )}
        </div>
      )}

      {why && model.sendsMail && !editing && (
        <details className="mt-2 text-role-body text-ink-soft [word-break:keep-all]">
          <summary className="focus-ring flex min-h-11 w-fit cursor-pointer items-center rounded-chip text-accent-deep">
            {t("assistantHub.approvals.whyThis")}
          </summary>
          <p>{why}</p>
        </details>
      )}

      {/* Never beside an open edit: what is sent is what was saved and is on the card. */}
      <div
        data-action-bar={model.sendsMail || undefined}
        className={`mt-4 gap-x-3 gap-y-2 ${editing ? "hidden" : "flex"} ${
          model.sendsMail ? "flex-col-reverse" : "flex-wrap items-center"
        }`}
      >
        <div className="flex gap-2 max-sm:w-full">
          <Button
            variant="primary"
            loading={approving}
            disabled={disabled}
            onClick={props.onApprove}
            className="max-sm:flex-1"
          >
            {t(
              model.sendsMail
                ? "assistantHub.approvals.approveSend"
                : "assistantHub.approvals.approve",
            )}
          </Button>
          {support && onSaveEdit && (
            <Button
              id={editButtonId}
              variant="secondary"
              disabled={disabled || approving}
              onClick={() => setEditing(true)}
              className="max-sm:flex-1"
            >
              {t("supportReply.edit")}
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={disabled || approving}
            onClick={props.onReject}
            className="max-sm:flex-1"
          >
            {t(model.sendsMail ? "supportReply.dismiss" : "assistantHub.approvals.reject")}
          </Button>
        </div>
        <p
          className={`min-w-0 [word-break:keep-all] ${
            model.sendsMail ? "text-sm/5 text-ink" : "text-role-caption text-ink-muted"
          }`}
        >
          {t(
            model.sendsMail ? "assistantHub.approvals.sendsNow" : "assistantHub.approvals.runsNow",
          )}
        </p>
      </div>
    </article>
  );
}

function Fact({ fact, timeZone }: { fact: ApprovalFact; timeZone: string }) {
  const { t, locale } = useT();
  return (
    <div className="flex gap-2 text-role-body">
      <dt className="shrink-0 text-ink-muted">{fact.labelKey ? t(fact.labelKey) : fact.label}</dt>
      <dd className="min-w-0 break-words text-ink-soft">
        {fact.iso ? formatWhen(fact.iso, locale, timeZone) : fact.text}
      </dd>
    </div>
  );
}

function formatWhen(iso: string, locale: string, timeZone: string): string {
  const options: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(new Date(iso));
  } catch {
    // An unknown zone name: the reader's own zone is the next best answer.
    return new Intl.DateTimeFormat(locale, options).format(new Date(iso));
  }
}

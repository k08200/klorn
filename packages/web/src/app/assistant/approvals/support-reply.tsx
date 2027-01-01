"use client";

/**
 * The parts of an approval card that only a support reply has (SUPPORT_REPLY): what the owner
 * should look at before sending, above the text, and the editor for that text. The address is
 * shown on the card and is not a field: the reply goes to the desk that wrote.
 */

import { useEffect, useId, useRef, useState } from "react";
import Button from "../../../components/ui/button";
import { useT } from "../../../lib/i18n";
import { type SupportReplyModel, supportReplyPatch } from "./model";

export function SupportReplyNote({ support }: { support: SupportReplyModel }) {
  const { t } = useT();
  const headingId = useId();
  if (support.points.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="mt-3 rounded-control border border-state-warn-line bg-state-warn-bg px-3 py-2 text-role-body text-state-warn-ink [word-break:keep-all]"
    >
      <h4 id={headingId} className="font-medium">
        {t("supportReply.lookFirst")}
      </h4>
      <ul className="mt-1 list-disc pl-5">
        {support.points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
    </section>
  );
}

const FIELD =
  "focus-ring w-full rounded-control border border-hairline-control bg-surface-panel px-3 py-2 text-role-body text-ink pointer-coarse:text-field";

interface SupportReplyEditorProps {
  support: SupportReplyModel;
  onSave: (patch: { subject?: string; body?: string }) => Promise<boolean>;
  onClose: () => void;
}

export function SupportReplyEditor({ support, onSave, onClose }: SupportReplyEditorProps) {
  const { t } = useT();
  const subjectId = useId();
  const bodyId = useId();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [subject, setSubject] = useState(support.subject);
  const [body, setBody] = useState(support.body);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const valid = subject.trim() !== "" && body.trim() !== "";

  useEffect(() => bodyRef.current?.focus(), []);

  const save = async () => {
    setSaving(true);
    setFailed(false);
    const saved = await onSave(supportReplyPatch(support, { subject, body }));
    setSaving(false);
    if (saved) onClose();
    else setFailed(true);
  };

  return (
    <form
      className="mt-3 space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !saving) void save();
      }}
    >
      <div className="space-y-1">
        <label htmlFor={subjectId} className="block text-role-label text-ink-2">
          {t("chat.action.send.subject")}
        </label>
        <input
          id={subjectId}
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          maxLength={300}
          className={`${FIELD} min-h-11`}
        />
      </div>
      <div className="space-y-1">
        <label htmlFor={bodyId} className="block text-role-label text-ink-2">
          {t("chat.action.send.body")}
        </label>
        <textarea
          ref={bodyRef}
          id={bodyId}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={12}
          maxLength={20_000}
          className={`${FIELD} resize-y`}
        />
      </div>
      {failed && (
        <p role="alert" className="text-role-label text-state-danger-ink">
          {t("supportReply.editFailed")}
        </p>
      )}
      <div data-action-bar="" className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          loading={saving}
          disabled={!valid}
          className="max-sm:flex-1"
        >
          {t("supportReply.save")}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={saving}
          onClick={onClose}
          className="max-sm:flex-1"
        >
          {t("chat.action.cancelEdit")}
        </Button>
      </div>
    </form>
  );
}

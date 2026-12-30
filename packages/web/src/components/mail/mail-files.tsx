"use client";

/** The files picked for one mail (compose, reply): the button, the list, what is wrong with it. */

import { type ChangeEvent, useRef } from "react";
import { useT } from "../../lib/i18n";
import Button from "../ui/button";
import {
  addMailFiles,
  MAX_MAIL_FILES,
  MAX_MAIL_FILES_BYTES,
  mailFilesProblem,
} from "./compose-limits";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface MailFilesProps {
  files: readonly File[];
  onChange: (files: File[]) => void;
  disabled: boolean;
}

export function AttachFilesButton({ files, onChange, disabled }: MailFilesProps) {
  const { t } = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const add = (event: ChangeEvent<HTMLInputElement>) => {
    // Copied first: clearing the input empties its live FileList.
    const incoming = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (incoming.length > 0) onChange(addMailFiles(files, incoming));
  };
  return (
    <>
      <input ref={inputRef} type="file" multiple hidden onChange={add} />
      <Button
        variant="secondary"
        size="sm"
        onClick={() => inputRef.current?.click()}
        disabled={disabled}
      >
        {t("compose.attach")}
      </Button>
    </>
  );
}

export function MailFileList({ files, onChange, disabled }: MailFilesProps) {
  const { t } = useT();
  const problem = mailFilesProblem(files);
  return (
    <>
      {/* Before the list: after eleven files it is off screen, and Send is just grey. */}
      {problem.tooMany && (
        <p role="alert" className="m-0 text-role-caption text-state-danger-ink">
          {t("compose.tooMany", { count: String(MAX_MAIL_FILES) })}
        </p>
      )}
      {problem.overSize && (
        <p role="alert" className="m-0 text-role-caption text-state-danger-ink">
          {t("compose.overSize", {
            size: formatBytes(problem.bytes),
            limit: formatBytes(MAX_MAIL_FILES_BYTES),
          })}
        </p>
      )}
      {files.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {files.map((file, index) => (
            <li
              key={`${file.name}-${file.size}`}
              className="flex items-center gap-2 rounded-control border border-hairline-control px-3 py-1 text-role-caption"
            >
              <span className="min-w-0 flex-1 truncate text-ink" title={file.name}>
                {file.name}
              </span>
              <span className="shrink-0 text-ink-3">{formatBytes(file.size)}</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                aria-label={t("compose.removeFile", { name: file.name })}
                onClick={() => onChange(files.filter((_, i) => i !== index))}
              >
                ✕
              </Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

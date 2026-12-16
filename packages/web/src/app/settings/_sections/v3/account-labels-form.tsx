"use client";

import type { InboxesResponse } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useMemo, useState } from "react";
import Button from "../../../../components/ui/button";
import { SourceBadge } from "../../../../components/ui/source-badge";
import { apiFetch } from "../../../../lib/api";
import { useT } from "../../../../lib/i18n";
import { queryKeys } from "../../../../lib/query-keys";
import { captureClientError } from "../../../../lib/sentry";
import {
  ACCOUNT_LABEL_MAX,
  type AccountLabelRow,
  accountLabelRows,
  checkAccountLabel,
  labelChanges,
  labelsUnavailable,
} from "./account-labels-model";

type SaveState = "idle" | "saving" | "saved" | "failed" | "unavailable";

interface AccountLabelsFormProps {
  /**
   * Called after a save that changed nothing, or saved every change. The
   * first-run step uses it to move on; Settings leaves it out.
   */
  onDone?: () => void;
  /** The submit button's text. */
  submitLabel: string;
  /** Extra action next to submit (first run: Skip). */
  secondary?: { label: string; onClick: () => void };
  /** Shown between the fields and the buttons (first run: the lanes note). */
  footer?: ReactNode;
}

/**
 * One text field per connected mailbox for the user's own name for it
 * ("Work", "Naver"). Shared by Settings → Accounts and the first run
 * (shell-ia.md §6.2, README §2.1). Saves only the fields that changed; an
 * empty field clears the label so the account goes by its default name, which
 * the placeholder shows.
 */
export function AccountLabelsForm({
  onDone,
  submitLabel,
  secondary,
  footer,
}: AccountLabelsFormProps) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.email.inboxes(),
    queryFn: () => apiFetch<InboxesResponse>("/api/email/inboxes"),
  });
  const rows = useMemo(() => accountLabelRows(query.data?.inboxes ?? []), [query.data]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [state, setState] = useState<SaveState>("idle");
  const statusId = useId();

  const invalid = rows.some((row) => {
    const draft = drafts[row.inbox];
    return draft !== undefined && !checkAccountLabel(draft).ok;
  });

  const save = async () => {
    const changes = labelChanges(rows, drafts);
    if (changes.length === 0) {
      onDone?.();
      return;
    }
    setState("saving");
    try {
      // One request per account, in order: the endpoint takes one label.
      for (const change of changes) {
        await apiFetch("/api/email/inboxes/label", {
          method: "PATCH",
          body: JSON.stringify(change),
        });
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.email.inboxes() });
      setDrafts({});
      setState("saved");
      onDone?.();
    } catch (err) {
      if (labelsUnavailable(err)) {
        setState("unavailable");
        return;
      }
      captureClientError(err, { scope: "settings.account-labels.save" });
      setState("failed");
    }
  };

  if (query.isLoading) {
    return <p className="text-role-body text-ink-2">{t("accountLabels.loading")}</p>;
  }
  if (query.isError && !query.data) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-role-body text-state-danger-ink">{t("accountLabels.loadFailed")}</p>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          {t("accountLabels.retry")}
        </Button>
        {secondary && (
          <Button variant="ghost" onClick={secondary.onClick}>
            {secondary.label}
          </Button>
        )}
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-role-body text-ink-2">{t("accountLabels.none")}</p>
        {secondary && (
          <Button variant="secondary" onClick={secondary.onClick}>
            {secondary.label}
          </Button>
        )}
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid && state !== "saving") void save();
      }}
      aria-describedby={statusId}
      className="space-y-4"
    >
      <ul className="space-y-3">
        {rows.map((row) => (
          <LabelField
            key={row.inbox}
            row={row}
            value={drafts[row.inbox] ?? row.label ?? ""}
            onChange={(value) => {
              setDrafts((current) => ({ ...current, [row.inbox]: value }));
              if (state !== "saving") setState("idle");
            }}
          />
        ))}
      </ul>
      {footer}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={invalid || state === "saving"}>
          {state === "saving" ? t("accountLabels.saving") : submitLabel}
        </Button>
        {secondary && (
          <Button variant="ghost" onClick={secondary.onClick}>
            {secondary.label}
          </Button>
        )}
        <p id={statusId} role="status" className="text-role-caption text-ink-2">
          {state === "saved"
            ? t("accountLabels.saved")
            : state === "failed"
              ? t("accountLabels.saveFailed")
              : state === "unavailable"
                ? t("accountLabels.unavailable")
                : ""}
        </p>
      </div>
    </form>
  );
}

function LabelField({
  row,
  value,
  onChange,
}: {
  row: AccountLabelRow;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useT();
  const id = useId();
  const check = checkAccountLabel(value);
  const errorId = `${id}-error`;
  const address = row.email ?? t("accountLabels.noAddress");
  return (
    <li className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-4">
      <label htmlFor={id} className="flex min-h-11 min-w-0 items-center gap-2 sm:w-64 sm:shrink-0">
        <SourceBadge provider={row.provider} />
        <span className="min-w-0 truncate text-role-body text-ink">{address}</span>
      </label>
      <div className="min-w-0 flex-1">
        <input
          id={id}
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={row.fallback}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={check.ok ? undefined : "true"}
          aria-describedby={check.ok ? undefined : errorId}
          className="focus-ring min-h-11 w-full rounded-control border border-hairline-control bg-surface-panel px-3 text-role-body text-ink placeholder-ink-3"
        />
        {!check.ok && (
          <p id={errorId} className="mt-1 text-role-caption text-state-danger-ink">
            {t("accountLabels.tooLong", { max: String(ACCOUNT_LABEL_MAX) })}
          </p>
        )}
      </div>
    </li>
  );
}

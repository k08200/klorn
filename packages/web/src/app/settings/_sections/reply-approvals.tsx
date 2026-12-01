"use client";

/**
 * Settings → Assistant → Replies, "Who Klorn may answer for you" (epic #1844,
 * per-contact consent). One person per click: there is no approve-all (founder
 * decision 4). An approval shows only after the server saved it; this screen
 * never says someone is allowed on a guess.
 */

import Link from "next/link";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "../../../components/toast";
import Button from "../../../components/ui/button";
import ErrorAlert from "../../../components/ui/error-alert";
import { Input } from "../../../components/ui/input";
import { Skeleton, SkeletonGroup } from "../../../components/ui/skeleton";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { captureClientError } from "../../../lib/sentry";
import { useDisplayTimeZone } from "../../../lib/use-time-zone";
import {
  type ApprovalsView,
  approvalFailureKey,
  inactiveReason,
  isMissingApproval,
  parseApprovals,
  type ReplyGrant,
  type ReplyInbox,
  type ReplySuggestion,
  readyInboxes,
  sendNotice,
  withoutGrant,
} from "./reply-approvals-model";

const ACCOUNTS_HREF = "/settings/accounts";
const TITLE_ID = "reply-approvals-title";

interface AllowInput {
  inbox: string;
  address: string;
  via: "SETTINGS" | "SUGGESTION";
}

/** The approvals, and the two writes. Every write re-reads the server's view. */
function useReplyApprovals() {
  const { t } = useT();
  const { toast } = useToast();
  const [view, setView] = useState<ApprovalsView | null>(null);
  const [failed, setFailed] = useState(false);
  /** One write at a time: which row (or the form) it is for. */
  const [busy, setBusy] = useState<string | null>(null);
  /** The same lock, closed at once: a second click can come before the render. */
  const writing = useRef(false);
  /** Only the newest read may land, so a slow old one cannot undo a write. */
  const latestRead = useRef(0);

  const load = useCallback(async () => {
    latestRead.current += 1;
    const read = latestRead.current;
    try {
      const parsed = parseApprovals(await apiFetch<unknown>("/api/autonomy/contacts"));
      if (!parsed) throw new Error("unreadable approvals answer");
      if (read !== latestRead.current) return;
      setView(parsed);
      setFailed(false);
    } catch (err) {
      captureClientError(err, { scope: "settings.reply-approvals.load" });
      if (read === latestRead.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      latestRead.current += 1;
    };
  }, [load]);

  const exclusively = async (key: string, write: () => Promise<boolean>): Promise<boolean> => {
    if (writing.current) return false;
    writing.current = true;
    setBusy(key);
    try {
      return await write();
    } finally {
      writing.current = false;
      setBusy(null);
    }
  };

  const saveApproval = async (input: AllowInput): Promise<boolean> => {
    try {
      await apiFetch("/api/autonomy/contacts", { method: "POST", body: JSON.stringify(input) });
      toast(t("settings.approvals.toast.allowed"), "success");
      await load();
      return true;
    } catch (err) {
      captureClientError(err, { scope: "settings.reply-approvals.allow" });
      toast(t(approvalFailureKey(err)), "error");
      return false;
    }
  };

  const removeApproval = async (grant: ReplyGrant): Promise<boolean> => {
    try {
      await apiFetch(`/api/autonomy/contacts/${encodeURIComponent(grant.id)}`, {
        method: "DELETE",
      });
    } catch (err) {
      if (!isMissingApproval(err)) {
        captureClientError(err, { scope: "settings.reply-approvals.remove" });
        toast(t("settings.approvals.error.remove"), "error");
        return false;
      }
    }
    // Gone on the server: never keep showing it, even if the re-read fails.
    setView((current) => (current ? withoutGrant(current, grant.id) : current));
    toast(t("settings.approvals.toast.removed"), "success");
    await load();
    return true;
  };

  return {
    view,
    failed,
    busy,
    load,
    allow: (input: AllowInput, key: string) => exclusively(key, () => saveApproval(input)),
    remove: (grant: ReplyGrant) => exclusively(grant.id, () => removeApproval(grant)),
  };
}

function ApprovalRow({
  address,
  children,
  action,
}: {
  address: string;
  children: ReactNode;
  action: ReactNode;
}) {
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2.5 text-role-body">
      <div className="min-w-0">
        <span className="block break-all text-ink">{address}</span>
        {children}
      </div>
      <div className="shrink-0">{action}</div>
    </li>
  );
}

function ApprovalList({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h4 className="text-role-label text-ink">{title}</h4>
      <ul className="divide-y divide-line-soft rounded-control border border-line-soft bg-surface-raised/70">
        {children}
      </ul>
    </div>
  );
}

/** Why an inbox cannot be used, with the one place that fixes it. */
function InboxNotices({ inboxes }: { inboxes: readonly ReplyInbox[] }) {
  const { t } = useT();
  const name = (inbox: ReplyInbox) => inbox.address ?? t("settings.approvals.inbox.primary");
  return (
    <>
      {inboxes.length === 0 && (
        <p className="text-role-body text-ink-mid">{t("settings.approvals.inbox.none")}</p>
      )}
      {inboxes
        .filter((inbox) => inbox.status !== "ready")
        .map((inbox) => (
          <p key={inbox.inbox} className="break-words text-role-body text-state-warn-ink">
            {inbox.status === "reconnect"
              ? t("settings.approvals.inbox.reconnect", { inbox: name(inbox) })
              : t("settings.approvals.inbox.pending", { inbox: name(inbox) })}
          </p>
        ))}
      {(inboxes.length === 0 || inboxes.some((inbox) => inbox.status === "reconnect")) && (
        <Link
          href={ACCOUNTS_HREF}
          className="inline-flex min-h-11 items-center rounded-control text-role-body text-accent-deep underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
        >
          {t("settings.approvals.inbox.accounts")}
        </Link>
      )}
    </>
  );
}

function AddApprovalForm({
  inboxes,
  disabled,
  loading,
  onAllow,
}: {
  inboxes: readonly ReplyInbox[];
  disabled: boolean;
  loading: boolean;
  onAllow: (input: AllowInput) => Promise<boolean>;
}) {
  const { t } = useT();
  const [address, setAddress] = useState("");
  const [chosen, setChosen] = useState("");
  // The chosen inbox can stop being ready between reads: fall back to the first.
  const inbox = inboxes.find((option) => option.inbox === chosen) ?? inboxes[0];
  if (!inbox) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await onAllow({
      inbox: inbox.inbox,
      address: address.trim(),
      via: "SETTINGS",
    });
    // A failed save keeps the text, so it can be corrected.
    if (saved) setAddress("");
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <Input
        id="reply-approval-address"
        type="email"
        required
        maxLength={320}
        autoComplete="off"
        label={t("settings.approvals.add.label")}
        placeholder="name@example.com"
        value={address}
        onChange={(event) => setAddress(event.target.value)}
      />
      {inboxes.length > 1 && (
        <div>
          <label
            htmlFor="reply-approval-inbox"
            className="mb-1.5 block text-role-caption font-medium text-ink-mid"
          >
            {t("settings.approvals.add.inbox")}
          </label>
          <select
            id="reply-approval-inbox"
            value={inbox.inbox}
            onChange={(event) => setChosen(event.target.value)}
            className="min-h-11 w-full rounded-control border border-line-strong bg-surface-panel px-3 py-2 text-role-body text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
          >
            {inboxes.map((option) => (
              <option key={option.inbox} value={option.inbox}>
                {option.address}
              </option>
            ))}
          </select>
        </div>
      )}
      <Button
        type="submit"
        variant="secondary"
        loading={loading}
        disabled={disabled || address.trim() === ""}
      >
        {t("settings.approvals.action.allow")}
      </Button>
    </form>
  );
}

function suggestionKey(suggestion: ReplySuggestion): string {
  return `suggestion:${suggestion.inbox}:${suggestion.address}`;
}

function GrantDetails({ grant, inboxes }: { grant: ReplyGrant; inboxes: readonly ReplyInbox[] }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(new Date(iso));
  const reason = inactiveReason(grant, inboxes);
  return (
    <>
      <span className="block break-words text-role-caption text-ink-dim">
        {t("settings.approvals.grant.detail", {
          inbox: grant.inboxAddress,
          date: day(grant.grantedAt),
        })}
      </span>
      {grant.expiresAt && (
        <span className="block text-role-caption text-ink-dim">
          {t("settings.approvals.grant.until", { date: day(grant.expiresAt) })}
        </span>
      )}
      {reason && (
        <span className="block break-words text-role-caption text-state-warn-ink">
          {reason === "unavailable"
            ? t("settings.approvals.grant.unavailable", { inbox: grant.inboxAddress })
            : t("settings.approvals.grant.changed", { inbox: grant.inboxAddress })}
        </span>
      )}
    </>
  );
}

/** `mode` is null while the saved mode is not known (loading, or it failed). */
export function ReplyApprovals({ mode }: { mode: "BASIC" | "AUTO" | null }) {
  const { t } = useT();
  const { view, failed, busy, load, allow, remove } = useReplyApprovals();
  const title = useRef<HTMLHeadingElement>(null);

  // The pressed row is gone after a write: keep keyboard focus in the section.
  const thenFocusTitle = async (write: Promise<boolean>) => {
    if (await write) title.current?.focus();
  };

  const ready = view ? readyInboxes(view) : [];
  const notice = view ? sendNotice(view, mode) : null;
  const inboxAddress = (inbox: string) =>
    ready.find((candidate) => candidate.inbox === inbox)?.address ?? "";

  return (
    <section aria-labelledby={TITLE_ID} className="space-y-4 p-5">
      <div>
        <h3
          id={TITLE_ID}
          ref={title}
          tabIndex={-1}
          className="rounded-control font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35"
        >
          {t("settings.approvals.title")}
        </h3>
        <p className="text-role-body text-ink-mid">{t("settings.approvals.desc")}</p>
        <p className="mt-1 text-role-caption text-ink-dim">{t("settings.approvals.rules")}</p>
      </div>

      {failed && (
        <ErrorAlert title={t("settings.approvals.error.loadTitle")} onRetry={() => void load()}>
          {t("settings.approvals.error.load")}
        </ErrorAlert>
      )}
      {!view && !failed && (
        <SkeletonGroup label={t("common.loading")}>
          <Skeleton />
          <Skeleton />
        </SkeletonGroup>
      )}

      {view && (
        <>
          {notice && (
            <p
              role="status"
              className="rounded-control border border-state-warn-line bg-state-warn-bg px-3 py-2 text-role-body text-state-warn-ink"
            >
              {t(`settings.approvals.notice.${notice}`)}
            </p>
          )}

          {view.grants.length > 0 ? (
            <ApprovalList title={t("settings.approvals.allowed")}>
              {view.grants.map((grant) => (
                <ApprovalRow
                  key={grant.id}
                  address={grant.address}
                  action={
                    <Button
                      variant="secondary"
                      loading={busy === grant.id}
                      disabled={busy !== null}
                      aria-label={t("settings.approvals.action.removeFor", {
                        address: grant.address,
                        inbox: grant.inboxAddress,
                      })}
                      onClick={() => void thenFocusTitle(remove(grant))}
                    >
                      {t("settings.approvals.action.remove")}
                    </Button>
                  }
                >
                  <GrantDetails grant={grant} inboxes={view.inboxes} />
                </ApprovalRow>
              ))}
            </ApprovalList>
          ) : (
            <p className="text-role-body text-ink-mid">{t("settings.approvals.empty")}</p>
          )}

          {view.suggestions.length > 0 && (
            <ApprovalList title={t("settings.approvals.suggested")}>
              {view.suggestions.map((suggestion) => {
                const key = suggestionKey(suggestion);
                return (
                  <ApprovalRow
                    key={key}
                    address={suggestion.address}
                    action={
                      <Button
                        variant="secondary"
                        loading={busy === key}
                        disabled={busy !== null}
                        aria-label={t("settings.approvals.action.allowFor", {
                          address: suggestion.address,
                          inbox: inboxAddress(suggestion.inbox),
                        })}
                        onClick={() =>
                          void thenFocusTitle(
                            allow(
                              {
                                inbox: suggestion.inbox,
                                address: suggestion.address,
                                via: "SUGGESTION",
                              },
                              key,
                            ),
                          )
                        }
                      >
                        {t("settings.approvals.action.allow")}
                      </Button>
                    }
                  >
                    <span className="block break-words text-role-caption text-ink-dim">
                      {t("settings.approvals.suggestion.detail", {
                        count: String(suggestion.sends),
                        inbox: inboxAddress(suggestion.inbox),
                      })}
                    </span>
                  </ApprovalRow>
                );
              })}
            </ApprovalList>
          )}

          <InboxNotices inboxes={view.inboxes} />
          <AddApprovalForm
            inboxes={ready}
            disabled={busy !== null}
            loading={busy === "form"}
            onAllow={(input) => allow(input, "form")}
          />
        </>
      )}
    </section>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MailNotes } from "../../components/mail-notes";
import Button from "../../components/ui/button";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { captureClientError } from "../../lib/sentry";
import { useDisplayTimeZone } from "../../lib/use-time-zone";

interface CodeReply {
  code: string;
  expiresAt: string;
}

type State =
  | { kind: "loading" }
  | { kind: "gone" }
  | { kind: "failed" }
  | ({ kind: "ready" } & CodeReply);

/** apiFetch names the status in its message. */
function isMissing(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("API 404");
}

export function CodeCopy({ mailId }: { mailId: string }) {
  const { t, locale } = useT();
  const timeZone = useDisplayTimeZone();
  const [state, setState] = useState<State>({ kind: mailId ? "loading" : "gone" });
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs it on "Try again"
  useEffect(() => {
    if (!mailId) return;
    let current = true;
    apiFetch<CodeReply>(
      `/api/notifications/desktop-verification-codes/${encodeURIComponent(mailId)}`,
      { method: "POST" },
    )
      .then((reply) => {
        if (current) setState({ kind: "ready", code: reply.code, expiresAt: reply.expiresAt });
      })
      .catch((err) => {
        if (!isMissing(err)) captureClientError(err, { scope: "code.read" });
        if (current) setState({ kind: isMissing(err) ? "gone" : "failed" });
      });
    return () => {
      current = false;
    };
  }, [mailId, attempt]);

  // The code leaves the screen when it can no longer be asked for.
  const expiresAt = state.kind === "ready" ? state.expiresAt : null;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(
      () => setState({ kind: "gone" }),
      Math.max(0, Date.parse(expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  const openMail = mailId && (
    <Link
      href={`/email/${encodeURIComponent(mailId)}`}
      className="focus-ring inline-flex min-h-11 items-center rounded-chip text-role-label text-accent-deep underline"
    >
      {t("codeCopy.openMail")}
    </Link>
  );

  if (state.kind === "loading") {
    return (
      <p role="status" className="mt-6 text-role-body text-ink-2">
        {t("codeCopy.loading")}
      </p>
    );
  }
  if (state.kind !== "ready") {
    return (
      <div role="status" className="mt-6 flex flex-col items-start gap-2">
        <p className="text-role-head text-ink">{t(`codeCopy.${state.kind}`)}</p>
        <p className="text-role-body text-ink-2">{t(`codeCopy.${state.kind}.body`)}</p>
        {state.kind === "failed" && (
          <Button
            className="min-h-11"
            onClick={() => {
              setState({ kind: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            {t("codeCopy.retry")}
          </Button>
        )}
        {openMail}
      </div>
    );
  }

  const { code } = state;
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };
  const until = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(state.expiresAt));
  return (
    <div className="mt-6 flex max-w-md flex-col gap-4">
      <section
        aria-label={t("codeCopy.title")}
        className="flex flex-col items-start gap-4 rounded-card border border-hairline bg-surface-panel p-6"
      >
        <p
          data-testid="code"
          className="select-all text-role-page tabular-nums tracking-widest text-ink"
        >
          {code}
        </p>
        <Button className="min-h-11 w-full" onClick={() => void copyCode()}>
          {t(copy === "copied" ? "codeCopy.copied" : "codeCopy.copy")}
        </Button>
        <p role="status" className={copy === "failed" ? "text-role-body text-ink" : "sr-only"}>
          {copy === "copied" && t("codeCopy.copied")}
          {copy === "failed" && t("codeCopy.copyFailed")}
        </p>
        <p className="text-role-caption text-ink-2">{t("codeCopy.until", { time: until })}</p>
        {openMail}
      </section>
      <MailNotes emailId={mailId} />
    </div>
  );
}

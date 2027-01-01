"use client";

/**
 * The reader's Brief (MAIL_V3, mail.md MD-7 / §7.3): Klorn's reading of the
 * mail in one block on top of the thread — a 1–3 line summary, why it is in
 * its lane (the verified quote, else "Klorn's call · …"), and up to three
 * suggested replies (A8, POST /api/email/:id/suggested-replies).
 *
 * Rules:
 * - Anything missing is left out; with no summary and no reason there is no
 *   Brief at all (readerBrief), never an empty box. No model names, no
 *   unmeasured claims.
 * - A suggested reply fills the reply composer — it never sends (§7.3).
 *   The replies are asked for only on request ("Suggest replies"), or by
 *   themselves after a short dwell on a mail that needs a reply, so walking
 *   the list with J / K does not spend the 3-a-minute allowance.
 * - The block folds; its state is remembered (BRIEF_STORAGE_KEY).
 * - Plain text only: summary, quote and replies may be model or sender output.
 */

import type { LiveTier, SuggestedRepliesResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useState } from "react";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { isTasteUsed } from "../../lib/taste-notice";
import Button from "../ui/button";
import { LANE_INK_CLASS, useLaneName } from "../ui/lane-chip";
import {
  apiErrorStatus,
  BRIEF_STORAGE_KEY,
  type BriefWhy,
  parseBriefOpen,
  readerBrief,
  type SuggestedReply,
  suggestedRepliesPath,
  suggestedReplyChips,
} from "./mail-v3-model";

/** How long a mail that needs a reply is open before its replies are asked for. */
const AUTO_SUGGEST_DWELL_MS = 1500;

interface MailBriefProps {
  emailId: string;
  summary: string | null;
  why: BriefWhy | null;
  lane: LiveTier | null;
  /** Ask for replies without a click (the mail is marked as needing a reply). */
  needsReply: boolean;
  /** Demo mail: nothing to suggest for. */
  isDemo: boolean;
  /** Put a suggestion in the reply composer (never sends). */
  onUseReply: (text: string) => void;
}

function readOpen(): boolean {
  try {
    return parseBriefOpen(window.localStorage.getItem(BRIEF_STORAGE_KEY));
  } catch {
    return true;
  }
}

function useSuggestedReplies(emailId: string, enabled: boolean, pressed: boolean) {
  return useQuery({
    queryKey: [...queryKeys.email.all, "v3", "suggested-replies", emailId] as const,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    queryFn: async () => {
      try {
        return await apiFetch<SuggestedRepliesResponse>(suggestedRepliesPath(emailId, pressed), {
          method: "POST",
          body: "{}",
        });
      } catch (err) {
        // 403 (a Free account) and 429 (the per-minute allowance) are answers, not faults.
        const status = apiErrorStatus(err);
        if (status !== 403 && status !== 429) {
          captureClientError(err, { scope: "email.v3.suggestedReplies", id: emailId });
        }
        throw err;
      }
    },
  });
}

interface SuggestionsProps {
  replies: ReturnType<typeof useSuggestedReplies>;
  asked: boolean;
  onAsk: () => void;
  onUseReply: (text: string) => void;
}

/** The suggested replies: chips, or what stands in for them (loading, a limit, Pro, ask). */
function BriefSuggestions({ replies, asked, onAsk, onUseReply }: SuggestionsProps) {
  const { t } = useT();
  const chips: SuggestedReply[] = suggestedReplyChips(replies.data);
  const status = replies.isError ? apiErrorStatus(replies.error) : null;
  let body: ReactNode;
  if (chips.length > 0) {
    body = (
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {chips.map((chip) => (
          <li key={chip.tone}>
            <Button
              variant="chip"
              onClick={() => onUseReply(chip.text)}
              className="max-w-full pointer-coarse:min-h-11"
              aria-label={t("mailV3.brief.useReply", { text: chip.text })}
            >
              <span className="truncate">{chip.text}</span>
            </Button>
          </li>
        ))}
      </ul>
    );
  } else if (replies.isFetching || status === 429) {
    body = (
      <p role="status" className="m-0 text-role-meta text-ink-3">
        {t(replies.isFetching ? "mailV3.brief.suggesting" : "mailV3.brief.rateLimited")}
      </p>
    );
  } else if (status === 403) {
    body = (
      <p className="m-0 text-role-meta text-ink-3">
        {t(isTasteUsed(replies.error) ? "taste.usedUp" : "mailV3.brief.pro")}
      </p>
    );
  } else {
    // Nothing asked for yet: one button, so the mail itself stays high on the page.
    return (
      <div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => (asked ? void replies.refetch() : onAsk())}
        >
          {t(replies.isError ? "mailV2.retry" : "mailV3.brief.suggest")}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-role-caption font-semibold text-ink-2">
        {t("mailV3.brief.suggested")}
      </p>
      {body}
      <p className="m-0 text-role-caption text-ink-3">{t("mailV3.brief.reviewNote")}</p>
    </div>
  );
}

/** "Why MEETING: “…quoted line…”" — the quote in ink, the judge's own words muted. */
function BriefWhyLine({ why, lane }: { why: BriefWhy; lane: LiveTier | null }) {
  const { t } = useT();
  const laneName = useLaneName();
  const quote = why.kind === "quote";
  return (
    <p className="m-0 text-role-meta">
      <span className={`font-semibold ${lane ? LANE_INK_CLASS[lane] : "text-ink-2"}`}>
        {lane ? t("mailV3.brief.whyLane", { lane: laneName(lane) }) : t("mailV3.brief.why")}
      </span>{" "}
      <span className={quote ? "text-ink-2" : "text-ink-3"}>
        {quote ? why.text : t("notifCenter.judgment", { text: why.text })}
      </span>
    </p>
  );
}

export function MailBrief(props: MailBriefProps) {
  const { emailId, needsReply, isDemo } = props;
  const { t } = useT();
  const headingId = useId();
  const bodyId = useId();
  const [open, setOpen] = useState(readOpen);
  const [asked, setAsked] = useState(false);
  const newFree = useAuth().user?.newFree === true;

  // Another mail: start over (no replies until asked, or the dwell).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the mail id is the trigger
  useEffect(() => {
    setAsked(false);
  }, [emailId]);
  useEffect(() => {
    // On Free a press asks: only that uses one of the week's drafts.
    if (!needsReply || isDemo || asked || newFree) return;
    const timer = window.setTimeout(() => setAsked(true), AUTO_SUGGEST_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [needsReply, isDemo, asked, newFree]);

  const replies = useSuggestedReplies(emailId, asked && !isDemo && open, newFree);
  const brief = readerBrief({ summary: props.summary, why: props.why, lane: props.lane });
  if (!brief && isDemo) return null;

  const toggle = () => {
    setOpen((prev) => {
      try {
        window.localStorage.setItem(BRIEF_STORAGE_KEY, prev ? "0" : "1");
      } catch {
        // Storage blocked: the state holds for this page view.
      }
      return !prev;
    });
  };

  return (
    <section
      aria-labelledby={headingId}
      data-testid="mail-brief"
      className="rounded-card border border-hairline-control bg-surface-panel forced-colors:border-[CanvasText]"
    >
      <h2 id={headingId} className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
          className="focus-ring flex w-full items-center gap-2 rounded-card px-4 py-2 text-left text-role-label font-semibold text-ink pointer-coarse:min-h-11"
        >
          <span
            aria-hidden="true"
            className={`transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          >
            ›
          </span>
          {t("mailV3.brief.title")}
        </button>
      </h2>
      {open && (
        <div id={bodyId} className="flex flex-col gap-2 border-t border-hairline px-4 py-2.5">
          {brief?.summary && (
            <p className="m-0 line-clamp-3 text-role-body text-ink">{brief.summary}</p>
          )}
          {brief?.why && <BriefWhyLine why={brief.why} lane={brief.lane} />}
          {!isDemo && (
            <BriefSuggestions
              replies={replies}
              asked={asked}
              onAsk={() => setAsked(true)}
              onUseReply={props.onUseReply}
            />
          )}
        </div>
      )}
    </section>
  );
}

export default MailBrief;

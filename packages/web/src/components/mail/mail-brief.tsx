"use client";

/**
 * The reader's Brief (MAIL_V3, mail.md MD-7 / §7.3): Klorn's reading of the
 * mail in one block on top of the thread: a 1 to 3 line summary, and why it is
 * in its lane (the verified quote, else "Klorn's call · …").
 *
 * Anything missing is left out; with no summary and no reason there is no Brief
 * at all (readerBrief), never an empty box. No model names, no unmeasured
 * claims. The block folds; its state is remembered (BRIEF_STORAGE_KEY). Plain
 * text only: summary and quote may be model or sender output.
 */

import type { LiveTier } from "@klorn/contract";
import { useId, useState } from "react";
import { useT } from "../../lib/i18n";
import { LANE_INK_CLASS, useLaneName } from "../ui/lane-chip";
import { BRIEF_STORAGE_KEY, type BriefWhy, parseBriefOpen, readerBrief } from "./mail-v3-model";

interface MailBriefProps {
  summary: string | null;
  why: BriefWhy | null;
  lane: LiveTier | null;
}

function readOpen(): boolean {
  try {
    return parseBriefOpen(window.localStorage.getItem(BRIEF_STORAGE_KEY));
  } catch {
    return true;
  }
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
  const { t } = useT();
  const headingId = useId();
  const bodyId = useId();
  const [open, setOpen] = useState(readOpen);

  const brief = readerBrief({ summary: props.summary, why: props.why, lane: props.lane });
  if (!brief) return null;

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
          {brief.summary && (
            <p className="m-0 line-clamp-3 text-role-body text-ink">{brief.summary}</p>
          )}
          {brief.why && <BriefWhyLine why={brief.why} lane={brief.lane} />}
        </div>
      )}
    </section>
  );
}

export default MailBrief;

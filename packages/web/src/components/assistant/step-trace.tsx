"use client";

/**
 * StepTrace (chat-assistant.md §5.4): what the turn is doing, as plain
 * sentences with numbers. While it runs every step is a line (the current one
 * with a spinner — a static dot under reduced motion); once the answer is in,
 * it folds to one line ("6 found · 3 read · 4.2s ▸") that expands on click or
 * Enter. The answer itself is never folded.
 *
 * Screen readers hear only a step starting or ending (polite), never every
 * line on each update.
 */

import { useEffect, useId, useRef, useState } from "react";
import {
  announcedEdge,
  formatTenths,
  isStalled,
  STALL_MS,
  stepLabelKey,
  type TraceStep,
  traceSummary,
} from "../../lib/chat-step-model";
import { useT } from "../../lib/i18n";
import { Icon, Icons } from "../icons";

function StepLine({ step, live }: { step: TraceStep; live: boolean }) {
  const { t } = useT();
  return (
    <li className="flex min-h-6 items-center gap-2 text-role-label text-ink-2">
      <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
        {step.done ? (
          <Icon icon={Icons.check} size={16} className="text-state-ok-ink" />
        ) : live ? (
          <span className="size-3 rounded-full border-2 border-hairline-control border-t-accent-solid motion-safe:animate-spin" />
        ) : (
          <span className="size-1.5 rounded-full bg-ink-3" />
        )}
      </span>
      <span className="min-w-0 [word-break:keep-all]">
        {t(stepLabelKey(step.kind))}
        {step.kind === "search" && step.count !== undefined && (
          <span className="text-ink-3">
            {" "}
            · {t("chat.step.count", { count: String(step.count) })}
          </span>
        )}
        {step.account && <span className="text-ink-3"> · {step.account}</span>}
      </span>
    </li>
  );
}

/** The live trace of a running turn. */
export function LiveStepTrace({
  steps,
  lastActivityAt,
  reconnecting,
}: {
  steps: readonly TraceStep[];
  lastActivityAt: number;
  reconnecting: boolean;
}) {
  const { t } = useT();
  const [now, setNow] = useState(() => Date.now());
  const previous = useRef<readonly TraceStep[]>([]);
  const [announcement, setAnnouncement] = useState("");

  // Re-check the "still working" line once the quiet stretch could have passed.
  useEffect(() => {
    const wait = Math.max(0, lastActivityAt + STALL_MS - Date.now()) + 50;
    const timer = window.setTimeout(() => setNow(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [lastActivityAt]);

  useEffect(() => {
    const edge = announcedEdge(previous.current, steps);
    previous.current = steps;
    if (!edge) return;
    const label = t(stepLabelKey(edge.step.kind));
    setAnnouncement(
      edge.edge === "start"
        ? t("chat.step.announceStart", { step: label })
        : t("chat.step.announceEnd", { step: label }),
    );
  }, [steps, t]);

  // Nothing from the server yet: the client's own first step (§9, ≤300 ms feedback).
  const lines: TraceStep[] =
    steps.length > 0 ? [...steps] : [{ id: "client", kind: "other", done: false }];

  return (
    <div className="border-l-2 border-hairline pl-3">
      <ul className="space-y-0.5">
        {lines.map((step, i) =>
          step.id === "client" ? (
            <li key="client" className="flex min-h-6 items-center gap-2 text-role-label text-ink-2">
              <span aria-hidden="true" className="flex size-4 items-center justify-center">
                <span className="size-3 rounded-full border-2 border-hairline-control border-t-accent-solid motion-safe:animate-spin" />
              </span>
              {t("chat.step.understanding")}
            </li>
          ) : (
            <StepLine key={step.id} step={step} live={!step.done && i === lines.length - 1} />
          ),
        )}
      </ul>
      {reconnecting ? (
        <p className="mt-1 text-role-label text-ink-3">{t("chat.step.reconnecting")}</p>
      ) : (
        isStalled(lastActivityAt, now) && (
          <p className="mt-1 text-role-label text-ink-3">{t("chat.step.stillWorking")}</p>
        )
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

/** A finished turn's steps, folded to one line. */
export function FoldedStepTrace({ steps }: { steps: readonly TraceStep[] }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (steps.length === 0) return null;
  const summary = traceSummary(steps);
  const parts = [
    summary.found > 0 ? t("chat.step.summary.found", { count: String(summary.found) }) : null,
    summary.read > 0 ? t("chat.step.summary.read", { count: String(summary.read) }) : null,
    summary.accounts > 1
      ? t("chat.step.summary.accounts", { count: String(summary.accounts) })
      : null,
    summary.tenths > 0 ? t("chat.step.summary.seconds", { s: formatTenths(summary.tenths) }) : null,
  ].filter((part): part is string => part !== null);
  const label =
    parts.length > 0
      ? parts.join(" · ")
      : t("chat.step.summary.steps", { count: String(steps.length) });

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
        className="focus-ring -ml-1 inline-flex min-h-8 items-center gap-1 rounded-control px-1 text-role-label text-ink-3 hover:bg-hover hover:text-ink-2 pointer-coarse:min-h-11"
      >
        <span>{label}</span>
        <Icon
          icon={Icons.disclosure}
          size={16}
          className={`transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
        />
      </button>
      {open && (
        <ul id={listId} className="mt-1 space-y-0.5 border-l-2 border-hairline pl-3">
          {steps.map((step) => (
            <StepLine key={step.id} step={step} live={false} />
          ))}
        </ul>
      )}
    </div>
  );
}

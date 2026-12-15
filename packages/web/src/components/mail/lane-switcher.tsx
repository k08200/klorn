"use client";

/**
 * The lane switcher (MAIL_V3, mail.md §7.2): the five lanes — PUSH, MEETING,
 * QUEUE, INFO, SILENT — then All, each segment with its unread count (bold)
 * and total (small). A lane with nothing in it is dimmed but stays clickable.
 * Lanes are colour + name + dot, never colour alone.
 *
 * A radio group (one tab stop, ←/→/Home/End move and select, as
 * SegmentedControl does); `[` / `]` cycle the lanes from anywhere in Mail
 * while the single-key shortcuts are on (KEYBOARD_TRIAGE — off, no single key
 * fires: WCAG 2.1.4). Rows scroll sideways on a narrow list column.
 */

import type { EmailLaneCounts, LiveTier } from "@klorn/contract";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { useT } from "../../lib/i18n";
import { LANE_DOT_CLASS, LANE_INK_CLASS, useLaneName } from "../ui/lane-chip";
import {
  cycleLane,
  LANE_SWITCHER,
  laneCycleKey,
  laneSegmentCounts,
  type V3Lane,
} from "./mail-v3-model";

interface LaneSwitcherProps {
  value: V3Lane | null;
  counts: EmailLaneCounts | null;
  onChange: (lane: V3Lane) => void;
  /** `[` / `]` cycle the lanes (the single-key shortcuts are on). */
  cycleKeys: boolean;
  disabled?: boolean;
}

export function LaneSwitcher({ value, counts, onChange, cycleKeys, disabled }: LaneSwitcherProps) {
  const { t, locale } = useT();
  const laneName = useLaneName();
  const number = new Intl.NumberFormat(locale);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const latest = useRef({ value, onChange, disabled });
  latest.current = { value, onChange, disabled };

  useEffect(() => {
    if (!cycleKeys) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const direction = laneCycleKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        target: event.target as HTMLElement | null,
      });
      const { value: current, onChange: change, disabled: off } = latest.current;
      if (direction === null || off || event.defaultPrevented) return;
      event.preventDefault();
      change(cycleLane(current ?? "ALL", direction));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cycleKeys]);

  const select = (lane: V3Lane) => {
    onChange(lane);
    refs.current[lane]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, lane: V3Lane) => {
    const index = LANE_SWITCHER.indexOf(lane);
    const last = LANE_SWITCHER.length - 1;
    const target =
      event.key === "ArrowRight"
        ? LANE_SWITCHER[index === last ? 0 : index + 1]
        : event.key === "ArrowLeft"
          ? LANE_SWITCHER[index === 0 ? last : index - 1]
          : event.key === "Home"
            ? LANE_SWITCHER[0]
            : event.key === "End"
              ? LANE_SWITCHER[last]
              : null;
    if (!target) return;
    event.preventDefault();
    select(target);
  };

  const tabStop = value ?? LANE_SWITCHER[0];
  return (
    <div
      role="radiogroup"
      aria-label={t("mailV2.lanes.label")}
      data-testid="lane-switcher"
      className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
    >
      {LANE_SWITCHER.map((lane) => {
        const name = lane === "ALL" ? t("mailV2.lane.all") : laneName(lane);
        const tally = laneSegmentCounts(lane, counts);
        const checked = value === lane;
        const spoken = tally
          ? t("mailV3.lane.spoken", {
              lane: name,
              unread: String(tally.unread),
              total: String(tally.total),
            })
          : name;
        const ink = lane === "ALL" ? "text-ink" : LANE_INK_CLASS[lane as LiveTier];
        return (
          // biome-ignore lint/a11y/useSemanticElements: a radio group of buttons (roving tab stop, counts inside) as SegmentedControl does; native radios cannot hold this layout
          <button
            key={lane}
            ref={(node) => {
              refs.current[lane] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={spoken}
            title={spoken}
            tabIndex={lane === tabStop ? 0 : -1}
            disabled={disabled}
            data-lane={lane}
            data-empty={tally?.empty || undefined}
            onClick={() => select(lane)}
            onKeyDown={(event) => onKeyDown(event, lane)}
            className={`focus-ring inline-flex h-control-sm shrink-0 items-center gap-1.5 whitespace-nowrap rounded-chip px-2.5 text-role-label transition-colors duration-120 motion-reduce:transition-none pointer-coarse:min-h-11 disabled:cursor-not-allowed ${
              checked
                ? `bg-selected-strong font-semibold ${ink} forced-colors:outline forced-colors:outline-2`
                : `hover:bg-hover ${tally?.empty ? "text-ink-3" : "text-ink-2"}`
            }`}
          >
            {lane !== "ALL" && (
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${LANE_DOT_CLASS[lane as LiveTier]}`}
              />
            )}
            <span aria-hidden="true">{name}</span>
            {tally && (
              <span aria-hidden="true" className="tabular-nums">
                {tally.unread > 0 && (
                  <span className="font-semibold">{number.format(tally.unread)}</span>
                )}
                <span className="text-role-caption text-ink-3">
                  {tally.unread > 0 ? " / " : ""}
                  {number.format(tally.total)}
                </span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export default LaneSwitcher;

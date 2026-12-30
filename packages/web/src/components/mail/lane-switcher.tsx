"use client";

/**
 * The lane switcher (MAIL_V3, mail.md §7.2): the five lanes — PUSH, MEETING,
 * QUEUE, INFO, SILENT — then All, each segment with its unread count (bold)
 * and total (small). A lane with nothing in it is dimmed but stays clickable.
 * Lanes are colour + name + dot, never colour alone.
 *
 * A radio group (one tab stop, ←/→/Home/End move and select, as
 * SegmentedControl does). `[` / `]` cycle the lanes from anywhere in Mail
 * while the single-key shortcuts are on (KEYBOARD_TRIAGE — off, no single key
 * fires: WCAG 2.1.4); they are `lane.filter.prev/next` in the hotkey table
 * (lib/hotkeys.ts), answered by the list (mail-v2.tsx), so the `?` sheet and
 * the palette list them. Rows scroll sideways on a narrow list column.
 *
 * W6 (mail.md §12): with `onDropMail`, each lane segment (not All) accepts
 * mail rows dragged from the list (lib/actions/mail-drag.ts) and moves them
 * there; the segment under the drag is highlighted. The same move is always
 * reachable without dragging (Lane ▾, the context menu, keys 1–5).
 */

import type { EmailLaneCounts, LiveTier } from "@klorn/contract";
import { type DragEvent, type KeyboardEvent, useRef, useState } from "react";
import { decodeMailDrag, isMailDrag, MAIL_DRAG_TYPE } from "../../lib/actions/mail-drag";
import { useT } from "../../lib/i18n";
import { LANE_DOT_CLASS, LANE_INK_CLASS, useLaneName } from "../ui/lane-chip";
import { LANE_SWITCHER, laneSegmentCounts, type V3Lane } from "./mail-v3-model";

interface LaneSwitcherProps {
  value: V3Lane | null;
  counts: EmailLaneCounts | null;
  onChange: (lane: V3Lane) => void;
  disabled?: boolean;
  /** W6: mail rows dropped on a lane segment (their ids); absent = no drop targets. */
  onDropMail?: (lane: LiveTier, ids: string[]) => void;
  /**
   * The split view's narrow list column: the lanes wrap, so Info, Silent and All
   * are never hidden past the edge, and each shows one number (unread); the
   * total stays in the spoken name and the tooltip.
   */
  wrap?: boolean;
  /**
   * The mail table (PEOPLE_HOME): All comes first, and a lane is its name and how
   * much is in it; the lane's colour is on the rows' tags.
   */
  plain?: boolean;
}

const ALL_FIRST: readonly V3Lane[] = ["ALL", ...LANE_SWITCHER.filter((lane) => lane !== "ALL")];

export function LaneSwitcher({
  value,
  counts,
  onChange,
  disabled,
  onDropMail,
  wrap = false,
  plain = false,
}: LaneSwitcherProps) {
  const lanes = plain ? ALL_FIRST : LANE_SWITCHER;
  const { t, locale } = useT();
  const laneName = useLaneName();
  const number = new Intl.NumberFormat(locale);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [dropLane, setDropLane] = useState<LiveTier | null>(null);

  // Only mail rows are accepted; anything else (a link, a file) is left to the browser.
  const dropProps = (lane: V3Lane) => {
    if (!onDropMail || lane === "ALL" || disabled) return {};
    const tier = lane as LiveTier;
    return {
      onDragOver: (event: DragEvent<HTMLButtonElement>) => {
        if (!isMailDrag(event.dataTransfer.types)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (dropLane !== tier) setDropLane(tier);
      },
      onDragLeave: (event: DragEvent<HTMLButtonElement>) => {
        // Moving onto the segment's own dot or count is not leaving it.
        const to = event.relatedTarget;
        if (to instanceof Node && event.currentTarget.contains(to)) return;
        setDropLane((current) => (current === tier ? null : current));
      },
      onDrop: (event: DragEvent<HTMLButtonElement>) => {
        if (!isMailDrag(event.dataTransfer.types)) return;
        event.preventDefault();
        setDropLane(null);
        const ids = decodeMailDrag(event.dataTransfer.getData(MAIL_DRAG_TYPE));
        if (ids.length > 0) onDropMail(tier, ids);
      },
    };
  };

  const select = (lane: V3Lane) => {
    onChange(lane);
    refs.current[lane]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, lane: V3Lane) => {
    const index = lanes.indexOf(lane);
    const last = lanes.length - 1;
    const target =
      event.key === "ArrowRight"
        ? lanes[index === last ? 0 : index + 1]
        : event.key === "ArrowLeft"
          ? lanes[index === 0 ? last : index - 1]
          : event.key === "Home"
            ? lanes[0]
            : event.key === "End"
              ? lanes[last]
              : null;
    if (!target) return;
    event.preventDefault();
    select(target);
  };

  const tabStop = value ?? lanes[0];
  return (
    <div
      role="radiogroup"
      aria-label={t("mailV2.lanes.label")}
      data-testid="lane-switcher"
      className={`flex min-w-0 items-center gap-1 ${wrap ? "flex-wrap" : "overflow-x-auto [scrollbar-width:none]"}`}
    >
      {lanes.map((lane) => {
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
        const ink = plain || lane === "ALL" ? "text-ink" : LANE_INK_CLASS[lane as LiveTier];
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
            {...dropProps(lane)}
            data-drop-target={dropLane === lane || undefined}
            className={`focus-ring inline-flex h-control-sm shrink-0 data-drop-target:bg-selected data-drop-target:outline-2 data-drop-target:outline-dashed data-drop-target:outline-focus items-center gap-1.5 whitespace-nowrap rounded-chip px-2.5 text-role-label transition-colors duration-120 motion-reduce:transition-none pointer-coarse:min-h-11 disabled:cursor-not-allowed ${
              checked
                ? `bg-selected font-semibold ${ink} ring-1 ring-inset ring-hairline-control forced-colors:outline forced-colors:outline-2`
                : `hover:bg-hover ${tally?.empty ? "text-ink-3" : "text-ink-2"}`
            }`}
          >
            {!plain && lane !== "ALL" && (
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${LANE_DOT_CLASS[lane as LiveTier]}`}
              />
            )}
            <span aria-hidden="true">{name}</span>
            {plain && tally && lane !== "ALL" && (
              <span aria-hidden="true" className="tabular-nums">
                {number.format(tally.total)}
              </span>
            )}
            {!plain && tally && !(wrap && tally.unread === 0) && (
              <span aria-hidden="true" className="tabular-nums">
                {tally.unread > 0 && (
                  <span className="font-semibold">{number.format(tally.unread)}</span>
                )}
                {!wrap && (
                  <span className="text-role-caption text-ink-3">
                    {tally.unread > 0 ? " / " : ""}
                    {number.format(tally.total)}
                  </span>
                )}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export default LaneSwitcher;

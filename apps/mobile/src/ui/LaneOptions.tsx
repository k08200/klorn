/** The five lanes as radio rows: Mail's lane sheet and Settings → Lane rules. */
import type { LiveTier } from "@klorn/contract";
import type { ReactNode } from "react";
import type { MessageKey } from "../i18n";
import { useI18n } from "../i18n/I18nProvider";
import { LIVE_LANES } from "../router/routes";
import "./lane-options.css";

const LANE_DESC: Record<LiveTier, MessageKey> = {
  PUSH: "lane.desc.push",
  MEETING: "lane.desc.meeting",
  QUEUE: "lane.desc.queue",
  INFO: "lane.desc.info",
  SILENT: "lane.desc.silent",
};

export function LaneOptions({
  name,
  selected,
  onSelect,
  tags,
}: {
  /** The radio group's name; the ids are made from it. */
  name: string;
  selected: LiveTier | null;
  onSelect: (lane: LiveTier) => void;
  /** Small labels after a lane's name ("Current"). */
  tags?: (lane: LiveTier) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <fieldset className="lane-options">
      <legend className="sr-only">{t("lane.sheet.legend")}</legend>
      {LIVE_LANES.map((lane) => (
        <label
          key={lane}
          className="lane-option"
          data-on={selected === lane || undefined}
          htmlFor={`${name}-${lane}`}
        >
          <span
            className={`lane-option__swatch lane-dot--${lane.toLowerCase()}`}
            aria-hidden="true"
          />
          <span className="lane-option__text">
            <span className="lane-option__name-row">
              <span className={`lane-option__name lane-ink--${lane.toLowerCase()}`}>{lane}</span>
              {tags?.(lane)}
            </span>
            <span className="lane-option__desc">{t(LANE_DESC[lane])}</span>
          </span>
          <input
            id={`${name}-${lane}`}
            type="radio"
            name={name}
            className="lane-option__radio"
            checked={selected === lane}
            onChange={() => onSelect(lane)}
          />
        </label>
      ))}
    </fieldset>
  );
}

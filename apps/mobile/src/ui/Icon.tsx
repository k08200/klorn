/**
 * Inline stroke icons — the exact 24×24 paths from the approved artboards
 * (Main / Mail / Reader / States / Welcome). Decorative by default; give
 * `label` when an icon is the only content of a control.
 */
export const ICONS = {
  mail: "M3 6.5A1.5 1.5 0 0 1 4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5zM3.5 6.5l8.5 6.5 8.5-6.5",
  calendar:
    "M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5zM4 10h16M8.5 3v4M15.5 3v4",
  files:
    "M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z",
  spark:
    "M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2-5.2-1.8 5.2-1.8zM18.5 15.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z",
  sparkSmall: "M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2-5.2-1.8 5.2-1.8z",
  chevronRight: "M9 6l6 6-6 6",
  chevronLeft: "M15 5l-7 7 7 7",
  chevronDown: "M6 9l6 6 6-6",
  pen: "M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  offline:
    "M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 4.3-2.4M15.5 10.4A10 10 0 0 1 19 12.5M2 8.8a15 15 0 0 1 4.2-2.6M12 20h.01",
  alert:
    "M12 8v5M12 16.5h.01M10.3 4.2L2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3.5 9h17M3.5 15h17M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z",
  clock: "M12 7.5V12l3 2M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  // Calendar · Assistant · Files · Accounts · Settings (artboard paths).
  plus: "M12 5v14M5 12h14",
  people:
    "M16 19v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 17.5V19M10 10.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 19v-1.5a3.5 3.5 0 0 0-2.5-3.4M15.5 3.6a3.5 3.5 0 0 1 0 6.8",
  upload: "M12 16V5M7 10l5-5 5 5M5 19h14",
  search: "M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4-4",
  mic: "M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v3.5",
  stop: "M8 8h8v8H8z",
  arrowUp: "M12 19V5M6 11l6-6 6 6",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  lock: "M6 10.5V8a6 6 0 0 1 12 0v2.5M5 10.5h14v9.5H5z",
  paperclip: "M8 12.5l6.4-6.4a3 3 0 0 1 4.3 4.3l-8 8a5 5 0 0 1-7.1-7.1l7.4-7.4",
  close: "M6 6l12 12M18 6L6 18",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  pencil: "M4.5 19.5l1-4L16 5a2.1 2.1 0 0 1 3 3L8.5 18.5zM14 7l3 3",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0",
  video:
    "M3.5 7.5A1.5 1.5 0 0 1 5 6h9a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 14 18H5a1.5 1.5 0 0 1-1.5-1.5zM15.5 10.5l5-3v9l-5-3",
  pin: "M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01",
  doc: "M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4",
  card: "M3.5 7A1.5 1.5 0 0 1 5 5.5h14A1.5 1.5 0 0 1 20.5 7v10a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 17zM3.5 10h17",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
} as const;

/**
 * Klorn's own solid glyphs, the web's components/icons/glyphs.ts: Home, a
 * house; Assistant, a speech bubble with Klorn's K cut out of it.
 */
export const SOLID_ICONS = {
  home: "M10.7 2.6a2 2 0 0 1 2.6 0l7.6 6.5A2.6 2.6 0 0 1 21.8 11v8A2.8 2.8 0 0 1 19 21.8h-3.7V16a1.5 1.5 0 0 0-1.5-1.5h-3.6A1.5 1.5 0 0 0 8.7 16v5.8H5A2.8 2.8 0 0 1 2.2 19v-8c0-.75.33-1.45.9-1.9z",
  assistant:
    "M7.5 2.5h9A5.5 5.5 0 0 1 22 8v5.5a5.5 5.5 0 0 1-5.5 5.5h-3.6l-4.3 3.2A1 1 0 0 1 7 21.4V19a5.5 5.5 0 0 1-5-5.5V8a5.5 5.5 0 0 1 5.5-5.5zM8.1 6L10.5 6L10.5 9.38L13.06 6L16.1 6L12.66 10.51L16.1 15.4L13.06 15.4L10.5 11.83L10.5 15.4L8.1 15.4z",
} as const;

export type IconName = keyof typeof ICONS | keyof typeof SOLID_ICONS;

interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  fill?: string;
  className?: string;
  label?: string;
}

export function Icon({
  name,
  size = 24,
  strokeWidth = 1.75,
  fill = "none",
  className,
  label,
}: IconProps) {
  const solid = name in SOLID_ICONS;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={solid ? "currentColor" : fill}
      fillRule={solid ? "evenodd" : undefined}
      stroke={solid ? "none" : "currentColor"}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {label ? <title>{label}</title> : null}
      <path d={{ ...ICONS, ...SOLID_ICONS }[name]} />
    </svg>
  );
}

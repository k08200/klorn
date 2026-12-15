/**
 * Icon (Design System v3, platform-design-system.md §3.7) — one wrapper for
 * every lucide-react glyph, so size and stroke follow the system instead of
 * each call site:
 *
 *   16  compact / in-row      stroke 1.5
 *   20  toolbar / sidebar     stroke 1.75
 *   24  touch navigation      stroke 1.75
 *
 * Colour is `currentColor` (lucide's default): the icon takes the text colour
 * of its control. Decorative by default (aria-hidden, not focusable); pass
 * `label` only for an icon that carries meaning on its own — an icon-only
 * button names itself with aria-label and a Tooltip instead.
 *
 * Lanes are never icons: a lane is a dot plus its label.
 */

import type { LucideIcon, LucideProps } from "lucide-react";
import { ICON_STROKE, type IconSize } from "./sizes";

export { ICON_STROKE, type IconSize };

export interface IconProps extends Omit<LucideProps, "size" | "strokeWidth" | "ref"> {
  icon: LucideIcon;
  size?: IconSize;
  /** Accessible name for a meaningful standalone icon; omit for decoration. */
  label?: string;
}

export function Icon({ icon: Glyph, size = 16, label, className = "", ...rest }: IconProps) {
  return (
    <Glyph
      {...rest}
      size={size}
      strokeWidth={ICON_STROKE[size]}
      absoluteStrokeWidth={false}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      focusable="false"
      className={`shrink-0 ${className}`}
    />
  );
}

export default Icon;

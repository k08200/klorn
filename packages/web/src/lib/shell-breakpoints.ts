/**
 * The shell's steps as media queries, for code that must know which nav shows.
 * Keep them equal to globals.css: `--breakpoint-rail` and the `shell-wide`
 * variant.
 */
export const RAIL_UP_QUERY = "(min-width: 37.5rem)";
export const SHELL_WIDE_QUERY =
  "(min-width: 64rem), (min-width: 52.5rem) and (min-height: 500px), (min-width: 52.5rem) and (orientation: portrait)";

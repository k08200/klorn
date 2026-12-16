/**
 * path.relative with "/" separators on every platform.
 *
 * The source guards name files the way the code imports them
 * ("drive/drive-rows.ts") and compare against those names; on Windows
 * path.relative answers with "\" and every such comparison would miss.
 */
import { relative, sep } from "node:path";

export function posixRelative(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}

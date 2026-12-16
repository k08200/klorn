/**
 * Mail rows dragged onto a lane (redesign 2026-12, mail.md §12 W6;
 * platform-design-system.md §5): the drag carries the ids of the rows it
 * moves — the whole selection when the grabbed row is selected, else that row
 * — under a Klorn-only data type, so a lane accepts mail rows and nothing else
 * (a link, a file, text from another page).
 *
 * Every drag has a single-pointer and keyboard alternative (WCAG 2.5.7): the
 * row's Lane ▾ menu, the right-click / Shift+F10 menu's "Move to lane", and
 * the keys 1–5. Dropping is a lane MOVE (reclassify), never an action on the
 * mail itself.
 *
 * Pure: pinned by the api vitest suite.
 */

/** The data type a mail-row drag carries. */
export const MAIL_DRAG_TYPE = "application/x-klorn-mail+json";

/** The most rows one drag carries (a page is 50; a selection can span pages). */
export const MAX_DRAG_IDS = 200;

/** The rows a drag that starts on `rowId` moves, in list order. */
export function dragIds(
  rowId: string,
  pickedIds: ReadonlySet<string>,
  listOrder: readonly string[],
): string[] {
  if (!pickedIds.has(rowId)) return [rowId];
  return listOrder.filter((id) => pickedIds.has(id)).slice(0, MAX_DRAG_IDS);
}

export function encodeMailDrag(ids: readonly string[]): string {
  return JSON.stringify({ ids: ids.slice(0, MAX_DRAG_IDS) });
}

/** The ids in a dropped payload; [] for anything that is not a mail-row drag. */
export function decodeMailDrag(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return [];
    const ids = (value as { ids?: unknown }).ids;
    if (!Array.isArray(ids)) return [];
    return [
      ...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0)),
    ].slice(0, MAX_DRAG_IDS);
  } catch {
    return [];
  }
}

/** During dragover only the types are readable: is this a mail-row drag? */
export function isMailDrag(types: ArrayLike<string> | null | undefined): boolean {
  if (!types) return false;
  return Array.from(types).includes(MAIL_DRAG_TYPE);
}

/**
 * The mails a drop onto `lane` actually moves: those on screen, with a lane
 * already (an unsorted mail cannot be reclassified), and not in it yet.
 */
export function laneDropMoves<T extends { id: string; tier: string | null }>(
  mails: readonly T[],
  ids: readonly string[],
  lane: string,
): T[] {
  const wanted = new Set(ids);
  return mails.filter((mail) => wanted.has(mail.id) && mail.tier !== null && mail.tier !== lane);
}

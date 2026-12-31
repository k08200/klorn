/**
 * The cursor for a dialog that just opened: its first field, unless somebody
 * is already in another one. This runs a moment after the dialog is drawn, and
 * on a busy computer that moment is long enough to click into the message and
 * write: moving the cursor then would put the words into the wrong field.
 */
export function focusFirst(field: HTMLElement | null): void {
  if (!field) return;
  if (field.closest("[role='dialog']")?.contains(document.activeElement)) return;
  field.focus();
}

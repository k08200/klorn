/** What scrolls `of`, or null where nothing does. */
export function scrollPane(of: Element): HTMLElement | null {
  let pane = of.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  return pane;
}

/** As much as the page's own end keeps free above them (liquid.css). */
const GAP = 16;

/** What decides where a field's words stand. */
const WORDS = [
  "font",
  "letter-spacing",
  "line-height",
  "padding",
  "tab-size",
  "text-indent",
  "word-break",
  "word-spacing",
  "overflow-wrap",
] as const;

/** The line being written, in the window: a copy of the field up to the caret is measured. */
function writtenLine(field: HTMLTextAreaElement): { top: number; bottom: number } {
  const style = getComputedStyle(field);
  const copy = document.createElement("div");
  for (const name of WORDS) copy.style.setProperty(name, style.getPropertyValue(name));
  copy.style.cssText += `;position:fixed;top:0;left:0;visibility:hidden;box-sizing:border-box;width:${field.clientWidth}px;white-space:pre-wrap`;
  copy.textContent = field.value.slice(0, field.selectionEnd);
  const caret = document.createElement("span");
  caret.textContent = "\u200b";
  copy.append(caret);
  document.body.append(copy);
  const { top, bottom } = caret.getBoundingClientRect();
  copy.remove();
  const from = field.getBoundingClientRect().top + field.clientTop - field.scrollTop;
  return { top: from + top, bottom: from + bottom };
}

/**
 * Notices float over the page: what the keyboard comes to is scrolled clear of
 * them. Browsers do not agree on it: Safari leaves it under them, Firefox what is
 * partly in sight, and in a field all look at the line being typed only. What is
 * still out of the window counts too, since the browser scrolls after this.
 * `typing`: words were just written there.
 */
export function clearOfNotices(focused: Element, notices: Element, typing = false) {
  if (!focused.matches(":focus-visible")) return;
  const field = focused instanceof HTMLTextAreaElement ? focused : null;
  for (const notice of notices.children) {
    const over = notice.getBoundingClientRect();
    if (over.height === 0) continue;
    // On a phone they stand at the top while somebody writes.
    const above = over.top < window.innerHeight / 2;
    // There a long text would jump to its first line: the browser shows the one written.
    if (above && field) continue;
    // A list in a page that scrolls too: the page moves by what the list could not.
    for (let pane: Element | null = focused; pane; pane = pane.parentElement) {
      const style = getComputedStyle(pane);
      const box = focused.getBoundingClientRect();
      if (box.right <= over.left || box.left >= over.right) break;
      if (above ? box.top >= over.bottom : box.bottom <= over.top) break;
      if (pane !== focused && /auto|scroll/.test(style.overflowY)) {
        if (above) pane.scrollTop -= over.bottom + GAP - box.top;
        else {
          // What floats at the pane's top is its scroll padding (liquid.css).
          const bars = Number.parseFloat(style.scrollPaddingTop) || 0;
          const from = pane.getBoundingClientRect().top + Math.max(bars, GAP);
          const to = over.top - GAP;
          // One that is higher than that keeps its first line in sight, or the one written.
          if (box.height <= to - from) pane.scrollTop += box.bottom - to;
          else if (field && typing) {
            const line = writtenLine(field);
            if (line.bottom > to) pane.scrollTop += line.bottom - to;
            else if (line.top < from) pane.scrollTop += line.top - from;
          } else pane.scrollTop += Math.max(0, box.top - from);
        }
      }
      // A menu or a window does not move with the page.
      if (style.position === "fixed") break;
    }
  }
}

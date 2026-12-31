/** What scrolls `of`, or null where nothing does. */
export function scrollPane(of: Element): HTMLElement | null {
  let pane = of.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  return pane;
}

/** As much as the page's own end keeps free above them (liquid.css). */
const GAP = 16;

/**
 * Notices float over the page: what the keyboard comes to is scrolled clear of
 * them. Browsers do not agree on it: Safari leaves it under them, Firefox what is
 * partly in sight, and in a field all look at the line being typed only. What is
 * still out of the window counts too, since the browser scrolls after this.
 * A click on a button never moves the page. `typing`: words were just written.
 */
export function clearOfNotices(focused: Element, notices: Element, typing = false) {
  if (!focused.matches(":focus-visible")) return;
  const field = focused instanceof HTMLTextAreaElement ? focused : null;
  // The line being written is the field's last.
  const atEnd = typing && field !== null && field.selectionEnd === field.value.length;
  for (const notice of notices.children) {
    const over = notice.getBoundingClientRect();
    if (over.height === 0) continue;
    // On a phone they stand at the top while somebody writes.
    const above = over.top < window.innerHeight / 2;
    // There a long text would jump to its first line: the browser shows the one written.
    if (above && field) continue;
    // A list in a page that scrolls too: the page moves by what the list could not.
    for (let pane = scrollPane(focused); pane; pane = scrollPane(pane)) {
      const box = focused.getBoundingClientRect();
      if (box.right <= over.left || box.left >= over.right) break;
      if (above) {
        if (box.top >= over.bottom) break;
        pane.scrollTop -= over.bottom + GAP - box.top;
      } else {
        if (box.bottom <= over.top) break;
        // One higher than the room above them keeps its first line in sight, and
        // while somebody writes at its end, that line.
        const room = box.top - pane.getBoundingClientRect().top - GAP;
        const under = box.bottom + GAP - over.top;
        pane.scrollTop += atEnd ? under : Math.max(0, Math.min(under, room));
      }
    }
  }
}

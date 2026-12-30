/**
 * Back to the top of the page. A browser scrolls the window; under Klorn's own
 * title bar in the Windows app the body scrolls instead (bridge.js), and
 * `window.scrollTo` does nothing there.
 */
export function scrollPageTop(): void {
  window.scrollTo({ top: 0 });
  document.body.scrollTop = 0;
}

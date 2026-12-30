/**
 * Full-screen covers (the app lock, "please update"). Sheets and notes live in
 * <body> beside #root, so covering #root is not enough: while a cover is up,
 * everything else in <body> is inert, also what is added later. #root itself
 * is left to the gates, because an open sheet sets and clears its `inert`.
 */
const covers = new Map<HTMLElement, number>();
const MARK = "data-covered";
let observer: MutationObserver | null = null;

export function coverIsUp(): boolean {
  return covers.size > 0;
}

function apply(): void {
  let top: HTMLElement | null = null;
  for (const [el, level] of covers) {
    if (!top || level > (covers.get(top) ?? 0)) top = el;
  }
  for (const child of document.body.children) {
    if (child.id === "root") continue;
    if (top && child !== top) {
      if (child.hasAttribute("inert")) continue;
      child.setAttribute("inert", "");
      child.setAttribute(MARK, "");
    } else if (child.hasAttribute(MARK)) {
      child.removeAttribute("inert");
      child.removeAttribute(MARK);
    }
  }
}

/** No shortcut, and no Escape that would close a sheet nobody can see. */
function swallowKeys(event: KeyboardEvent): void {
  event.stopImmediatePropagation();
}

/** The cover with the higher level is the one that can be used. */
export function raiseCover(el: HTMLElement, level: number): () => void {
  covers.set(el, level);
  if (!observer) {
    observer = new MutationObserver(apply);
    observer.observe(document.body, { childList: true });
    window.addEventListener("keydown", swallowKeys, true);
  }
  apply();
  return () => {
    covers.delete(el);
    if (covers.size === 0) {
      observer?.disconnect();
      observer = null;
      window.removeEventListener("keydown", swallowKeys, true);
    }
    apply();
  };
}

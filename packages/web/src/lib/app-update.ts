/**
 * When an open window moves to a new version of Klorn.
 *
 * A window can stay open for days, so it has to change by itself. But mail
 * text lives only in memory: a refresh loses what somebody is writing. So the
 * window refreshes alone only when nothing was typed since it opened, nothing
 * is open over the page and nobody has touched it for a while. Otherwise the
 * card in pwa-prompts.tsx asks.
 */

/** The mark this page was built with ("" on a build without one). */
export const PAGE_BUILD = process.env.NEXT_PUBLIC_WEB_BUILD ?? "";

export const UPDATE_IDLE_MS = 2 * 60 * 1000;

/** Screens where a refresh costs nothing. Sign-in, checkout and set-up are not among them. */
const CALM_ROUTES = /^\/(?:today|inbox|email|calendar|chat|briefing|files)(?:\/|$)/;

export interface WindowState {
  path: string;
  typed: boolean;
  overlayOpen: boolean;
  /** A change on its way to the server. */
  saving: boolean;
  idleMs: number;
}

/** A refresh now would lose or interrupt something, however long nobody touched the window. */
export function refreshCosts(
  state: Pick<WindowState, "typed" | "overlayOpen" | "saving">,
): boolean {
  return state.typed || state.overlayOpen || state.saving;
}

export function mayRefreshAlone(state: WindowState): boolean {
  return CALM_ROUTES.test(state.path) && !refreshCosts(state) && state.idleMs >= UPDATE_IDLE_MS;
}

/** The build the site serves now; "" when it cannot be read. */
export async function servedBuild(): Promise<string> {
  try {
    // JSON, not the worker's .js twin: sw.js answers .js from its cache first.
    const res = await fetch("/build-mark.json", { cache: "no-store" });
    const { build } = res.ok ? ((await res.json()) as { build?: unknown }) : {};
    return typeof build === "string" ? build : "";
  } catch {
    return "";
  }
}

export function isNewer(served: string, page: string = PAGE_BUILD): boolean {
  return served !== "" && page !== "" && served !== page;
}

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLInputElement ||
    target.isContentEditable
  );
}

/** Somebody's text is on the page, not sent yet. */
export function textOnPage(): boolean {
  return [...document.querySelectorAll("textarea, [contenteditable='true']")].some((el) =>
    el instanceof HTMLTextAreaElement
      ? el.value.trim() !== ""
      : (el.textContent ?? "").trim() !== "",
  );
}

/** Fields whose content is a choice or a search, not something somebody wrote. */
const NOT_WRITING = new Set(["checkbox", "radio", "range", "search", "file", "color"]);

const stillHasText = (el: HTMLElement): boolean => {
  if (!el.isConnected) return false;
  if (el instanceof HTMLInputElement) return !NOT_WRITING.has(el.type) && el.value.trim() !== "";
  if (el instanceof HTMLTextAreaElement) return el.value.trim() !== "";
  return (el.textContent ?? "").trim() !== "";
};

/**
 * Something is open over the page and a refresh would close it. A card that only
 * stands there and asks nothing right now carries `data-standing` and does not count.
 */
const OPEN_OVER_PAGE = "[role='dialog']:not([data-standing]), [aria-modal='true']";

/**
 * Somebody is in the middle of something here: the cursor is in a field, a field
 * holds words, something is open over the page or a change is being saved. What
 * was typed on an earlier page does not count.
 */
export function pageInUse(): boolean {
  const fields = [...document.querySelectorAll("input")].filter(
    (el) => el.type === "search" || !NOT_WRITING.has(el.type),
  );
  return (
    isTextField(document.activeElement) ||
    textOnPage() ||
    fields.some((el) => el.value.trim() !== "") ||
    document.querySelector(OPEN_OVER_PAGE) !== null ||
    (window.klornPageGuard?.unsent() ?? false) ||
    (window.klornPageGuard?.writing() ?? false)
  );
}

/** Follows what the person does in this window; `state` is read when an update waits. */
export function watchWindow(isSaving: () => boolean) {
  let typed = false;
  const typedInto = new Set<HTMLElement>();
  let touchedAt = Date.now();
  const touch = () => {
    touchedAt = Date.now();
  };
  const onInput = (event: Event) => {
    touch();
    if (!isTextField(event.target)) return;
    typed = true;
    typedInto.add(event.target as HTMLElement);
  };
  const touches = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
  for (const name of touches)
    window.addEventListener(name, touch, { capture: true, passive: true });
  window.addEventListener("input", onInput, { capture: true });
  return {
    state: (): WindowState => ({
      path: window.location.pathname,
      typed: typed || textOnPage(),
      overlayOpen: document.querySelector(OPEN_OVER_PAGE) !== null,
      saving: isSaving(),
      idleMs: Date.now() - touchedAt,
    }),
    /** What the person wrote here is still on the page: a refresh would lose it. */
    unsent: () => [...typedInto].some(stillHasText),
    stop: () => {
      for (const name of touches) window.removeEventListener(name, touch, { capture: true });
      window.removeEventListener("input", onInput, { capture: true });
    },
  };
}
